import { NextRequest, NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { normalizeAppRole } from "@/lib/role-capabilities"
import { calculateAnnualLeaveMemoBreakdown, countPublicHolidayDaysInRange, extractAlreadyEnjoyedDays, getNextWorkingDay } from "@/lib/annual-leave-calculator"
import { resolveEntitlementFromProfile } from "@/lib/annual-leave-entitlement"
import { normalizeAnnualLeaveMemoContent, stripAnnualLeavePeriodSentence, syncAnnualLeaveMemoDates } from "@/lib/annual-leave-memo-content"
import { formatDateDDMMYYYY } from "@/lib/date-utils"
import { validateMemoThrough } from "@/lib/leave-memo-through"

const APPROVED_STATUSES = new Set(["approved", "hr_approved", "regional_manager_approved"])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function isAnnualLeave(value: unknown) {
  return ["annual", "annual_leave", "annual leave"].includes(String(value || "").toLowerCase().replace(/[\s-]+/g, "_"))
}

async function requireAdmin() {
  const sessionClient = await createClient()
  const { data: { user }, error: authError } = await sessionClient.auth.getUser()
  if (authError || !user) {
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }
  }

  const admin = await createAdminClient()
  const { data: profile, error: profileError } = await admin
    .from("user_profiles")
    .select("role, first_name, last_name")
    .eq("id", user.id)
    .maybeSingle()
  if (profileError) {
    console.error("[admin-leave-request] Admin profile lookup failed:", profileError)
    return { response: NextResponse.json({ error: "Unable to verify administrator access." }, { status: 500 }) }
  }
  if (!profile || normalizeAppRole(profile.role) !== "admin") {
    return { response: NextResponse.json({ error: "Forbidden — administrator access is required." }, { status: 403 }) }
  }

  return { user, admin, profile }
}

function normalizeRegionalTable(table: Record<string, unknown>) {
  const entitledDays = Number(table.entitled_days || 0)
  return {
    entitled_label: `${entitledDays} day${entitledDays === 1 ? "" : "s"}`,
    granted_days: Number(table.granted_days || 0),
    start_date: String(table.start_date || ""),
    end_date: String(table.end_date || ""),
    remarks: String(table.remarks || ""),
    source_start_date: String(table.source_start_date || table.start_date || ""),
    source_end_date: String(table.source_end_date || table.end_date || ""),
    source_granted_days: Number(table.source_granted_days ?? table.granted_days ?? 0),
    manual_granted_days_override: table.manual_granted_days_override === true,
  }
}

