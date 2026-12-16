import { NextRequest, NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isAnnualLeaveType } from "@/lib/annual-leave-processing"
import { calculateRequestedDays } from "@/lib/leave-planning"
import {
  HR_OFFICE_DATE_EDIT_STATUSES,
  REGIONAL_DATE_EDIT_STATUSES,
  isNonRegionalHrLeaveOfficeRole,
  isRegionalHrRole,
} from "@/lib/annual-leave-date-edit"
import { canNonRegionalPipelineAct } from "@/lib/hr-workflow"
import { isRegionalManagerScopeMatch, resolveOwnedLocationIdsForRegionalOffice } from "@/lib/regional-manager-scope"
import { getSavedRegionalReference } from "@/lib/regional-leave-queue"

export async function PATCH(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const { data: actor } = await admin
      .from("user_profiles")
      .select("id, role, first_name, last_name, region_id, assigned_location_id")
      .eq("id", user.id)
      .maybeSingle()
    if (!actor) return NextResponse.json({ error: "Profile not found" }, { status: 404 })

    const body = await request.json()
    const requestId = String(body?.leave_plan_request_id || "").trim()
    const start = String(body?.adjusted_start_date || "")
    const end = String(body?.adjusted_end_date || "")
    const reason = String(body?.reason || "").trim()
    const hasMemoReferenceInput = Object.prototype.hasOwnProperty.call(body || {}, "memo_reference")
    const submittedMemoReference = String(body?.memo_reference || "").trim()
    if (!requestId || !start || !end) {
      return NextResponse.json({ error: "A request, start date and end date are required." }, { status: 400 })
    }
    if (reason.length < 5) {
      return NextResponse.json({ error: "Give a reason of at least 5 characters. It is recorded with the change." }, { status: 400 })
    }

    const startDate = new Date(start)
    const endDate = new Date(end)
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || endDate < startDate) {
      return NextResponse.json({ error: "The end date must be on or after the start date." }, { status: 400 })
    }
    const days = calculateRequestedDays(start, end)
    if (!days || days <= 0) return NextResponse.json({ error: "The selected dates give zero working leave days." }, { status: 400 })

    const { data: leave, error: leaveError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, status, workflow_stage, hod_decision, is_archived, leave_type_key, workflow_route, regional_hr_office_user_id, regional_manager_id, regional_manager_approved_at, hr_approved_at, memo_reference_locked, memo_reference, preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date")
      .eq("id", requestId)
      .maybeSingle()
    if (leaveError) throw leaveError
    if (!leave) return NextResponse.json({ error: "Leave request not found." }, { status: 404 })
    if ((leave as any).is_archived) return NextResponse.json({ error: "This request was removed from active leave records." }, { status: 409 })
    if (!isAnnualLeaveType(leave.leave_type_key)) {
      return NextResponse.json({ error: "Only annual leave dates can be changed here." }, { status: 400 })
    }

    const status = String(leave.status || "")
    const workflowStage = String((leave as any).workflow_stage || "").toLowerCase()
    const isRegionalRoute = String(leave.workflow_route || "").toLowerCase() === "regional"
    let memoReferenceToSave: string | null = null
    let wasForwardedToManager = false

    if (isRegionalRoute) {
      if (!isRegionalHrRole(actor.role)) {
        return NextResponse.json({ error: "Only Regional HR can change regional annual leave dates." }, { status: 403 })
      }
      const forwardedManagerStatuses = new Set(["pending_regional_manager_approval", "regional_rejected", "manager_rejected", "hod_changes_requested", "hod_rejected"])
      const waitingForManager = forwardedManagerStatuses.has(status) || workflowStage === "pending_regional_manager_approval"
      wasForwardedToManager = waitingForManager
      const managerApprovalFinalized = ["approved", "regional_manager_approved"].includes(status) || Boolean(leave.regional_manager_approved_at)
      if ((!REGIONAL_DATE_EDIT_STATUSES.includes(status) && !forwardedManagerStatuses.has(status)) || managerApprovalFinalized) {
        return NextResponse.json(
          { error: "The Regional Manager has approved this request, so its dates are locked.", code: "DATES_LOCKED" },
          { status: 409 },
        )
      }
      const savedReference = getSavedRegionalReference(leave)
      const enteredReference = hasMemoReferenceInput
        ? getSavedRegionalReference({ memo_reference: submittedMemoReference })
        : savedReference
      if (hasMemoReferenceInput) memoReferenceToSave = enteredReference
      if (hasMemoReferenceInput && !enteredReference) {
        return NextResponse.json({ error: "Enter a valid official Regional HR reference number." }, { status: 400 })
      }
      if (waitingForManager && !enteredReference) {
        return NextResponse.json({ error: "A valid Regional HR reference is required while editing a request already forwarded to the Regional Manager." }, { status: 400 })
      }

      const { data: staff } = await admin
        .from("user_profiles")
        .select("region_id, assigned_location_id")
        .eq("id", leave.user_id)
        .maybeSingle()
      const ownedLocationIds = await resolveOwnedLocationIdsForRegionalOffice(
        admin,
        actor.assigned_location_id,
        actor.region_id,
      )
      const inScope =
        leave.regional_hr_office_user_id === user.id ||
        isRegionalManagerScopeMatch(actor.region_id, ownedLocationIds, staff?.assigned_location_id, staff?.region_id)
      if (!inScope) {
        return NextResponse.json({ error: "This request is outside your regional scope." }, { status: 403 })
      }
    } else {
      if (!isNonRegionalHrLeaveOfficeRole(actor.role)) {
        return NextResponse.json({ error: "Only HR Leave Office can change non-regional annual leave dates." }, { status: 403 })
      }
      if (!canNonRegionalPipelineAct(leave.workflow_route)) {
        return NextResponse.json({ error: "This request is not handled by HR Leave Office." }, { status: 403 })
      }
      if (!HR_OFFICE_DATE_EDIT_STATUSES.includes(status) || leave.hr_approved_at || leave.memo_reference_locked) {
        return NextResponse.json(
          { error: "HR Executive has approved this request, so its dates are locked.", code: "DATES_LOCKED" },
          { status: 409 },
        )
      }
    }

    const editedAt = new Date().toISOString()
    const { data: updated, error: updateError } = await admin
      .from("leave_plan_requests")
      .update({
        ...(wasForwardedToManager ? {
          status: "pending_regional_manager_approval",
          workflow_stage: "pending_regional_manager_approval",
          hod_decision: null,
          manager_recommendation: reason,
        } : {}),
        preferred_start_date: start,
        preferred_end_date: end,
        adjusted_start_date: start,
        adjusted_end_date: end,
        requested_days: days,
        adjusted_days: days,
        adjustment_reason: reason,
        ...(memoReferenceToSave ? { memo_reference: memoReferenceToSave } : {}),
        updated_at: editedAt,
      })
      .eq("id", requestId)
      .eq("status", status)
      .select("id, status, preferred_start_date, preferred_end_date, requested_days")
      .maybeSingle()
    if (updateError) throw updateError
    if (!updated) {
      return NextResponse.json({ error: "This request changed while you were editing it. Reload and try again." }, { status: 409 })
    }

    const { error: auditError } = await admin.from("leave_workflow_audit_events").insert({
      request_id: requestId,
      actor_user_id: user.id,
      event_type: wasForwardedToManager ? "regional_hr_updated_forwarded_annual_leave" : "regional_hr_adjusted_annual_leave",
      from_status: status,
      to_status: wasForwardedToManager ? "pending_regional_manager_approval" : status,
      metadata: {
        reason,
        previous_workflow_stage: leave.workflow_stage || null,
        manager_review_reopened: wasForwardedToManager,
        old_start_date: leave.adjusted_start_date || leave.preferred_start_date || null,
        old_end_date: leave.adjusted_end_date || leave.preferred_end_date || null,
        new_start_date: start,
        new_end_date: end,
        old_reference: getSavedRegionalReference(leave),
        new_reference: memoReferenceToSave || getSavedRegionalReference(leave),
      },
    })
    if (auditError) console.warn("[annual-dates] audit insert failed:", auditError.message)

    const reviewerName = [String(actor.first_name || "").trim(), String(actor.last_name || "").trim()].filter(Boolean).join(" ") || "HR"
    await admin
      .from("staff_notifications")
      .insert({
        recipient_id: leave.user_id,
        type: "leave_plan_dates_updated",
        title: "Your annual leave dates were updated",
        message: `${reviewerName} updated your annual leave to ${start} to ${end} (${days} day(s)). Reason: ${reason}`,
        data: {
          leave_plan_request_id: requestId,
          adjusted_start_date: start,
          adjusted_end_date: end,
          memo_reference: memoReferenceToSave || getSavedRegionalReference(leave),
          workflow_stage: wasForwardedToManager ? "pending_regional_manager_approval" : workflowStage,
        },
        is_read: false,
      })
      .then(() => {}, () => {})

    return NextResponse.json({ success: true, adjusted_days: days, start_date: start, end_date: end })
  } catch (error: any) {
    console.error("[annual-dates] PATCH error:", error)
    return NextResponse.json({ error: error?.message || "Failed to update annual leave dates." }, { status: 500 })
  }
}
