import { NextRequest, NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isAnnualLeaveType } from "@/lib/annual-leave-processing"
import { isRegionalHrRole } from "@/lib/annual-leave-date-edit"
import { isRegionalManagerScopeMatch, resolveOwnedLocationIdsForRegionalOffice } from "@/lib/regional-manager-scope"
import { getSavedRegionalReference, isRegionalManagerApprovalFinalized, isRegionalManagerForwardedRequest } from "@/lib/regional-leave-queue"

export const dynamic = "force-dynamic"

const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const admin = await createAdminClient()
    const { data: actor, error: actorError } = await admin
      .from("user_profiles")
      .select("id, role, region_id, assigned_location_id")
      .eq("id", user.id)
      .maybeSingle()
    if (actorError || !actor) return NextResponse.json({ error: "Profile not found." }, { status: 404 })
    if (!isRegionalHrRole(actor.role)) {
      return NextResponse.json({ error: "Only Regional HR roles can correct a regional memo reference." }, { status: 403 })
    }

    const body = await request.json().catch(() => null)
    const requestId = String(body?.leave_plan_request_id || "").trim()
    const memoReference = String(body?.memo_reference || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim()
    const reason = String(body?.reason || "").trim()
    if (!REQUEST_ID_PATTERN.test(requestId)) return NextResponse.json({ error: "A valid leave request id is required." }, { status: 400 })
    if (!memoReference || memoReference.length > 200 || !getSavedRegionalReference({ memo_reference: memoReference })) {
      return NextResponse.json({ error: "Enter a valid official Regional HR memo reference (1 to 200 characters)." }, { status: 400 })
    }
    if (reason.length < 5 || reason.length > 1000) {
      return NextResponse.json({ error: "Enter a correction reason between 5 and 1,000 characters." }, { status: 400 })
    }

    const { data: leave, error: leaveError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, status, workflow_stage, workflow_route, leave_type_key, is_archived, regional_hr_office_user_id, regional_manager_user_id, regional_manager_id, hr_approved_at, regional_manager_approved_at, memo_reference")
      .eq("id", requestId)
      .maybeSingle()
    if (leaveError) return NextResponse.json({ error: "Unable to load the leave request." }, { status: 500 })
    if (!leave || leave.is_archived) return NextResponse.json({ error: "Active leave request not found." }, { status: 404 })
    if (String(leave.workflow_route || "").toLowerCase() !== "regional" || !isAnnualLeaveType(leave.leave_type_key)) {
      return NextResponse.json({ error: "Only regional annual leave references can be corrected here." }, { status: 400 })
    }
    if (!isRegionalManagerForwardedRequest(leave) || isRegionalManagerApprovalFinalized(leave) || leave.regional_manager_approved_at || leave.hr_approved_at) {
      return NextResponse.json({ error: "Reference corrections are available only while Regional Manager approval is pending." }, { status: 409 })
    }

    const { data: staff, error: staffError } = await admin
      .from("user_profiles")
      .select("region_id, assigned_location_id")
      .eq("id", leave.user_id)
      .maybeSingle()
    if (staffError || !staff) return NextResponse.json({ error: "Staff location could not be verified." }, { status: 404 })

    const ownedLocationIds = await resolveOwnedLocationIdsForRegionalOffice(admin, actor.assigned_location_id, actor.region_id)
    const inScope = leave.regional_hr_office_user_id === user.id
      || isRegionalManagerScopeMatch(actor.region_id, ownedLocationIds, staff.assigned_location_id, staff.region_id)
    if (!inScope) return NextResponse.json({ error: "This request is outside your Regional HR scope." }, { status: 403 })

    const previousReference = String(leave.memo_reference || "").trim()
    if (previousReference === memoReference) {
      return NextResponse.json({ success: true, changed: false, memo_reference: memoReference })
    }

    const savedAt = new Date().toISOString()
    let updateQuery: any = admin
      .from("leave_plan_requests")
      .update({ memo_reference: memoReference, updated_at: savedAt })
      .eq("id", requestId)
      .eq("workflow_route", "regional")
      .eq("status", leave.status)
      .or("is_archived.is.null,is_archived.eq.false")
      .is("regional_manager_approved_at", null)
      .is("hr_approved_at", null)
    updateQuery = leave.memo_reference == null
      ? updateQuery.is("memo_reference", null)
      : updateQuery.eq("memo_reference", leave.memo_reference)

    const { data: updated, error: updateError } = await updateQuery
      .select("id, status, memo_reference")
      .maybeSingle()
    if (updateError) return NextResponse.json({ error: "Could not save the corrected memo reference." }, { status: 500 })
    if (!updated) return NextResponse.json({ error: "The request changed while you were correcting its reference. Reload and try again." }, { status: 409 })

    const { error: auditError } = await admin.from("leave_workflow_audit_events").insert({
      request_id: requestId,
      actor_user_id: user.id,
      event_type: "regional_hr_corrected_memo_reference",
      from_status: leave.status,
      to_status: leave.status,
      metadata: {
        old_reference: previousReference || null,
        new_reference: memoReference,
        correction_reason: reason,
        corrected_at: savedAt,
      },
    })
    if (auditError) {
      await admin.from("leave_plan_requests")
        .update({ memo_reference: leave.memo_reference, updated_at: new Date().toISOString() })
        .eq("id", requestId)
        .eq("memo_reference", memoReference)
        .eq("status", leave.status)
        .is("regional_manager_approved_at", null)
        .is("hr_approved_at", null)
      return NextResponse.json({ error: "The reference was not saved because its audit record could not be recorded." }, { status: 500 })
    }

    const recipientIds = [...new Set([leave.user_id, leave.regional_manager_user_id, leave.regional_manager_id].filter(Boolean).map(String))]
    if (recipientIds.length) {
      const { error: notificationError } = await admin.from("staff_notifications").insert(recipientIds.map((recipientId) => ({
        recipient_id: recipientId,
        sender_id: user.id,
        sender_role: String(actor.role || "regional_hr"),
        sender_label: "Regional HR Office",
        message: `Regional HR corrected the official annual leave memo reference to ${memoReference}. Reason: ${reason}`,
        notification_type: "leave_memo_reference_corrected",
        is_read: false,
        data: { leave_plan_request_id: requestId, memo_reference: memoReference },
        action_url: "/dashboard/leave-management",
      })))
      if (notificationError) console.error("[regional-reference] Notification insert failed:", notificationError.message)
    }

    return NextResponse.json({ success: true, changed: true, memo_reference: updated.memo_reference })
  } catch (error) {
    console.error("[regional-reference] Correction failed:", error)
    return NextResponse.json({ error: "Unable to correct the Regional HR memo reference." }, { status: 500 })
  }
}