export async function GET(request: NextRequest) {
  try {
    const context = await requireAdmin()
    if ("response" in context) return context.response

    const requestId = String(request.nextUrl.searchParams.get("id") || "").trim()
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) {
      return NextResponse.json({ error: "A valid leave request ID is required." }, { status: 400 })
    }

    const { data: leaveRequest, error } = await context.admin
      .from("leave_plan_requests")
      .select(`
        id, user_id, leave_type_key, leave_year_period, status, workflow_route, workflow_stage,
        created_at, submitted_at, preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date,
        requested_days, adjusted_days, entitlement_days, outstanding_leave_days_added,
        holiday_days_deducted, prior_leave_days_deducted, travelling_days_added,
        reason, adjustment_reason, adjustment_breakdown, staff_category,
        memo_reference, memo_reference_locked, memo_token,
        memo_draft_subject, memo_draft_body, memo_draft_cc, memo_subject, memo_body,
        memo_generated, memo_generated_at, memo_draft_last_edited_role,
        hr_approved_at, hr_approver_id, hr_approver_name, hr_signature_data_url,
        hr_signature_text, hr_signature_mode, hr_office_reviewer_name,
        hr_office_reviewed_at, regional_manager_approved_at, regional_manager_name,
        updated_at, is_archived
      `)
      .eq("id", requestId)
      .maybeSingle()
    if (error) throw error
    if (!leaveRequest || leaveRequest.is_archived) {
      return NextResponse.json({ error: "Active leave request not found." }, { status: 404 })
    }
    if (!APPROVED_STATUSES.has(String(leaveRequest.status || "").toLowerCase())) {
      return NextResponse.json({ error: "Only approved leave memos can be edited here." }, { status: 409 })
    }

    const { data: staff, error: staffError } = await context.admin
      .from("user_profiles")
      .select("id, first_name, last_name, employee_id, email, position, staff_category, date_of_appointment, hire_date, years_of_service, department_id, departments(name, code)")
      .eq("id", leaveRequest.user_id)
      .maybeSingle()
    if (staffError) throw staffError
    const department = Array.isArray(staff?.departments) ? staff.departments[0] : staff?.departments
    const breakdown = isRecord(leaveRequest.adjustment_breakdown) ? leaveRequest.adjustment_breakdown : {}
    const officeTable = isRecord(breakdown.office_memo_table)
      ? breakdown.office_memo_table
      : isRecord(breakdown.regional_manager_memo_table)
        ? normalizeRegionalTable(breakdown.regional_manager_memo_table)
        : null

    return NextResponse.json({
      request: {
        ...leaveRequest,
        start_date: leaveRequest.adjusted_start_date || leaveRequest.preferred_start_date || "",
        end_date: leaveRequest.adjusted_end_date || leaveRequest.preferred_end_date || "",
        user: staff ? { ...staff, departments: department } : null,
        adjustment_breakdown: {
          ...breakdown,
          ...(officeTable ? { office_memo_table: officeTable } : {}),
        },
      },
    })
  } catch (error) {
    console.error("[admin-leave-request] Approved leave lookup failed:", error)
    return NextResponse.json({ error: "Unable to load the approved leave memo." }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const context = await requireAdmin()
    if ("response" in context) return context.response

    const body = await request.json().catch(() => null)
    if (!isRecord(body)) return NextResponse.json({ error: "A valid edit payload is required." }, { status: 400 })

    const requestId = String(body.id || "").trim()
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) {
      return NextResponse.json({ error: "A valid leave request ID is required." }, { status: 400 })
    }

    const { data: existing, error: fetchError } = await context.admin
      .from("leave_plan_requests")
      .select(`
        id, user_id, leave_type_key, leave_year_period, status, workflow_route, workflow_stage,
        is_archived, preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date,
        requested_days, original_requested_days, adjusted_days, entitlement_days, outstanding_leave_days_added,
        holiday_days_deducted, prior_leave_days_deducted, travelling_days_added,
        reason, adjustment_reason, adjustment_breakdown, memo_reference, memo_reference_locked,
        memo_draft_subject, memo_draft_body, memo_draft_cc, memo_subject, memo_body,
        memo_draft_last_edited_by, memo_draft_last_edited_role, memo_draft_last_edited_at, updated_at
      `)
      .eq("id", requestId)
      .maybeSingle()
    if (fetchError) throw fetchError
    if (!existing || existing.is_archived) return NextResponse.json({ error: "Active leave request not found." }, { status: 404 })

    const { data: staff, error: staffError } = await context.admin
      .from("user_profiles")
      .select("id, first_name, last_name, employee_id, email, position, staff_category, date_of_appointment, hire_date, years_of_service, department_id, departments(name, code)")
      .eq("id", existing.user_id)
      .maybeSingle()
    if (staffError || !staff) return NextResponse.json({ error: "Staff entitlement profile could not be loaded." }, { status: 404 })
    const department = Array.isArray(staff.departments) ? staff.departments[0] : staff.departments

    const status = String(existing.status || "").toLowerCase()
    const approved = APPROVED_STATUSES.has(status)
    const isAnnual = isAnnualLeave(existing.leave_type_key)
    const hasTable = Object.prototype.hasOwnProperty.call(body, "table") && body.table !== undefined
    const tableInput = isRecord(body.table) ? body.table : null
    if (hasTable && !tableInput) {
      return NextResponse.json({ error: "Memo table fields must be submitted as an object." }, { status: 400 })
    }
    const hasMemoSubject = Object.prototype.hasOwnProperty.call(body, "memoSubject")
    const hasMemoBody = Object.prototype.hasOwnProperty.call(body, "memoBody")
    const hasMemoContent = hasMemoSubject || hasMemoBody || hasTable
    if (hasMemoContent && !approved) {
      return NextResponse.json({ error: "Approved memo editing is only available after final approval." }, { status: 409 })
    }

    const hasThrough = Object.prototype.hasOwnProperty.call(body, "memoThrough") && body.memoThrough !== undefined
    const memoThroughInput = hasThrough ? validateMemoThrough(body.memoThrough) : null
    if (hasThrough && !memoThroughInput) {
      return NextResponse.json({ error: "Complete all THRO fields and keep each value within the allowed length." }, { status: 400 })
    }
    if (hasThrough && !approved) {
      return NextResponse.json({ error: "THRO can be corrected here only after final approval." }, { status: 409 })
    }

    const changeReason = String(body.changeReason || "").trim()
    if ((hasMemoContent || approved) && (changeReason.length < 5 || changeReason.length > 1000)) {
      return NextResponse.json({ error: "Enter a change reason between 5 and 1,000 characters." }, { status: 400 })
    }

    const startDate = String(tableInput?.start_date || body.startDate || existing.adjusted_start_date || existing.preferred_start_date || "").trim()
    const endDate = String(tableInput?.end_date || body.endDate || existing.adjusted_end_date || existing.preferred_end_date || "").trim()
    if (!isValidDate(startDate) || !isValidDate(endDate) || startDate > endDate) {
      return NextResponse.json({ error: "A valid start date and end date are required." }, { status: 400 })
    }
    let holidayDates: string[] = []
    if (isAnnual) {
      const { data: holidayRows } = await context.admin.from("ghana_public_holidays").select("holiday_date")
      holidayDates = (holidayRows || []).map((row: any) => String(row.holiday_date).slice(0, 10))
    }
    const publicHolidayDaysAdded = isAnnual ? countPublicHolidayDaysInRange(startDate, endDate, holidayDates) : 0

    const currentBreakdown = isRecord(existing.adjustment_breakdown) ? existing.adjustment_breakdown : {}
    const previousOfficeTable = isRecord(currentBreakdown.office_memo_table)
      ? currentBreakdown.office_memo_table
      : isRecord(currentBreakdown.regional_manager_memo_table)
        ? normalizeRegionalTable(currentBreakdown.regional_manager_memo_table)
        : null
    const oldAdjustedDays = Number(existing.adjusted_days ?? existing.requested_days ?? 0)
    const dateSpanDays = Math.floor((Date.parse(`${endDate}T00:00:00.000Z`) - Date.parse(`${startDate}T00:00:00.000Z`)) / 86400000) + 1
    const previousStart = String(existing.adjusted_start_date || existing.preferred_start_date || "")
    const previousEnd = String(existing.adjusted_end_date || existing.preferred_end_date || "")
    const datesChanged = startDate !== previousStart || endDate !== previousEnd
    const priorDays = Math.max(0, Number(existing.prior_leave_days_deducted ?? currentBreakdown.prior_leave_days ?? 0))
    const hasStoredPriorDays = existing.prior_leave_days_deducted != null || currentBreakdown.prior_leave_days != null
    const enjoyedDays = hasStoredPriorDays
      ? priorDays
      : Math.max(0, Number(extractAlreadyEnjoyedDays(existing.adjustment_reason || existing.memo_draft_body) || 0))
    const outstandingDays = Math.max(0, Number(existing.outstanding_leave_days_added ?? currentBreakdown.outstanding_days ?? 0))
    const travellingDays = Math.max(0, Number(existing.travelling_days_added ?? currentBreakdown.travelling_days ?? 2))
    const profileEntitlement = resolveEntitlementFromProfile(staff).annualLeaveDays
    const baseEntitlementDays = Math.max(0, Number(profileEntitlement || existing.entitlement_days || existing.requested_days || 0))
    const annualBreakdown = isAnnual
      ? calculateAnnualLeaveMemoBreakdown({
          baseEntitlementDays,
          daysAlreadyEnjoyed: enjoyedDays,
          outstandingDays,
          travellingDays,
        })
      : null
    const expectedAnnualGrant = annualBreakdown ? annualBreakdown.grantedDays + publicHolidayDaysAdded : 0
    const requestedGrantedDays = tableInput?.granted_days ?? body.grantedDays
    const preserveManualOverride = !tableInput && previousOfficeTable?.manual_granted_days_override === true
    const grantedDays = requestedGrantedDays !== undefined
      ? Number(requestedGrantedDays)
      : approved && isAnnual
        ? preserveManualOverride ? Number(previousOfficeTable?.granted_days) : expectedAnnualGrant
        : approved && !datesChanged
          ? oldAdjustedDays || dateSpanDays
          : dateSpanDays
    const manualGrantOverride = tableInput?.manual_granted_days_override === true
    if (isAnnual && approved && requestedGrantedDays !== undefined && !manualGrantOverride && grantedDays !== expectedAnnualGrant) {
      return NextResponse.json({ error: `Granted days must match the calculated annual entitlement (${expectedAnnualGrant}) unless the admin explicitly records a manual override.` }, { status: 400 })
    }
    if (manualGrantOverride && changeReason.length < 10) {
      return NextResponse.json({ error: "Manual granted-day overrides require a change reason of at least 10 characters." }, { status: 400 })
    }
    if (!Number.isInteger(grantedDays) || grantedDays < 1 || grantedDays > 365) {
      return NextResponse.json({ error: "Granted leave days must be a whole number from 1 to 365." }, { status: 400 })
    }
    if (tableInput) {
      const entitledLabel = String(tableInput.entitled_label || "").trim()
      const remarks = String(tableInput.remarks ?? "").trim()
      if (!isAnnual || !entitledLabel || entitledLabel.length > 160 || remarks.length > 1000) {
        return NextResponse.json({ error: "Annual memo table fields are invalid." }, { status: 400 })
      }
      if (!isValidDate(tableInput.start_date) || !isValidDate(tableInput.end_date) || tableInput.end_date < tableInput.start_date) {
        return NextResponse.json({ error: "Memo table dates must be valid and ordered." }, { status: 400 })
      }
    }

    let memoSubject = String(existing.memo_draft_subject || existing.memo_subject || "").trim()
    let memoBody = String(existing.memo_draft_body || existing.memo_body || "").trim()
    if (hasMemoContent) {
      memoSubject = hasMemoSubject ? String(body.memoSubject || "").trim() : memoSubject
      memoBody = hasMemoBody ? String(body.memoBody || "").trim() : memoBody
      if (!memoSubject || memoSubject.length > 200 || !memoBody || memoBody.length > 20000) {
        return NextResponse.json({ error: "Memo subject and body are required (max 200 and 20,000 characters)." }, { status: 400 })
      }
      if (isAnnual) {
        const year = startDate.slice(0, 4) || String(existing.leave_year_period || "").slice(0, 4) || String(new Date().getFullYear() + 1)
        const normalized = normalizeAnnualLeaveMemoContent(year, memoSubject, memoBody)
        memoSubject = normalized.subject
        memoBody = stripAnnualLeavePeriodSentence(normalized.body)
      }
    } else if (approved && isAnnual) {
      const savedSubject = String(existing.memo_draft_subject || existing.memo_subject || "").trim()
      const savedBody = String(existing.memo_draft_body || existing.memo_body || "").trim()
      if (savedSubject || savedBody) {
        const year = startDate.slice(0, 4) || String(existing.leave_year_period || "").slice(0, 4) || String(new Date().getFullYear() + 1)
        const normalized = normalizeAnnualLeaveMemoContent(year, savedSubject, savedBody)
        memoSubject = normalized.subject
        memoBody = stripAnnualLeavePeriodSentence(normalized.body)
      }
    }
    if (approved && memoBody) {
      memoBody = stripAnnualLeavePeriodSentence(syncAnnualLeaveMemoDates(memoBody, {
        leave_start_date: formatDateDDMMYYYY(startDate),
        leave_end_date: formatDateDDMMYYYY(endDate),
        return_to_work_date: formatDateDDMMYYYY(getNextWorkingDay(endDate, holidayDates).toISOString().slice(0, 10)),
        approved_days: grantedDays,
      }))
    }

    let officeMemoTable: Record<string, unknown> | null = null
    if (approved && isAnnual && annualBreakdown) {
      const calculatedEntitledLabel = [
        `${annualBreakdown.baseEntitlementDays + annualBreakdown.daysAlreadyEnjoyed} days`,
        outstandingDays > 0 ? `${outstandingDays} outstanding days` : "",
        travellingDays > 0 ? `${travellingDays} travelling days` : "",
        publicHolidayDaysAdded > 0 ? `${publicHolidayDaysAdded} public holiday days` : "",
      ].filter(Boolean).join(" plus ")
      const calculatedRemarks = [
        publicHolidayDaysAdded > 0 ? `${publicHolidayDaysAdded} public holiday day(s) added to the granted total` : "",
        priorDays > 0 ? `${priorDays} day(s) given/already enjoyed deducted` : "",
        travellingDays > 0 ? `${travellingDays} travelling day(s) added` : "",
        outstandingDays > 0 ? `${outstandingDays} outstanding day(s) added to entitlement` : "",
      ].filter(Boolean).join("; ") || "No day adjustment applied"
      officeMemoTable = {
        ...(preserveManualOverride && previousOfficeTable ? previousOfficeTable : {}),
        entitled_label: String(tableInput?.entitled_label || (preserveManualOverride ? previousOfficeTable?.entitled_label : calculatedEntitledLabel) || calculatedEntitledLabel).trim(),
        granted_days: grantedDays,
        start_date: startDate,
        end_date: endDate,
        remarks: String(tableInput?.remarks ?? (preserveManualOverride ? previousOfficeTable?.remarks : calculatedRemarks) ?? calculatedRemarks).trim(),
        source_start_date: startDate,
        source_end_date: endDate,
        source_granted_days: grantedDays,
        manual_granted_days_override: manualGrantOverride || preserveManualOverride,
        updated_by: context.user.id,
        updated_role: "admin",
        updated_at: new Date().toISOString(),
      }
    }

    const editedAt = new Date().toISOString()
    const nextBreakdown: Record<string, unknown> = { ...currentBreakdown }
    if (isAnnual) {
      nextBreakdown.public_holiday_days = 0
      nextBreakdown.public_holiday_days_added = publicHolidayDaysAdded
    }
    if (officeMemoTable) nextBreakdown.office_memo_table = officeMemoTable
    const previousMemoThrough = isRecord(currentBreakdown.memo_through) ? currentBreakdown.memo_through : null
    const throughChanged = Boolean(memoThroughInput) && (
      !previousMemoThrough
      || previousMemoThrough.title !== memoThroughInput!.title
      || previousMemoThrough.organization !== memoThroughInput!.organization
      || previousMemoThrough.office !== memoThroughInput!.office
    )
    if (memoThroughInput && throughChanged) {
      nextBreakdown.memo_through = {
        ...memoThroughInput,
        updated_at: editedAt,
        updated_by: context.user.id,
        updated_role: "admin",
      }
    }
    const updatePayload: Record<string, unknown> = {
      preferred_start_date: startDate,
      preferred_end_date: endDate,
      adjusted_start_date: startDate,
      adjusted_end_date: endDate,
      auto_calculated_end_date: endDate,
      adjusted_days: grantedDays,
      ...(isAnnual ? { holiday_days_deducted: 0 } : {}),
      ...(!approved ? { requested_days: dateSpanDays, original_requested_days: existing.original_requested_days ?? existing.requested_days ?? dateSpanDays } : {}),
      ...(officeMemoTable || throughChanged ? { adjustment_breakdown: nextBreakdown } : {}),
      ...(hasMemoContent || approved ? {
        memo_draft_subject: memoSubject || null,
        memo_draft_body: memoBody || null,
        memo_subject: memoSubject || null,
        memo_body: memoBody || null,
        memo_draft_last_edited_by: context.user.id,
        memo_draft_last_edited_role: "admin",
        memo_draft_last_edited_at: editedAt,
      } : {}),
      updated_at: editedAt,
    }

    let updateQuery = context.admin
      .from("leave_plan_requests")
      .update(updatePayload)
      .eq("id", requestId)
      .eq("status", existing.status)
    if (existing.updated_at) updateQuery = updateQuery.eq("updated_at", existing.updated_at)
    const { data: updated, error: updateError } = await updateQuery
      .select(`
        id, user_id, leave_type_key, leave_year_period, status, workflow_route, workflow_stage,
        preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date,
        requested_days, adjusted_days, entitlement_days, outstanding_leave_days_added,
        holiday_days_deducted, prior_leave_days_deducted, travelling_days_added,
        reason, adjustment_reason, adjustment_breakdown, staff_category,
        memo_reference, memo_reference_locked, memo_token,
        memo_draft_subject, memo_draft_body, memo_draft_cc, memo_subject, memo_body,
        memo_generated, memo_generated_at, memo_draft_last_edited_role,
        hr_approved_at, hr_approver_id, hr_approver_name, hr_signature_data_url,
        hr_signature_text, hr_signature_mode, hr_office_reviewer_name,
        hr_office_reviewed_at, regional_manager_approved_at, regional_manager_name, updated_at
      `)
      .maybeSingle()
    if (updateError) throw updateError
    if (!updated) return NextResponse.json({ error: "This leave request changed while you were editing. Reload it and try again." }, { status: 409 })

    let documentSyncWarning: string | null = null
    if (approved && previousEnd !== endDate) {
      try {
        const { error: directNotificationError } = await context.admin
          .from("leave_resumption_notifications")
          .update({ leave_end_date: endDate, updated_at: editedAt })
          .eq("leave_request_id", requestId)
        if (directNotificationError) throw directNotificationError
        if (previousEnd) {
          const { error: legacyNotificationError } = await context.admin
            .from("leave_resumption_notifications")
            .update({ leave_end_date: endDate, updated_at: editedAt })
            .eq("user_id", existing.user_id)
            .eq("leave_end_date", previousEnd)
          if (legacyNotificationError) throw legacyNotificationError
          const { error: resumptionMemoError } = await context.admin
            .from("leave_resumption_memos")
            .update({ leave_end_date: endDate, updated_at: editedAt })
            .eq("staff_user_id", existing.user_id)
            .eq("leave_end_date", previousEnd)
          if (resumptionMemoError) throw resumptionMemoError
        }
      } catch (syncError) {
        console.error("[admin-leave-request] Dependent resumption document sync failed:", syncError)
        documentSyncWarning = "The leave record was updated, but a linked resumption document could not be synchronized."
      }
    }

    const changedFields = Object.keys(updatePayload).filter((key) => key !== "updated_at")
    const { error: auditError } = await context.admin.from("audit_logs").insert({
      user_id: context.user.id,
      record_id: requestId,
      table_name: "leave_plan_requests",
      action: approved ? "ADMIN_EDIT_APPROVED_LEAVE_MEMO" : "ADMIN_EDIT_LEAVE_DATES",
      old_values: {
        preferred_start_date: existing.preferred_start_date,
        preferred_end_date: existing.preferred_end_date,
        adjusted_start_date: existing.adjusted_start_date,
        adjusted_end_date: existing.adjusted_end_date,
        requested_days: existing.requested_days,
        adjusted_days: existing.adjusted_days,
        memo_subject: existing.memo_draft_subject || existing.memo_subject,
        memo_body: existing.memo_draft_body || existing.memo_body,
        office_memo_table: currentBreakdown.office_memo_table || currentBreakdown.regional_manager_memo_table || null,
        memo_through: previousMemoThrough,
      },
      new_values: {
        preferred_start_date: startDate,
        preferred_end_date: endDate,
        adjusted_start_date: startDate,
        adjusted_end_date: endDate,
        requested_days: updatePayload.requested_days ?? existing.requested_days,
        adjusted_days: grantedDays,
        memo_subject: memoSubject,
        memo_body: memoBody,
        office_memo_table: officeMemoTable,
        memo_through: throughChanged ? nextBreakdown.memo_through : previousMemoThrough,
      },
      details: {
        reason: changeReason,
        changed_fields: changedFields,
        previous_status: status,
        approved_memo_amendment: approved,
      },
    })
    if (auditError) console.error("[admin-leave-request] Approved leave edit saved but audit logging failed:", auditError)

    return NextResponse.json({
      success: true,
      auditWarning: auditError ? "The memo was updated, but the audit record could not be written. Contact an administrator before issuing a signed copy." : null,
      documentSyncWarning,
      request: {
        ...updated,
        start_date: updated.adjusted_start_date || updated.preferred_start_date || "",
        end_date: updated.adjusted_end_date || updated.preferred_end_date || "",
        user: staff ? { ...staff, departments: department } : null,
      },
    })
  } catch (error) {
    console.error("[admin-leave-request] Approved leave update failed:", error)
    return NextResponse.json({ error: "Unable to update the approved leave memo." }, { status: 500 })
  }
}
