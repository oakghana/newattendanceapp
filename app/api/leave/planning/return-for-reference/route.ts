import { NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isRegionalManagerScopeMatch, resolveOwnedLocationIdsForRegionalManager } from "@/lib/regional-manager-scope"
import { getSavedRegionalReference, isRegionalAnnualMissingReferenceReview } from "@/lib/regional-leave-queue"

export const dynamic = "force-dynamic"

const REGIONAL_MANAGER_ROLES = new Set(["regional_manager", "regional_manager_officer"])
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: "Authentication required." }, { status: 401 })

    const body = await request.json().catch(() => null)
    const rawRequestIds = Array.isArray(body?.requestIds)
      ? body.requestIds
      : [body?.leavePlanRequestId]
    const normalizedRequestIds = (rawRequestIds as unknown[]).map((value) => String(value || "").trim())
    const requestIds: string[] = Array.from(new Set(normalizedRequestIds.filter((value): value is string => value.length > 0)))
    const reason = String(body?.reason || "").trim()
    if (requestIds.length === 0 || requestIds.length > 250 || requestIds.some((id) => !UUID_PATTERN.test(id))) {
      return NextResponse.json({ error: "Provide between 1 and 250 valid leave request ids." }, { status: 400 })
    }
    if (reason.length < 10 || reason.length > 1000) {
      return NextResponse.json({ error: "Enter a clear note of 10 to 1,000 characters for Regional HR." }, { status: 400 })
    }

    const admin = await createAdminClient()
    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, assigned_location_id, region_id")
      .eq("id", user.id)
      .maybeSingle()
    if (profileError || !profile || !REGIONAL_MANAGER_ROLES.has(String(profile?.role || "").toLowerCase().trim().replace(/[\s-]+/g, "_"))) {
      return NextResponse.json({ error: "Only a Regional Manager can return requests to Regional HR." }, { status: 403 })
    }

    const { data: requests, error: requestsError } = await admin
      .from("leave_plan_requests")
      .select(`
        id, user_id, status, workflow_stage, workflow_route, leave_type_key,
        memo_reference, reference_number, is_archived,
        regional_hr_office_user_id, payment_memo_forwarded_to_accounts, accounts_acknowledgment_at,
        user:user_profiles!leave_plan_requests_user_id_fkey(assigned_location_id, region_id)
      `)
      .in("id", requestIds)
    if (requestsError) return NextResponse.json({ error: "Unable to load the selected requests." }, { status: 500 })
    if ((requests || []).length !== requestIds.length) {
      return NextResponse.json({ error: "One or more selected requests no longer exist." }, { status: 404 })
    }

    const ownedLocationIds = await resolveOwnedLocationIdsForRegionalManager(
      admin,
      user.id,
      profile.assigned_location_id,
      profile.region_id,
    )
    for (const leave of requests || []) {
      if (leave.is_archived) return NextResponse.json({ error: "Archived requests cannot be returned from the manager queue." }, { status: 409 })
      const staff = Array.isArray((leave as any).user) ? (leave as any).user[0] : (leave as any).user
      if (!isRegionalManagerScopeMatch(profile.region_id, ownedLocationIds, staff?.assigned_location_id, staff?.region_id)) {
        return NextResponse.json({ error: "A selected request is outside your Regional Manager scope." }, { status: 403 })
      }
      if (!isRegionalAnnualMissingReferenceReview(leave) || getSavedRegionalReference(leave)) {
        return NextResponse.json({ error: "A selected request is no longer an annual regional request awaiting a reference." }, { status: 409 })
      }
      if (leave.payment_memo_forwarded_to_accounts || leave.accounts_acknowledgment_at) {
        return NextResponse.json({ error: "A selected request has already been sent to Accounts and cannot be returned through this tab." }, { status: 409 })
      }
    }

    const updatedAt = new Date().toISOString()
    const returned: any[] = []
    const conflicts: string[] = []
    const batches: any[][] = []
    for (let index = 0; index < (requests || []).length; index += 10) batches.push((requests || []).slice(index, index + 10))

    for (const batch of batches) {
      const results = await Promise.all(batch.map(async (leave: any) => {
        let update = admin
          .from("leave_plan_requests")
          .update({
            status: "pending_regional_hr_review",
            workflow_stage: "regional_hr_review",
            hod_decision: null,
            manager_recommendation: reason,
            regional_manager_id: null,
            regional_manager_approved_at: null,
            regional_manager_signature_data_url: null,
            regional_manager_signature_text: null,
            regional_manager_approval_note: `Returned for Regional HR reference: ${reason}`,
            memo_generated: false,
            memo_generated_at: null,
            memo_token: null,
            updated_at: updatedAt,
          })
          .eq("id", leave.id)
          .eq("status", leave.status)
        update = leave.workflow_stage == null
          ? update.is("workflow_stage", null)
          : update.eq("workflow_stage", leave.workflow_stage)
        update = leave.is_archived == null
          ? update.is("is_archived", null)
          : update.eq("is_archived", false)
        update = leave.memo_reference == null
          ? update.is("memo_reference", null)
          : update.eq("memo_reference", leave.memo_reference)
        update = leave.reference_number == null
          ? update.is("reference_number", null)
          : update.eq("reference_number", leave.reference_number)

        const { data, error } = await update.select("id").maybeSingle()
        if (error) {
          console.error("[return-for-reference] request update failed:", leave.id, error.message)
          return null
        }
        return data ? leave : null
      }))
      for (const leave of results) {
        if (leave) returned.push(leave)
      }
    }

    const returnedIds = new Set(returned.map((leave) => String(leave.id)))
    for (const id of requestIds) if (!returnedIds.has(id)) conflicts.push(id)
    if (returned.length === 0) {
      return NextResponse.json({ error: "None of the selected requests could be returned; refresh the queue and try again.", returnedCount: 0, conflictCount: conflicts.length }, { status: 409 })
    }

    const auditRows = returned.map((leave) => ({
      request_id: leave.id,
      actor_user_id: user.id,
      event_type: "regional_manager_returned_for_reference",
      from_status: leave.status,
      to_status: "pending_regional_hr_review",
      metadata: { reason, returned_for_missing_reference: true },
    }))
    const { error: auditError } = await admin.from("leave_workflow_audit_events").insert(auditRows)
    if (auditError) console.error("[return-for-reference] audit insert failed:", auditError.message)

    const notifications = returned.flatMap((leave) => {
      const message = `A regional annual leave request was returned by the Regional Manager because the official reference is missing. Add the reference and forward it again. Reason: ${reason}`
      const rows: any[] = [{
        recipient_id: leave.user_id,
        sender_id: user.id,
        sender_role: String(profile.role || "regional_manager").slice(0, 50),
        sender_label: "Regional Manager",
        message: `Your regional annual leave was returned to Regional HR because its official reference is missing. Reason: ${reason}`,
        notification_type: "regional_annual_leave_returned_for_reference",
        is_read: false,
        action_url: "/dashboard/leave-planning",
        data: { leave_plan_request_id: leave.id, status: "pending_regional_hr_review", reason },
      }]
      if (leave.regional_hr_office_user_id) rows.push({
        recipient_id: leave.regional_hr_office_user_id,
        sender_id: user.id,
        sender_role: String(profile.role || "regional_manager").slice(0, 50),
        sender_label: "Regional Manager",
        message,
        notification_type: "regional_annual_leave_reference_needed",
        is_read: false,
        action_url: "/dashboard/leave-management?tab=leave-planning",
        data: { leave_plan_request_id: leave.id, status: "pending_regional_hr_review", reason },
      })
      return rows
    })
    const { error: notificationError } = await admin.from("staff_notifications").insert(notifications)
    if (notificationError) console.error("[return-for-reference] notifications failed:", notificationError.message)

    return NextResponse.json({
      success: true,
      returnedCount: returned.length,
      conflictCount: conflicts.length,
      auditRecorded: !auditError,
      notificationsSent: !notificationError,
    })
  } catch (error) {
    console.error("[return-for-reference] failed:", error)
    return NextResponse.json({ error: "Unable to return requests to Regional HR." }, { status: 500 })
  }
}
