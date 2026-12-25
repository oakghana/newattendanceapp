import { NextRequest, NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { HR_OFFICE_PENDING_STATUSES } from "@/lib/leave-planning"
import { isNonRegionalHrLeaveOfficeRole } from "@/lib/annual-leave-date-edit"
import { canNonRegionalPipelineAct, canSelfLeavePipelineAct } from "@/lib/hr-workflow"
import { getAdditionalLeaveMemoCc, getPermanentLeaveMemoCc } from "@/lib/leave-memo-cc"
import { validateMemoThrough } from "@/lib/leave-memo-through"
import { resolveAnnualLeaveAdviceYear } from "@/lib/leave-planning"
import { normalizeAnnualLeaveMemoContent } from "@/lib/annual-leave-memo-content"
import { countPublicHolidayDaysInRange } from "@/lib/annual-leave-calculator"

function isIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function asNonNegativeInteger(value: unknown, fallback: number) {
  if (value === undefined || value === null || value === "") return fallback
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 && number <= 500 ? number : null
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, first_name, last_name")
      .eq("id", user.id)
      .maybeSingle()
    if (profileError || !profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 })

    const role = String(profile.role || "").toLowerCase().trim().replace(/[-\s]+/g, "_")
    if (role !== "admin" && !isNonRegionalHrLeaveOfficeRole(role)) {
      return NextResponse.json({ error: "Only HR Leave Office staff can save this memo draft." }, { status: 403 })
    }

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "A valid memo draft payload is required." }, { status: 400 })
    }
    const hasMemoTable = Object.prototype.hasOwnProperty.call(body, "memo_draft_table")
    const memoTableInput = body.memo_draft_table && typeof body.memo_draft_table === "object" && !Array.isArray(body.memo_draft_table)
      ? body.memo_draft_table as Record<string, unknown>
      : null
    const clearMemoTable = hasMemoTable && body.memo_draft_table === null
    if (hasMemoTable && !memoTableInput && !clearMemoTable) {
      return NextResponse.json({ error: "Memo table fields must be submitted as an object or null." }, { status: 400 })
    }
    const requestId = String(body.leave_plan_request_id || "").trim()
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) {
      return NextResponse.json({ error: "A valid leave request ID is required." }, { status: 400 })
    }

    const { data: leaveRequest, error: requestError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, status, workflow_route, workflow_stage, is_archived, updated_at, adjusted_start_date, adjusted_end_date, preferred_start_date, preferred_end_date, adjusted_days, requested_days, leave_type_key, adjustment_reason, outstanding_leave_days_added, holiday_days_deducted, travelling_days_added, prior_leave_days_deducted, adjustment_breakdown, memo_reference_locked, hr_approved_at, memo_draft_subject, memo_draft_body, memo_draft_cc, memo_subject, memo_body, leave_year_period")
      .eq("id", requestId)
      .maybeSingle()
    if (requestError || !leaveRequest) return NextResponse.json({ error: "Leave request not found." }, { status: 404 })

    const status = String(leaveRequest.status || "")
    if (leaveRequest.is_archived || !(HR_OFFICE_PENDING_STATUSES as string[]).includes(status)) {
      return NextResponse.json({ error: "This request is no longer awaiting HR Leave Office review." }, { status: 409 })
    }
    if (!canNonRegionalPipelineAct(leaveRequest.workflow_route) && !canSelfLeavePipelineAct(leaveRequest.workflow_route)) {
      return NextResponse.json({ error: "Regional leave requests must be edited by their assigned Regional HR Office." }, { status: 403 })
    }
    if (leaveRequest.memo_reference_locked || (leaveRequest.hr_approved_at && status !== "hr_rejected")) {
      return NextResponse.json({ error: "This memo has already moved beyond HR Leave Office draft review." }, { status: 409 })
    }

    const startDate = String(memoTableInput?.start_date || body.adjusted_start_date || leaveRequest.adjusted_start_date || leaveRequest.preferred_start_date || "").trim()
    const endDate = String(memoTableInput?.end_date || body.adjusted_end_date || leaveRequest.adjusted_end_date || leaveRequest.preferred_end_date || "").trim()
    if (!isIsoDate(startDate) || !isIsoDate(endDate) || endDate < startDate) {
      return NextResponse.json({ error: "Adjusted leave dates must be valid and the end date cannot precede the start date." }, { status: 400 })
    }
    const isAnnualMemo = ["annual", "annual_leave"].includes(String(leaveRequest.leave_type_key || "").toLowerCase())
    let holidayDates: string[] = []
    if (isAnnualMemo) {
      const { data: holidayRows } = await admin.from("ghana_public_holidays").select("holiday_date")
      holidayDates = (holidayRows || []).map((row: any) => String(row.holiday_date).slice(0, 10))
    }
    const publicHolidayDaysAdded = isAnnualMemo ? countPublicHolidayDaysInRange(startDate, endDate, holidayDates) : 0

    const tableEntitledLabel = String(memoTableInput?.entitled_label || "").trim()
    const tableRemarks = String(memoTableInput?.remarks || "").trim()
    if (memoTableInput && (!tableEntitledLabel || tableEntitledLabel.length > 160 || tableRemarks.length > 1000)) {
      return NextResponse.json({ error: "Memo table entitlement label and remarks must be within the allowed lengths." }, { status: 400 })
    }
    const adjustedDays = asNonNegativeInteger(memoTableInput?.granted_days ?? body.adjusted_days, Number(leaveRequest.adjusted_days ?? leaveRequest.requested_days ?? 0))
    const outstandingDays = asNonNegativeInteger(body.outstanding_leave_days_added, Number(leaveRequest.outstanding_leave_days_added || 0))
    const holidayDays = isAnnualMemo ? 0 : asNonNegativeInteger(body.holiday_days_deducted, Number(leaveRequest.holiday_days_deducted || 0))
    const travellingDays = asNonNegativeInteger(body.travelling_days_added, Number(leaveRequest.travelling_days_added || 0))
    const priorDays = asNonNegativeInteger(body.prior_leave_days_deducted, Number(leaveRequest.prior_leave_days_deducted || 0))
    if (
      [adjustedDays, outstandingDays, holidayDays, travellingDays, priorDays].some((value) => value === null)
      || adjustedDays === null
      || adjustedDays === 0
      || (memoTableInput && (adjustedDays > 365 || adjustedDays < 1))
    ) {
      return NextResponse.json({ error: "Memo day counts must be whole numbers within the supported range." }, { status: 400 })
    }

    const subject = Object.prototype.hasOwnProperty.call(body, "memo_draft_subject")
      ? String(body.memo_draft_subject || "").trim()
      : String(leaveRequest.memo_draft_subject || leaveRequest.memo_subject || "").trim()
    const memoBody = Object.prototype.hasOwnProperty.call(body, "memo_draft_body")
      ? String(body.memo_draft_body || "").trim()
      : String(leaveRequest.memo_draft_body || leaveRequest.memo_body || "").trim()
    if (!subject || subject.length > 200 || !memoBody || memoBody.length > 20000) {
      return NextResponse.json({ error: "Memo subject is required (max 200 characters) and memo content must be 1–20,000 characters." }, { status: 400 })
    }
    const annualMemo = isAnnualMemo
      ? normalizeAnnualLeaveMemoContent(resolveAnnualLeaveAdviceYear(startDate, leaveRequest.leave_year_period), subject, memoBody)
      : null
    const finalSubject = annualMemo?.subject || subject
    const finalMemoBody = annualMemo?.body || memoBody

    const { data: ccSettingsRow, error: ccSettingsError } = await admin
      .from("system_settings")
      .select("settings")
      .eq("id", 1)
      .maybeSingle()
    if (ccSettingsError) return NextResponse.json({ error: "Unable to load the permanent memo CC list." }, { status: 500 })
    const permanentCc = getPermanentLeaveMemoCc(ccSettingsRow?.settings)
    const ccSource = Object.prototype.hasOwnProperty.call(body, "memo_draft_cc")
      ? body.memo_draft_cc
      : leaveRequest.memo_draft_cc
    const additionalCc = getAdditionalLeaveMemoCc(ccSource, permanentCc).join("\n")
    if (additionalCc.length > 4000) return NextResponse.json({ error: "Additional CC list is too long." }, { status: 400 })

    const hasThrough = Object.prototype.hasOwnProperty.call(body, "memo_through")
    const memoThrough = hasThrough ? validateMemoThrough(body.memo_through) : null
    if (hasThrough && !memoThrough) {
      return NextResponse.json({ error: "Complete all THRO fields and keep each value within the allowed length." }, { status: 400 })
    }

    const currentBreakdown = leaveRequest.adjustment_breakdown && typeof leaveRequest.adjustment_breakdown === "object" && !Array.isArray(leaveRequest.adjustment_breakdown)
      ? leaveRequest.adjustment_breakdown as Record<string, unknown>
      : {}
    const existingOfficeMemoTable = currentBreakdown.office_memo_table as Record<string, unknown> | undefined
    const existingOfficeMemoTableIsCurrent = Boolean(existingOfficeMemoTable)
      && String(existingOfficeMemoTable?.source_start_date || existingOfficeMemoTable?.start_date || "").slice(0, 10) === startDate
      && String(existingOfficeMemoTable?.source_end_date || existingOfficeMemoTable?.end_date || "").slice(0, 10) === endDate
      && Number(existingOfficeMemoTable?.source_granted_days ?? existingOfficeMemoTable?.granted_days) === adjustedDays
      && Number(leaveRequest.holiday_days_deducted ?? currentBreakdown.public_holiday_days ?? 0) === holidayDays
      && Number(leaveRequest.prior_leave_days_deducted ?? currentBreakdown.prior_leave_days ?? 0) === priorDays
      && Number(leaveRequest.outstanding_leave_days_added ?? currentBreakdown.outstanding_days ?? 0) === outstandingDays
      && Number(leaveRequest.travelling_days_added ?? currentBreakdown.travelling_days ?? 0) === travellingDays
    const clearSavedOfficeMemoTable = clearMemoTable || Boolean(existingOfficeMemoTable && !existingOfficeMemoTableIsCurrent && !memoTableInput)
    const savedAt = new Date().toISOString()
    const officeMemoTable = memoTableInput
      ? {
          entitled_label: tableEntitledLabel,
          granted_days: adjustedDays,
          start_date: startDate,
          end_date: endDate,
          remarks: tableRemarks,
          source_start_date: startDate,
          source_end_date: endDate,
          source_granted_days: adjustedDays,
          manual_granted_days_override: memoTableInput.manual_granted_days_override === true,
          updated_by: user.id,
          updated_role: role,
          updated_at: savedAt,
        }
      : clearSavedOfficeMemoTable
        ? null
        : existingOfficeMemoTable || null
    const nextBreakdown: Record<string, unknown> = {
      ...currentBreakdown,
      outstanding_days: outstandingDays,
      public_holiday_days: holidayDays,
      public_holiday_days_added: publicHolidayDaysAdded,
      prior_leave_days: priorDays,
      travelling_days: travellingDays,
      ...(officeMemoTable ? { office_memo_table: officeMemoTable } : {}),
      ...(memoThrough ? { memo_through: { ...memoThrough, updated_by: user.id, updated_role: role, updated_at: savedAt } } : {}),
    }
    if (clearSavedOfficeMemoTable) delete nextBreakdown.office_memo_table
    const adjustmentReason = Object.prototype.hasOwnProperty.call(body, "adjustment_reason")
      ? String(body.adjustment_reason || "").trim().slice(0, 2000)
      : String(leaveRequest.adjustment_reason || "")

    const updatePayload = {
      adjusted_start_date: startDate,
      adjusted_end_date: endDate,
      adjusted_days: adjustedDays,
      adjustment_reason: adjustmentReason || null,
      outstanding_leave_days_added: outstandingDays,
      holiday_days_deducted: holidayDays,
      travelling_days_added: travellingDays,
      prior_leave_days_deducted: priorDays,
      adjustment_breakdown: nextBreakdown,
        memo_draft_subject: finalSubject,
        memo_draft_body: finalMemoBody,
        memo_draft_cc: additionalCc,
        memo_subject: finalSubject,
        memo_body: finalMemoBody,
        memo_office_subject: finalSubject,
        memo_office_body: finalMemoBody,
        memo_office_cc: additionalCc,
      memo_draft_last_edited_by: user.id,
      memo_draft_last_edited_role: role,
      memo_draft_last_edited_at: savedAt,
      updated_at: savedAt,
    }
    let updateQuery = admin
      .from("leave_plan_requests")
      .update(updatePayload)
      .eq("id", requestId)
      .eq("status", status)
      .eq("is_archived", false)
    if (leaveRequest.updated_at) updateQuery = updateQuery.eq("updated_at", leaveRequest.updated_at)
    let { data: updatedRequest, error: updateError } = await updateQuery
      .select("id, updated_at, memo_draft_subject, memo_draft_body, memo_draft_cc, adjustment_breakdown")
      .maybeSingle()

    if (updateError && /memo_office_(subject|body|cc)/i.test(String(updateError.message || ""))) {
      const {
        memo_office_subject: _memoOfficeSubject,
        memo_office_body: _memoOfficeBody,
        memo_office_cc: _memoOfficeCc,
        ...fallbackPayload
      } = updatePayload
      let fallbackQuery = admin
        .from("leave_plan_requests")
        .update(fallbackPayload)
        .eq("id", requestId)
        .eq("status", status)
        .eq("is_archived", false)
      if (leaveRequest.updated_at) fallbackQuery = fallbackQuery.eq("updated_at", leaveRequest.updated_at)
      const fallbackResult = await fallbackQuery
        .select("id, updated_at, memo_draft_subject, memo_draft_body, memo_draft_cc, adjustment_breakdown")
        .maybeSingle()
      updatedRequest = fallbackResult.data
      updateError = fallbackResult.error
    }

    if (updateError) throw updateError
    if (!updatedRequest) return NextResponse.json({ error: "This request changed while you were saving. Refresh and try again." }, { status: 409 })

    return NextResponse.json({
      success: true,
      savedAt,
      memoSubject: updatedRequest.memo_draft_subject,
      memoBody: updatedRequest.memo_draft_body,
      memoCc: updatedRequest.memo_draft_cc,
      memoThrough: (updatedRequest.adjustment_breakdown as any)?.memo_through || null,
      memoTable: (updatedRequest.adjustment_breakdown as any)?.office_memo_table || null,
    })
  } catch (error) {
    console.error("[hr-office-memo-draft] save error:", error)
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not save memo draft." }, { status: 500 })
  }
}
