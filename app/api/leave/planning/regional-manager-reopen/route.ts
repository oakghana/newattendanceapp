import { NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { findRegionalManagerReviewersForStaff, isRegionalManagerScopeMatch, resolveOwnedLocationIdsForRegionalManager } from "@/lib/regional-manager-scope"
import { getSavedRegionalReference } from "@/lib/regional-leave-queue"

export const dynamic = "force-dynamic"

const REGIONAL_MANAGER_ROLES = new Set(["regional_manager", "regional_manager_officer"])
const APPROVED_STATUSES = new Set(["approved", "regional_manager_approved"])
function normalizeRole(value: string | null | undefined) {
  return String(value || "").toLowerCase().trim().replace(/[\s-]+/g, "_")
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: "Authentication required." }, { status: 401 })

    const body = await request.json().catch(() => null)
    const requestId = String(body?.leavePlanRequestId || "").trim()
    const reason = String(body?.reason || "").trim()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      return NextResponse.json({ error: "A valid leave request id is required." }, { status: 400 })
    }
    if (reason.length < 10 || reason.length > 1000) {
      return NextResponse.json({ error: "Enter a clear reason of 10 to 1,000 characters." }, { status: 400 })
    }

    const admin = await createAdminClient()
    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, assigned_location_id, region_id")
      .eq("id", user.id)
      .maybeSingle()
    if (profileError || !profile) return NextResponse.json({ error: "Profile not found." }, { status: 404 })

    if (!REGIONAL_MANAGER_ROLES.has(normalizeRole(profile.role))) {
      return NextResponse.json({ error: "Only a Regional Manager can reopen an approved regional annual leave request." }, { status: 403 })
    }

    const { data: leaveRequest, error: requestError } = await admin
      .from("leave_plan_requests")
      .select(`
        id, user_id, leave_type_key, workflow_route, workflow_stage, status, is_archived, memo_reference, reference_number,
        regional_manager_user_id, regional_manager_id, regional_manager_approved_at,
        payment_memo_forwarded_to_accounts, accounts_acknowledgment_at, memo_reference_locked,
        regional_manager_approval_note,
        user:user_profiles!leave_plan_requests_user_id_fkey(assigned_location_id, region_id)
      `)
      .eq("id", requestId)
      .maybeSingle()
    if (requestError) return NextResponse.json({ error: "Unable to load the leave request." }, { status: 500 })
    if (!leaveRequest || leaveRequest.is_archived) return NextResponse.json({ error: "Leave request not found." }, { status: 404 })

    const status = String(leaveRequest.status || "").toLowerCase()
    const leaveType = String(leaveRequest.leave_type_key || "").toLowerCase()
    if (String(leaveRequest.workflow_route || "").toLowerCase() !== "regional" || !["annual", "annual_leave"].includes(leaveType)) {
      return NextResponse.json({ error: "Only approved regional annual leave can be reopened here." }, { status: 400 })
    }
    if (!APPROVED_STATUSES.has(status)) {
      return NextResponse.json({ error: "This request is no longer approved." }, { status: 409 })
    }
    if (leaveRequest.payment_memo_forwarded_to_accounts || leaveRequest.accounts_acknowledgment_at) {
      return NextResponse.json({ error: "This leave has already been sent to Accounts. Ask HR Records to cancel the payment advice before reopening it." }, { status: 409 })
    }

    const staffProfile = Array.isArray(leaveRequest.user) ? leaveRequest.user[0] : leaveRequest.user
    const ownedLocationIds = await resolveOwnedLocationIdsForRegionalManager(
      admin,
      user.id,
      profile.assigned_location_id,
      profile.region_id,
    )
    const withinManagerScope = isRegionalManagerScopeMatch(
      profile.region_id,
      ownedLocationIds,
      staffProfile?.assigned_location_id,
      staffProfile?.region_id,
    )
    if (!withinManagerScope) return NextResponse.json({ error: "This request is outside your assigned Regional Manager scope." }, { status: 403 })

    const hasManagerApprovalEvidence = Boolean(leaveRequest.regional_manager_approved_at)
      || Boolean(leaveRequest.regional_manager_id)
      || status === "regional_manager_approved"
    if (!hasManagerApprovalEvidence) {
      return NextResponse.json({ error: "This request does not have a recorded Regional Manager approval to reopen." }, { status: 409 })
    }

    const hasReference = Boolean(getSavedRegionalReference(leaveRequest))
    const reopenStatus = hasReference ? "pending_regional_manager_approval" : "pending_regional_hr_review"
    const reopenStage = hasReference ? "pending_regional_manager_approval" : "regional_hr_review"
    const updatedAt = new Date().toISOString()
    const { data: updated, error: updateError } = await admin
      .from("leave_plan_requests")
      .update({
        status: reopenStatus,
        workflow_stage: reopenStage,
        hod_decision: null,
        manager_recommendation: reason,
        regional_manager_id: null,
        regional_manager_user_id: leaveRequest.regional_manager_user_id || user.id,
        regional_manager_name: null,
        regional_manager_approved_at: null,
        regional_manager_approval_note: `Approval reopened: ${reason}`,
        regional_manager_signature_data_url: null,
        regional_manager_signature_text: null,
        hr_approver_id: null,
        hr_approver_name: null,
        hr_approved_at: null,
        hr_approval_note: null,
        hr_signature_data_url: null,
        memo_generated: false,
        memo_generated_at: null,
        memo_token: null,
        payment_memo_generated: false,
        payment_memo_forwarded_at: null,
        payment_due_amount: null,
        updated_at: updatedAt,
      })
      .eq("id", requestId)
      .eq("status", leaveRequest.status)
      .or("is_archived.is.null,is_archived.eq.false")
      .select("id")
      .maybeSingle()
    if (updateError) return NextResponse.json({ error: "Unable to reopen this leave request." }, { status: 500 })
    if (!updated) return NextResponse.json({ error: "Another reviewer changed this request. Refresh and try again." }, { status: 409 })

    let reviewerAssignmentsUpdated = true
    if (hasReference) {
      try {
        const reviewers = await findRegionalManagerReviewersForStaff(admin, String(leaveRequest.user_id))
        const reviewerIds = new Set([user.id, ...reviewers.map((reviewer) => reviewer.id)])
        const reviewRows = Array.from(reviewerIds).map((reviewerId) => ({
          leave_plan_request_id: requestId,
          reviewer_id: reviewerId,
          reviewer_role: "regional_manager",
          decision: "pending",
          recommendation: reason,
          reviewed_at: null,
          updated_at: updatedAt,
        }))
        const { error: resetError } = await admin
          .from("leave_plan_reviews")
          .upsert(reviewRows, { onConflict: "leave_plan_request_id,reviewer_id" })
        if (resetError) throw resetError
      } catch (resetError) {
        reviewerAssignmentsUpdated = false
        console.error("[regional-manager-reopen] Request reopened, but reviewer rows will be recovered from the active stage:", resetError)
      }
    }

    const { error: auditError } = await admin.from("leave_workflow_audit_events").insert({
      request_id: requestId,
      actor_user_id: user.id,
      event_type: "regional_manager_disapproved_annual_leave",
      from_status: leaveRequest.status,
      to_status: reopenStatus,
      metadata: {
        reason,
        returned_to_regional_hr_for_reference: !hasReference,
        previous_regional_manager_id: leaveRequest.regional_manager_id || null,
        previous_approved_at: leaveRequest.regional_manager_approved_at || null,
      },
    })
    if (auditError) console.error("[regional-manager-reopen] Audit insert failed:", auditError.message)

    const { error: notificationError } = await admin.from("staff_notifications").insert({
      recipient_id: leaveRequest.user_id,
      sender_id: user.id,
      sender_role: String(profile.role || "regional_manager").slice(0, 50),
      sender_label: "Regional Manager",
      message: hasReference
        ? `Your approved regional annual leave was returned to the Regional Manager approval queue. Reason: ${reason}`
        : `Your approved regional annual leave was returned to Regional HR because its official reference is missing. Regional HR must add the reference and forward it again. Reason: ${reason}`,
      notification_type: "regional_annual_leave_reopened",
      is_read: false,
      action_url: "/dashboard/leave-planning",
      data: { leave_plan_request_id: requestId, status: reopenStatus, returned_to_regional_hr_for_reference: !hasReference, reason },
    })
    if (notificationError) console.error("[regional-manager-reopen] Staff notification failed:", notificationError.message)

    return NextResponse.json({
      success: true,
      returnedToRegionalHr: !hasReference,
      reviewerAssignmentsUpdated,
      auditRecorded: !auditError,
      staffNotified: !notificationError,
    })
  } catch (error) {
    console.error("[regional-manager-reopen] Reopen failed:", error)
    return NextResponse.json({ error: "Unable to reopen the approved regional annual leave request." }, { status: 500 })
  }
}
