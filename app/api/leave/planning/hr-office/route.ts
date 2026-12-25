// HR Leave Office Route - Handles HR office adjustments with conditional reason field
import { NextRequest, NextResponse } from "next/server"
import { notifyLeaveHrOfficeForwarded } from "@/lib/workflow-emails"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isHrLeaveOfficeRole, isHrApproverRole, HR_OFFICE_PENDING_STATUSES, resolveAnnualLeaveAdviceYear } from "@/lib/leave-planning"
import { canNonRegionalPipelineAct, canSelfLeavePipelineAct } from "@/lib/hr-workflow"
import { isAnnualLeaveType } from "@/lib/annual-leave-processing"
import { calculateAnnualLeaveMemoBreakdown, countPublicHolidayDaysInRange, extractAlreadyEnjoyedDays } from "@/lib/annual-leave-calculator"
import { resolveEntitlementFromProfile } from "@/lib/annual-leave-entitlement"
import { validateMemoThrough } from "@/lib/leave-memo-through"
import { getAdditionalLeaveMemoCc, getPermanentLeaveMemoCc } from "@/lib/leave-memo-cc"
import { normalizeAnnualLeaveMemoContent } from "@/lib/annual-leave-memo-content"

function isValidIsoDate(value: unknown): value is string {
  const normalized = String(value || "")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return false
  const date = new Date(`${normalized}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === normalized
}

export async function PATCH(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const { data: profile } = await admin.from("user_profiles").select("id, role, department_id, departments(name, code)").eq("id", user.id).single()
    if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 })
    const role = String((profile as any).role || "").toLowerCase().trim().replace(/[-\s]+/g, "_")
    const deptName = (profile as any)?.departments?.name || null
    const deptCode = (profile as any)?.departments?.code || null
    if (!(isHrLeaveOfficeRole(role) || isHrApproverRole(role, deptName, deptCode) || role === "admin")) {
      return NextResponse.json({ error: "Only HR Leave Office staff can edit leave requests." }, { status: 403 })
    }

    const body = await request.json()
    const requestId = String(body.leave_plan_request_id || "")
    if (!requestId) return NextResponse.json({ error: "leave_plan_request_id is required." }, { status: 400 })
    const { data: existing, error: fetchError } = await admin.from("leave_plan_requests")
      .select("id, status, workflow_route, hr_approved_at, memo_reference, memo_reference_locked")
      .eq("id", requestId)
      .single()
    if (fetchError || !existing) return NextResponse.json({ error: "Leave request not found." }, { status: 404 })
    if (String(existing.status || "").toLowerCase() !== "hr_office_forwarded" || existing.hr_approved_at || existing.memo_reference_locked || String(existing.memo_reference || "").trim()) {
      return NextResponse.json({ error: "This leave request can no longer be edited because HR Executive approval or the official reference has been recorded." }, { status: 409 })
    }
    if (!canNonRegionalPipelineAct((existing as any).workflow_route) && !canSelfLeavePipelineAct((existing as any).workflow_route)) {
      return NextResponse.json({ error: "This request is not handled by HR Leave Office." }, { status: 403 })
    }

    const start = String(body.adjusted_start_date || body.preferred_start_date || "")
    const end = String(body.adjusted_end_date || body.preferred_end_date || "")
    const startDate = new Date(start)
    const endDate = new Date(end)
    if (!start || !end || Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || endDate < startDate) {
      return NextResponse.json({ error: "A valid start and end date are required." }, { status: 400 })
    }
    const days = Math.floor((endDate.getTime() - startDate.getTime()) / 86400000) + 1
    const now = new Date().toISOString()
    const { data: updated, error: updateError } = await admin.from("leave_plan_requests").update({
      preferred_start_date: start,
      preferred_end_date: end,
      adjusted_start_date: start,
      adjusted_end_date: end,
      requested_days: days,
      adjusted_days: days,
      reason: body.reason == null ? undefined : String(body.reason).trim(),
      adjustment_reason: body.adjustment_reason == null ? undefined : String(body.adjustment_reason).trim(),
      status: "pending_hr_leave_processing",
      workflow_stage: "hr_leave_office",
      hr_approver_id: null,
      hr_approver_name: null,
      hr_approved_at: null,
      hr_approval_note: null,
      updated_at: now,
    }).eq("id", requestId).select("id, status, workflow_stage, preferred_start_date, preferred_end_date, requested_days").single()
    if (updateError) throw updateError
    return NextResponse.json({ request: updated, message: "Leave request updated and returned to HR Leave Office processing." })
  } catch (error: any) {
    console.error("[hr-office] edit error:", error)
    return NextResponse.json({ error: error?.message || "Failed to edit leave request." }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, first_name, last_name, department_id, departments(name, code)")
      .eq("id", user.id)
      .single()

    if (profileError || !profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 })
    }

    const role = String((profile as any).role || "")
      .toLowerCase()
      .trim()
      .replace(/[-\s]+/g, "_")
    const deptName = (profile as any)?.departments?.name || null
    const deptCode = (profile as any)?.departments?.code || null

    // Allow HR Leave Office role or any HR approver / admin
    const canAct =
      isHrLeaveOfficeRole(role) ||
      isHrApproverRole(role, deptName, deptCode) ||
      role === "admin"

    if (!canAct) {
      return NextResponse.json(
        { error: "Only HR Leave Office staff can perform this action." },
        { status: 403 },
      )
    }

    const body = await request.json()
    const {
      leave_plan_request_id,
      adjusted_start_date,
      adjusted_end_date,
      adjusted_days,
      adjustment_reason,
      outstanding_leave_days_added,
      holiday_days_deducted,
      travelling_days_added,
      prior_leave_days_deducted,
      memo_reference,
      memo_draft_subject,
      memo_draft_body,
      memo_draft_cc,
      memo_through,
      memo_draft_table,
      // Support both field names — client sends forwarded_to_hr_approver_id
      hr_approver_id,
      forwarded_to_hr_approver_id,
    } = body
    const hasMemoDraftCc = Object.prototype.hasOwnProperty.call(body, "memo_draft_cc")
    const hasMemoDraftTable = Object.prototype.hasOwnProperty.call(body, "memo_draft_table")
  const memoDraftTableInput = memo_draft_table && typeof memo_draft_table === "object" && !Array.isArray(memo_draft_table)
    ? memo_draft_table as Record<string, unknown>
    : null
  const clearMemoDraftTable = hasMemoDraftTable && memo_draft_table === null
  if (hasMemoDraftTable && !memoDraftTableInput && !clearMemoDraftTable) {
    return NextResponse.json({ error: "Memo table fields must be submitted as an object or null." }, { status: 400 })
  }

    // Resolve the HR executive ID from whichever field was sent
    const resolvedHrApproverId = forwarded_to_hr_approver_id || hr_approver_id || null

    if (!leave_plan_request_id) {
      return NextResponse.json({ error: "leave_plan_request_id is required." }, { status: 400 })
    }

    if (!adjusted_start_date || !adjusted_end_date) {
      return NextResponse.json(
        { error: "Adjusted start and end dates are required." },
        { status: 400 },
      )
    }

    // Verify the request exists and is in a state the HR office can process
    const { data: leaveRequest, error: fetchError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, status, requested_days, preferred_start_date, preferred_end_date, leave_type_key, entitlement_days, outstanding_leave_days_added, holiday_days_deducted, prior_leave_days_deducted, travelling_days_added, adjustment_reason, staff_category, leave_year_period, memo_reference, memo_reference_locked, workflow_route, memo_draft_subject, memo_draft_body, memo_subject, memo_body, memo_draft_cc, adjustment_breakdown")
      .eq("id", leave_plan_request_id)
      .single()

    if (fetchError || !leaveRequest) {
      return NextResponse.json({ error: "Leave request not found." }, { status: 404 })
    }

    const currentStatus = String((leaveRequest as any).status || "")
    // HR Leave Office handles the legacy pipeline and the dedicated self-leave
    // pipeline. Ordinary regional requests remain with Regional HR Office.
    const workflowRoute = (leaveRequest as any).workflow_route
    if (!canNonRegionalPipelineAct(workflowRoute) && !canSelfLeavePipelineAct(workflowRoute)) {
      return NextResponse.json({ error: "Ordinary regional leave requests do not go through HR Leave Office. Use the Regional HR Office forward action." }, { status: 403 })
    }
    if (!(HR_OFFICE_PENDING_STATUSES as string[]).includes(currentStatus) && currentStatus !== "pending_hr_leave_processing" && currentStatus !== "hr_office_forwarded") {
      return NextResponse.json(
        {
          error: `This request cannot be processed in its current state (${currentStatus}). It must be HOD-approved or have HOD changes requested first.`,
        },
        { status: 400 },
      )
    }

    // Reason for adjustment is mandatory for annual leave, optional for all other leave types
    const leaveTypeKey = String((leaveRequest as any).leave_type_key || "").toLowerCase()
    const requestIsAnnual = isAnnualLeaveType(leaveTypeKey)
    const persistedHolidayDays = requestIsAnnual ? 0 : Math.max(0, Number(holiday_days_deducted ?? (leaveRequest as any).holiday_days_deducted ?? 0))
    const existingAdjustmentBreakdown = (leaveRequest as any).adjustment_breakdown && typeof (leaveRequest as any).adjustment_breakdown === "object" && !Array.isArray((leaveRequest as any).adjustment_breakdown)
      ? (leaveRequest as any).adjustment_breakdown as Record<string, unknown>
      : {}
    let expectedAnnualGrant: number | null = null
    if (requestIsAnnual) {
      const { data: annualStaffProfile, error: annualStaffProfileError } = await admin
        .from("user_profiles")
        .select("staff_category, position, date_of_appointment, hire_date, years_of_service, annual_leave_days")
        .eq("id", leaveRequest.user_id)
        .maybeSingle()
      if (annualStaffProfileError || !annualStaffProfile) {
        return NextResponse.json({ error: "Staff entitlement profile could not be verified." }, { status: 404 })
      }
      const priorLeaveDays = Math.max(0, Number(prior_leave_days_deducted ?? (leaveRequest as any).prior_leave_days_deducted ?? existingAdjustmentBreakdown.prior_leave_days ?? 0))
      const hasStoredPriorLeaveDays = prior_leave_days_deducted != null
        || (leaveRequest as any).prior_leave_days_deducted != null || existingAdjustmentBreakdown.prior_leave_days != null
      const daysAlreadyEnjoyed = hasStoredPriorLeaveDays
        ? priorLeaveDays
        : Math.max(0, Number(extractAlreadyEnjoyedDays(adjustment_reason || (leaveRequest as any).adjustment_reason || memo_draft_body || (leaveRequest as any).memo_draft_body) || 0))
      const outstandingDays = Math.max(0, Number(outstanding_leave_days_added ?? (leaveRequest as any).outstanding_leave_days_added ?? existingAdjustmentBreakdown.outstanding_days ?? 0))
      const travellingDays = Math.max(0, Number(travelling_days_added ?? (leaveRequest as any).travelling_days_added ?? existingAdjustmentBreakdown.travelling_days ?? 2))
      const profileEntitlement = resolveEntitlementFromProfile(annualStaffProfile).annualLeaveDays
      const baseEntitlementDays = Math.max(0, Number(profileEntitlement || (leaveRequest as any).entitlement_days || (leaveRequest as any).requested_days || 0))
      expectedAnnualGrant = calculateAnnualLeaveMemoBreakdown({
        baseEntitlementDays,
        daysAlreadyEnjoyed,
        outstandingDays,
        travellingDays,
      }).grantedDays
    }
    const rawMemoSubject = String(memo_draft_subject || (leaveRequest as any).memo_draft_subject || (leaveRequest as any).memo_subject || "").trim()
    const rawMemoBody = String(memo_draft_body || (leaveRequest as any).memo_draft_body || (leaveRequest as any).memo_body || "").trim()
    const annualMemoContent = requestIsAnnual
      ? normalizeAnnualLeaveMemoContent(
          resolveAnnualLeaveAdviceYear(adjusted_start_date, (leaveRequest as any).leave_year_period),
          rawMemoSubject,
          rawMemoBody,
        )
      : null
    const resolvedMemoSubject = annualMemoContent?.subject || rawMemoSubject
    const resolvedMemoBody = annualMemoContent?.body || rawMemoBody
    if (!resolvedMemoSubject || resolvedMemoSubject.length > 200 || !resolvedMemoBody || resolvedMemoBody.length > 20000) {
      return NextResponse.json({ error: "Memo subject and content are required (max 200 and 20,000 characters)." }, { status: 400 })
    }
    if (requestIsAnnual && (!adjustment_reason || String(adjustment_reason).trim().length < 5)) {
      return NextResponse.json(
        { error: "A detailed adjustment reason is required for annual leave (this will appear in the memo to staff)." },
        { status: 400 },
      )
    }

    const startDt = new Date(adjusted_start_date)
    const endDt = new Date(adjusted_end_date)
    if (isNaN(startDt.getTime()) || isNaN(endDt.getTime()) || endDt < startDt) {
      return NextResponse.json({ error: "Adjusted date range is invalid." }, { status: 400 })
    }
    let publicHolidayDates: string[] = []
    if (requestIsAnnual) {
      const { data: holidayRows } = await admin.from("ghana_public_holidays").select("holiday_date")
      publicHolidayDates = (holidayRows || []).map((row: any) => String(row.holiday_date).slice(0, 10))
    }
    const publicHolidayDaysAdded = requestIsAnnual
      ? countPublicHolidayDaysInRange(adjusted_start_date, adjusted_end_date, publicHolidayDates)
      : 0
    if (requestIsAnnual && expectedAnnualGrant !== null) expectedAnnualGrant += publicHolidayDaysAdded
    const manualGrantOverride = memoDraftTableInput?.manual_granted_days_override === true
    const dateSpanDays = Math.floor((endDt.getTime() - startDt.getTime()) / (1000 * 60 * 60 * 24)) + 1
    const explicitAdjustedDays = adjusted_days ?? (manualGrantOverride ? memoDraftTableInput?.granted_days : undefined)
    const computedAdjustedDays = explicitAdjustedDays != null
      ? Number(explicitAdjustedDays)
      : requestIsAnnual
        ? Number(expectedAnnualGrant || 0)
        : dateSpanDays
    if (requestIsAnnual && !manualGrantOverride && computedAdjustedDays !== expectedAnnualGrant) {
      return NextResponse.json({ error: `Granted days must match the annual calculation (${expectedAnnualGrant}) unless the HR Office records a manual override.` }, { status: 400 })
    }
    if (manualGrantOverride && String(adjustment_reason || "").trim().length < 10) {
      return NextResponse.json({ error: "Manual granted-day overrides require an adjustment reason of at least 10 characters." }, { status: 400 })
    }

    if (computedAdjustedDays <= 0) {
      return NextResponse.json({ error: "Adjusted days must be greater than zero." }, { status: 400 })
    }

    if (memoDraftTableInput) {
      const tableEntitledLabel = String(memoDraftTableInput.entitled_label || "").trim()
      const tableStart = String(memoDraftTableInput.start_date || "").trim()
      const tableEnd = String(memoDraftTableInput.end_date || "").trim()
      const tableGrantedDays = Number(memoDraftTableInput.granted_days)
      const tableRemarks = String(memoDraftTableInput.remarks || "").trim()
      if (
        !tableEntitledLabel || tableEntitledLabel.length > 160 || tableRemarks.length > 1000
        || !isValidIsoDate(tableStart) || !isValidIsoDate(tableEnd) || tableEnd < tableStart
        || tableStart !== String(adjusted_start_date).slice(0, 10)
        || tableEnd !== String(adjusted_end_date).slice(0, 10)
        || !Number.isInteger(tableGrantedDays) || tableGrantedDays < 1 || tableGrantedDays > 365
        || tableGrantedDays !== computedAdjustedDays
      ) {
        return NextResponse.json({ error: "Memo table fields must match the valid adjusted dates and granted days." }, { status: 400 })
      }
    }

    const entitlementDays = Number((leaveRequest as any).entitlement_days || 0)
    const trimmedReason = String(adjustment_reason || "").trim()
    if (requestIsAnnual && computedAdjustedDays > Number(expectedAnnualGrant || entitlementDays) && trimmedReason.length < 10) {
      return NextResponse.json(
        {
          error: `Adjusted leave days (${computedAdjustedDays}) exceed the calculated annual grant (${expectedAnnualGrant}). Provide a clear reason (minimum 10 characters) for this extension.`,
          code: "HR_EXTENSION_REASON_REQUIRED",
          entitlement_days: expectedAnnualGrant,
          adjusted_days: computedAdjustedDays,
        },
        { status: 400 },
      )
    }

    const reviewerName = [
      String((profile as any).first_name || ""),
      String((profile as any).last_name || ""),
    ]
      .filter(Boolean)
      .join(" ")
      .trim() || "HR Leave Office"
    const { data: ccSettingsRow, error: ccSettingsError } = await admin
      .from("system_settings")
      .select("settings")
      .eq("id", 1)
      .maybeSingle()
    if (ccSettingsError) return NextResponse.json({ error: "Unable to load the permanent memo CC list." }, { status: 500 })
    const permanentCc = getPermanentLeaveMemoCc(ccSettingsRow?.settings)
    const ccSource = hasMemoDraftCc ? memo_draft_cc : (leaveRequest as any).memo_draft_cc
    const resolvedMemoCc = getAdditionalLeaveMemoCc(ccSource, permanentCc).join("\n")
    const memoThrough = memo_through == null ? null : validateMemoThrough(memo_through)
    if (memo_through != null && !memoThrough) {
      return NextResponse.json({ error: "Complete all THRO fields and keep each value within the allowed length." }, { status: 400 })
    }
    const currentBreakdown = (leaveRequest as any).adjustment_breakdown && typeof (leaveRequest as any).adjustment_breakdown === "object" && !Array.isArray((leaveRequest as any).adjustment_breakdown)
      ? (leaveRequest as any).adjustment_breakdown
      : {}
    const memoSavedAt = new Date().toISOString()
    const memoThroughRecord = memoThrough
      ? { ...memoThrough, updated_by: user.id, updated_role: role, updated_at: memoSavedAt }
      : currentBreakdown.memo_through || null
    const existingOfficeMemoTable = currentBreakdown.office_memo_table as Record<string, unknown> | undefined
    const existingOfficeMemoTableIsCurrent = Boolean(existingOfficeMemoTable)
      && String(existingOfficeMemoTable?.source_start_date || existingOfficeMemoTable?.start_date || "").slice(0, 10) === String(adjusted_start_date).slice(0, 10)
      && String(existingOfficeMemoTable?.source_end_date || existingOfficeMemoTable?.end_date || "").slice(0, 10) === String(adjusted_end_date).slice(0, 10)
      && Number(existingOfficeMemoTable?.source_granted_days ?? existingOfficeMemoTable?.granted_days) === computedAdjustedDays
      && Number((leaveRequest as any).holiday_days_deducted ?? currentBreakdown.public_holiday_days ?? 0) === persistedHolidayDays
      && Number((leaveRequest as any).prior_leave_days_deducted ?? currentBreakdown.prior_leave_days ?? 0) === Number(prior_leave_days_deducted || 0)
      && Number((leaveRequest as any).outstanding_leave_days_added ?? currentBreakdown.outstanding_days ?? 0) === Number(outstanding_leave_days_added || 0)
      && Number((leaveRequest as any).travelling_days_added ?? currentBreakdown.travelling_days ?? 0) === Number(travelling_days_added || 0)
    const clearSavedOfficeMemoTable = clearMemoDraftTable || Boolean(existingOfficeMemoTable && !existingOfficeMemoTableIsCurrent && !memoDraftTableInput)
    const officeMemoTable = memoDraftTableInput
      ? {
          entitled_label: String(memoDraftTableInput.entitled_label || "").trim(),
          granted_days: computedAdjustedDays,
          start_date: String(adjusted_start_date).slice(0, 10),
          end_date: String(adjusted_end_date).slice(0, 10),
          remarks: String(memoDraftTableInput.remarks || "").trim(),
          source_start_date: String(adjusted_start_date).slice(0, 10),
          source_end_date: String(adjusted_end_date).slice(0, 10),
          source_granted_days: computedAdjustedDays,
          manual_granted_days_override: memoDraftTableInput.manual_granted_days_override === true,
          updated_by: user.id,
          updated_role: role,
          updated_at: memoSavedAt,
        }
      : clearSavedOfficeMemoTable
        ? null
        : existingOfficeMemoTable || null
    const nextBreakdown: Record<string, unknown> = {
      ...currentBreakdown,
      public_holiday_days: persistedHolidayDays,
      public_holiday_days_added: publicHolidayDaysAdded,
      ...(officeMemoTable ? { office_memo_table: officeMemoTable } : {}),
      ...(memoThroughRecord ? { memo_through: memoThroughRecord } : {}),
    }
    if (clearSavedOfficeMemoTable) delete nextBreakdown.office_memo_table

    const { error: updateError } = await admin
      .from("leave_plan_requests")
      .update({
        status: "hr_office_forwarded",
        original_requested_days: (leaveRequest as any).requested_days,
        adjusted_days: computedAdjustedDays,
        outstanding_leave_days_added: requestIsAnnual ? Math.max(0, Number(outstanding_leave_days_added) || 0) : 0,
        adjusted_start_date,
        adjusted_end_date,
        adjustment_reason: trimmedReason,
        holiday_days_deducted: persistedHolidayDays,
        travelling_days_added: Number(travelling_days_added || 0),
        prior_leave_days_deducted: Number(prior_leave_days_deducted || 0),
        adjustment_breakdown: nextBreakdown,
        hr_office_reviewer_id: user.id,
        hr_office_reviewer_name: reviewerName,
        hr_office_reviewed_at: new Date().toISOString(),
        // The official memo reference is HR Records' job alone, entered only
        // after HR Executive approves — HR Leave Office never writes it.
        memo_draft_subject: resolvedMemoSubject,
        memo_draft_body: resolvedMemoBody,
        memo_subject: resolvedMemoSubject,
        memo_body: resolvedMemoBody,
        // Store additional recipients separately from the shared permanent CC configuration.
        memo_draft_cc: resolvedMemoCc,
        memo_office_subject: resolvedMemoSubject,
        memo_office_body: resolvedMemoBody,
        memo_office_cc: resolvedMemoCc,
        memo_draft_last_edited_by: user.id,
        memo_draft_last_edited_role: "hr_leave_office",
        memo_draft_last_edited_at: new Date().toISOString(),
        // Store the HR executive selected to receive this forwarded request
        hr_approver_id: resolvedHrApproverId,
        hr_approver_name: null,
        hr_approved_at: null,
        hr_approval_note: null,
        hr_signature_mode: null,
        hr_signature_text: null,
        hr_signature_image_url: null,
        hr_signature_data_url: null,
        hr_signature_hologram_code: null,
        memo_token: null,
        memo_generated_at: null,
        workflow_stage: "hr_executive_review",
        // Apply the adjusted dates as the effective dates for HR to finalize
        preferred_start_date: adjusted_start_date,
        preferred_end_date: adjusted_end_date,
        requested_days: computedAdjustedDays,
        updated_at: new Date().toISOString(),
      })
      .eq("id", leave_plan_request_id)

    if (updateError) {
      console.error("[hr-office] update error:", updateError)
      const errMsg = String(updateError.message || "")
      if (/memo_office_(subject|body|cc)/i.test(errMsg)) {
        const fallbackUpdate = {
          status: "hr_office_forwarded",
          original_requested_days: (leaveRequest as any).requested_days,
          adjusted_days: computedAdjustedDays,
          outstanding_leave_days_added: requestIsAnnual ? Math.max(0, Number(outstanding_leave_days_added) || 0) : 0,
          adjusted_start_date,
          adjusted_end_date,
          adjustment_reason: trimmedReason,
          holiday_days_deducted: persistedHolidayDays,
          travelling_days_added: Number(travelling_days_added || 0),
          prior_leave_days_deducted: Number(prior_leave_days_deducted || 0),
          adjustment_breakdown: nextBreakdown,
          hr_office_reviewer_id: user.id,
          hr_office_reviewer_name: reviewerName,
          hr_office_reviewed_at: new Date().toISOString(),
          memo_draft_subject: resolvedMemoSubject,
          memo_draft_body: resolvedMemoBody,
          memo_subject: resolvedMemoSubject,
          memo_body: resolvedMemoBody,
          memo_draft_cc: resolvedMemoCc,
          memo_draft_last_edited_by: user.id,
          memo_draft_last_edited_role: "hr_leave_office",
          memo_draft_last_edited_at: new Date().toISOString(),
          hr_approver_id: resolvedHrApproverId,
          hr_approver_name: null,
          hr_approved_at: null,
          hr_approval_note: null,
          hr_signature_mode: null,
          hr_signature_text: null,
          hr_signature_image_url: null,
          hr_signature_data_url: null,
          hr_signature_hologram_code: null,
          memo_token: null,
          memo_generated_at: null,
          workflow_stage: "hr_executive_review",
          preferred_start_date: adjusted_start_date,
          preferred_end_date: adjusted_end_date,
          requested_days: computedAdjustedDays,
          updated_at: new Date().toISOString(),
        }
        const { error: fallbackError } = await admin.from("leave_plan_requests").update(fallbackUpdate).eq("id", leave_plan_request_id)
        if (fallbackError) throw fallbackError
      } else if (errMsg.includes("memo_reference") && (errMsg.includes("schema cache") || errMsg.includes("Could not find"))) {
        try {
          const origin = request.headers.get("origin") || process.env.NEXT_PUBLIC_APP_URL || ""
          await fetch(`${origin}/api/migrate/memo-reference`, { method: "POST" })
        } catch (_) {
          // Migration is best-effort; the response below explains the missing column.
        }
        return NextResponse.json(
          {
            error:
              "A required database column (memo_reference) is missing. The system has triggered an automatic migration. " +
              "Please run this SQL in your Supabase SQL Editor, then retry: " +
              "ALTER TABLE public.leave_plan_requests ADD COLUMN IF NOT EXISTS memo_reference TEXT;",
            sql: "ALTER TABLE public.leave_plan_requests ADD COLUMN IF NOT EXISTS memo_reference TEXT;",
            retryable: true,
          },
          { status: 503 },
        )
      } else {
        throw updateError
      }
    }

    if (memoThrough) {
      const { error: memoThroughAuditError } = await admin.from("leave_workflow_audit_events").insert({
        request_id: leave_plan_request_id,
        actor_user_id: user.id,
        event_type: "hr_leave_office_saved_memo_through",
        from_status: currentStatus,
        to_status: "hr_office_forwarded",
        metadata: { memo_through: memoThroughRecord, leave_type_key: leaveTypeKey, saved_at: memoSavedAt },
      })
      if (memoThroughAuditError) console.error("[hr-office] THRO memo audit failed:", memoThroughAuditError.message)
    }

    // Persist the outstanding days selected by HR so memo generation can add them
    // to the base entitlement instead of recalculating them from the request size.
    if (requestIsAnnual && outstanding_leave_days_added != null) {
      const leaveYearPeriod = String((leaveRequest as any).leave_year_period || `${new Date().getFullYear()}/${new Date().getFullYear() + 1}`)
      const outstandingDays = Math.max(0, Number(outstanding_leave_days_added) || 0)
      const { data: existingBalance } = await admin
        .from("outstanding_leave_balances")
        .select("id")
        .eq("user_id", (leaveRequest as any).user_id)
        .eq("leave_year_period", leaveYearPeriod)
        .maybeSingle()

      const balancePayload = {
        user_id: (leaveRequest as any).user_id,
        leave_year_period: leaveYearPeriod,
        carryover_to_next_year: outstandingDays,
        updated_at: new Date().toISOString(),
      }
      if (existingBalance?.id) {
        await admin.from("outstanding_leave_balances").update(balancePayload).eq("id", existingBalance.id)
      } else {
        await admin.from("outstanding_leave_balances").insert({
          ...balancePayload,
          opening_balance: outstandingDays,
          entitlement_days: 0,
          used_this_period: 0,
          max_carryover_allowed: outstandingDays,
        })
      }
    }

    // In-app notification to staff
    const { error: notificationError } = await admin.from("staff_notifications").insert({
      recipient_id: (leaveRequest as any).user_id,
      type: "leave_plan_hr_office_review",
      title: "Leave Request Reviewed by HR Leave Office",
      message: `Your leave request has been reviewed by HR Leave Office. Adjusted days: ${computedAdjustedDays} (${adjusted_start_date} to ${adjusted_end_date}). Reason: ${trimmedReason}. Your request is now awaiting final HR approval.`,
      data: {
        leave_plan_request_id,
        adjusted_days: computedAdjustedDays,
        adjusted_start_date,
        adjusted_end_date,
        adjustment_reason: trimmedReason,
      },
    })
    if (notificationError) console.error("[hr-office] Notification insert failed:", notificationError.message)


    const { data: staffProfile } = await admin
      .from("user_profiles")
      .select("first_name, last_name, employee_id, staff_category, date_of_appointment, years_of_service, position")
      .eq("id", (leaveRequest as any).user_id)
      .maybeSingle()

    const staffName = [
      String((staffProfile as any)?.first_name || "").trim(),
      String((staffProfile as any)?.last_name || "").trim(),
    ].filter(Boolean).join(" ") || String((staffProfile as any)?.employee_id || "Staff")
    // Email HR Approvers that a request is ready for final approval
    notifyLeaveHrOfficeForwarded(admin, {
      leavePlanRequestId: leave_plan_request_id,
      staffName,
      leaveType: String((leaveRequest as any).leave_type_key || "annual"),
      adjustedStartDate: adjusted_start_date,
      adjustedEndDate: adjusted_end_date,
      adjustedDays: computedAdjustedDays,
      reviewerName,
    }).catch(() => {})

    return NextResponse.json({
      success: true,
      message: "Leave request reviewed and forwarded to HR Approvers.",
      adjusted_days: computedAdjustedDays,
    })
  } catch (error: any) {
    console.error("[hr-office] POST error:", error)
    // Handle Supabase errors (which have .message property) and regular errors
    const msg = error?.message || (error instanceof Error ? error.message : JSON.stringify(error))
    return NextResponse.json({ error: `Failed to process HR office review: ${msg}` }, { status: 500 })
  }
}
