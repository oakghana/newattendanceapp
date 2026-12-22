import { NextRequest, NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isAnnualLeaveType } from "@/lib/annual-leave-processing"
import { isRegionalHrRole } from "@/lib/annual-leave-date-edit"
import { resolveOwnedLocationIdsForRegionalOffice } from "@/lib/regional-manager-scope"
import { validateMemoThrough, normalizeMemoThrough } from "@/lib/leave-memo-through"
import { isRegionalManagerForwardedRequest } from "@/lib/regional-leave-queue"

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
      return NextResponse.json({ error: "Only Regional HR roles can correct a regional leave memo Through section." }, { status: 403 })
    }

    const body = await request.json().catch(() => null)
    const requestId = String(body?.leave_plan_request_id || "").trim()
    const memoThrough = validateMemoThrough(body?.memo_through)
    const reason = String(body?.reason || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim()
    if (!REQUEST_ID_PATTERN.test(requestId)) return NextResponse.json({ error: "A valid leave request id is required." }, { status: 400 })
    if (!memoThrough) return NextResponse.json({ error: "Complete all THRO fields and keep each value within the allowed length." }, { status: 400 })
    if (reason.length < 5 || reason.length > 1000) {
      return NextResponse.json({ error: "Enter a correction reason between 5 and 1,000 characters." }, { status: 400 })
    }

    const { data: leave, error: leaveError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, status, workflow_stage, workflow_route, leave_type_key, is_archived, regional_hr_office_user_id, regional_manager_user_id, regional_manager_id, regional_manager_approved_at, adjustment_breakdown, updated_at")
      .eq("id", requestId)
      .maybeSingle()
    if (leaveError) return NextResponse.json({ error: "Unable to load the leave request." }, { status: 500 })
    if (!leave || leave.is_archived) return NextResponse.json({ error: "Active leave request not found." }, { status: 404 })
    if (String(leave.workflow_route || "").toLowerCase() !== "regional" || !isAnnualLeaveType(leave.leave_type_key)) {
      return NextResponse.json({ error: "Through corrections are available only for regional annual leave memos." }, { status: 400 })
    }
    if (!isRegionalManagerForwardedRequest(leave) || String(leave.status || "").toLowerCase().includes("rejected")) {
      return NextResponse.json({ error: "This regional annual leave memo is not available for Through correction." }, { status: 409 })
    }

    const { data: staff, error: staffError } = await admin
      .from("user_profiles")
      .select("region_id, assigned_location_id")
      .eq("id", leave.user_id)
      .maybeSingle()
    if (staffError || !staff) return NextResponse.json({ error: "Staff location could not be verified." }, { status: 404 })

    const ownedLocationIds = await resolveOwnedLocationIdsForRegionalOffice(admin, actor.assigned_location_id, actor.region_id)
    const staffLocationId = String(staff.assigned_location_id || "")
    const inScope = leave.regional_hr_office_user_id === user.id
      || (staffLocationId
        ? ownedLocationIds.includes(staffLocationId)
        : Boolean(actor.region_id && staff.region_id && actor.region_id === staff.region_id))
    if (!inScope) return NextResponse.json({ error: "This request is outside your Regional HR scope." }, { status: 403 })

    const currentBreakdown = leave.adjustment_breakdown && typeof leave.adjustment_breakdown === "object" && !Array.isArray(leave.adjustment_breakdown)
      ? leave.adjustment_breakdown as Record<string, unknown>
      : {}
    const previousMemoThrough = normalizeMemoThrough(currentBreakdown.memo_through)
    const changed = previousMemoThrough.title !== memoThrough.title
      || previousMemoThrough.organization !== memoThrough.organization
      || previousMemoThrough.office !== memoThrough.office
    if (!changed) return NextResponse.json({ success: true, changed: false, memo_through: previousMemoThrough })

    const savedAt = new Date().toISOString()
    const updatedMemoThrough = {
      ...memoThrough,
      updated_by: user.id,
      updated_role: String(actor.role || "regional_hr"),
      updated_at: savedAt,
      correction_reason: reason,
    }
    const nextBreakdown = { ...currentBreakdown, memo_through: updatedMemoThrough }
    let updateQuery: any = admin
      .from("leave_plan_requests")
      .update({ adjustment_breakdown: nextBreakdown, updated_at: savedAt })
      .eq("id", requestId)
      .eq("workflow_route", "regional")
      .eq("status", leave.status)
      .or("is_archived.is.null,is_archived.eq.false")
    updateQuery = leave.workflow_stage == null
      ? updateQuery.is("workflow_stage", null)
      : updateQuery.eq("workflow_stage", leave.workflow_stage)
    updateQuery = leave.updated_at == null
      ? updateQuery.is("updated_at", null)
      : updateQuery.eq("updated_at", leave.updated_at)
    if (leave.regional_manager_approved_at == null) {
      updateQuery = updateQuery.is("regional_manager_approved_at", null)
    } else {
      updateQuery = updateQuery.eq("regional_manager_approved_at", leave.regional_manager_approved_at)
    }

    const { data: updated, error: updateError } = await updateQuery
      .select("id, status, adjustment_breakdown, updated_at")
      .maybeSingle()
    if (updateError) return NextResponse.json({ error: "Could not save the corrected Through section." }, { status: 500 })
    if (!updated) return NextResponse.json({ error: "The request changed while you were correcting its Through section. Reload and try again." }, { status: 409 })

    const { error: auditError } = await admin.from("leave_workflow_audit_events").insert({
      request_id: requestId,
      actor_user_id: user.id,
      event_type: "regional_hr_corrected_memo_through",
      from_status: leave.status,
      to_status: leave.status,
      metadata: {
        old_memo_through: previousMemoThrough,
        new_memo_through: memoThrough,
        correction_reason: reason,
        corrected_at: savedAt,
        after_regional_manager_approval: Boolean(leave.regional_manager_approved_at),
      },
    })
    if (auditError) {
      const rollbackAt = new Date().toISOString()
      const { error: rollbackError } = await admin.from("leave_plan_requests")
        .update({ adjustment_breakdown: currentBreakdown, updated_at: rollbackAt })
        .eq("id", requestId)
        .eq("status", leave.status)
        .eq("updated_at", savedAt)
      if (rollbackError) console.error("[regional-memo-through] Rollback failed:", rollbackError.message)
      return NextResponse.json({ error: "The Through section was not saved because its audit record could not be recorded." }, { status: 500 })
    }

    const recipientIds = [...new Set([leave.user_id, leave.regional_manager_user_id, leave.regional_manager_id].filter(Boolean).map(String))]
    if (recipientIds.length) {
      const { error: notificationError } = await admin.from("staff_notifications").insert(recipientIds.map((recipientId) => ({
        recipient_id: recipientId,
        sender_id: user.id,
        sender_role: String(actor.role || "regional_hr"),
        sender_label: "Regional HR Office",
        message: `Regional HR corrected the Through section of the annual leave memo. Reason: ${reason}`,
        notification_type: "leave_memo_through_corrected",
        is_read: false,
        data: { leave_plan_request_id: requestId, memo_through: memoThrough },
        action_url: "/dashboard/secretary-memos",
      })))
      if (notificationError) console.error("[regional-memo-through] Notification insert failed:", notificationError.message)
    }

    return NextResponse.json({
      success: true,
      changed: true,
      memo_through: updated.adjustment_breakdown?.memo_through || updatedMemoThrough,
      updated_at: updated.updated_at,
    })
  } catch (error) {
    console.error("[regional-memo-through] Correction failed:", error)
    return NextResponse.json({ error: "Unable to correct the regional annual leave memo Through section." }, { status: 500 })
  }
}
