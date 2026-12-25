import { NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isAnnualLeave } from "@/lib/hr-workflow"
import { calculateAnnualLeaveMemoBreakdown, calculateAnnualLeaveMemoDates, extractAlreadyEnjoyedDays } from "@/lib/annual-leave-calculator"
import { resolveEntitlementFromProfile } from "@/lib/annual-leave-entitlement"
import { validateMemoThrough } from "@/lib/leave-memo-through"
import {
  getSavedRegionalReference,
  isRegionalManagerApprovalFinalized,
  isRegionalManagerApprovalStageOpen,
} from "@/lib/regional-leave-queue"
import {
  isRegionalManagerScopeMatch,
  resolveOwnedLocationIdsForRegionalManager,
} from "@/lib/regional-manager-scope"

export const dynamic = "force-dynamic"

const REGIONAL_MANAGER_ROLES = new Set(["regional_manager", "regional_manager_officer"])
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function normalizeRole(value: unknown) {
  return String(value || "").toLowerCase().trim().replace(/[\s-]+/g, "_")
}

function isValidIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: "Authentication required." }, { status: 401 })

    const admin = await createAdminClient()
    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, assigned_location_id, region_id")
      .eq("id", user.id)
      .maybeSingle()
    if (profileError || !profile) return NextResponse.json({ error: "Profile not found." }, { status: 404 })

    const role = normalizeRole(profile.role)
    if (!REGIONAL_MANAGER_ROLES.has(role)) {
      return NextResponse.json({ error: "Only a Regional Manager can save this memo draft." }, { status: 403 })
    }

    const body = await request.json().catch(() => null)
    const requestId = String(body?.leave_plan_request_id || "").trim()
    const memoSubject = String(body?.memo_draft_subject || "").trim()
    const memoBody = String(body?.memo_draft_body || "").trim()
    const memoCc = String(body?.memo_draft_cc || "").trim()
    const memoTable = body?.memo_draft_table && typeof body.memo_draft_table === "object" ? body.memo_draft_table : null
    const rawMemoThrough = body?.memo_draft_through
    const memoThrough = rawMemoThrough == null ? null : validateMemoThrough(rawMemoThrough)
    if (rawMemoThrough != null && !memoThrough) {
      return NextResponse.json({ error: "Complete all THRO fields and keep each value within the allowed length." }, { status: 400 })
    }
    const memoTableEntitledDays = Number(memoTable?.entitled_days)
    const memoTableGrantedDays = Number(memoTable?.granted_days)
    const memoTableRemarks = String(memoTable?.remarks || "").trim()
    if (!REQUEST_ID_PATTERN.test(requestId)) {
      return NextResponse.json({ error: "A valid leave request id is required." }, { status: 400 })
    }
    if (!memoSubject || memoSubject.length > 200) {
      return NextResponse.json({ error: "Enter a memo subject of 1 to 200 characters." }, { status: 400 })
    }
    if (memoBody.length < 20 || memoBody.length > 20000) {
      return NextResponse.json({ error: "Memo content must be between 20 and 20,000 characters." }, { status: 400 })
    }
    if (/leave request received|workflow review|current stage\s*:/i.test(`${memoSubject}\n${memoBody}`)) {
      return NextResponse.json({ error: "Use annual leave memo content, not an interim workflow-status notice." }, { status: 400 })
    }
    if (memoCc.length > 4000) {
      return NextResponse.json({ error: "The memo CC list is too long." }, { status: 400 })
    }
    if (!memoTable || !Number.isInteger(memoTableEntitledDays) || memoTableEntitledDays < 0 || memoTableEntitledDays > 365) {
      return NextResponse.json({ error: "Entitled days must be a whole number from 0 to 365." }, { status: 400 })
    }
    if (!Number.isInteger(memoTableGrantedDays) || memoTableGrantedDays < 1 || memoTableGrantedDays > 365) {
      return NextResponse.json({ error: "Granted days must be a whole number from 1 to 365." }, { status: 400 })
    }
    if (memoTableRemarks.length > 1000) {
      return NextResponse.json({ error: "Table remarks cannot exceed 1,000 characters." }, { status: 400 })
    }

    const { data: leaveRequest, error: leaveError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, workflow_route, workflow_stage, leave_type_key, status, hod_decision, is_archived, memo_reference, regional_manager_approved_at, preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date, requested_days, adjusted_days, entitlement_days, outstanding_leave_days_added, holiday_days_deducted, prior_leave_days_deducted, travelling_days_added, adjustment_reason, memo_draft_body, adjustment_breakdown")
      .eq("id", requestId)
      .maybeSingle()
    if (leaveError) return NextResponse.json({ error: "Unable to load the leave request." }, { status: 500 })
    if (!leaveRequest || leaveRequest.is_archived) return NextResponse.json({ error: "Leave request not found." }, { status: 404 })

    if (String(leaveRequest.workflow_route || "").toLowerCase() !== "regional" || !isAnnualLeave(String(leaveRequest.leave_type_key || ""))) {
      return NextResponse.json({ error: "Memo drafts are available here for regional annual leave only." }, { status: 400 })
    }
    if (isRegionalManagerApprovalFinalized(leaveRequest) || !isRegionalManagerApprovalStageOpen(leaveRequest)) {
      return NextResponse.json({ error: "This request is no longer awaiting Regional Manager approval." }, { status: 409 })
    }
    if (!getSavedRegionalReference(leaveRequest)) {
      return NextResponse.json({ error: "The Regional HR reference must be saved before a manager memo draft can be edited." }, { status: 409 })
    }

    const sourceStartDate = String(leaveRequest.adjusted_start_date || leaveRequest.preferred_start_date || "")
    const sourceEndDate = String(leaveRequest.adjusted_end_date || leaveRequest.preferred_end_date || "")
    if (!isValidIsoDate(sourceStartDate) || !isValidIsoDate(sourceEndDate) || sourceEndDate < sourceStartDate) {
      return NextResponse.json({ error: "The saved leave period is invalid. Ask Regional HR to correct the dates before editing the memo." }, { status: 409 })
    }
    const { data: holidayRows } = await admin.from("ghana_public_holidays").select("holiday_date")
    const holidayDates = (holidayRows || []).map((row: any) => String(row.holiday_date).slice(0, 10))
    const memoTableEndDate = calculateAnnualLeaveMemoDates({
      startDate: sourceStartDate,
      entitlementDays: memoTableEntitledDays,
      grantedDays: memoTableGrantedDays,
      daysAlreadyEnjoyed: 0,
      travellingDays: 0,
      holidayDates,
      grantedDaysIncludesPublicHolidays: true,
    }).endDate.toISOString().slice(0, 10)
    const publicHolidayDaysAdded = countPublicHolidayDaysInRange(sourceStartDate, memoTableEndDate, holidayDates)
    const managerMemoTable = {
      entitled_days: memoTableEntitledDays,
      granted_days: memoTableGrantedDays,
      remarks: memoTableRemarks,
      start_date: sourceStartDate,
      end_date: memoTableEndDate,
      source_start_date: sourceStartDate,
      source_end_date: sourceEndDate,
      source_granted_days: memoTableGrantedDays,
      manual_granted_days_override: memoTable.manual_granted_days_override === true,
      saved_at: new Date().toISOString(),
    }

    const { data: staffProfile, error: staffProfileError } = await admin
      .from("user_profiles")
      .select("assigned_location_id, region_id, staff_category, date_of_appointment, hire_date, years_of_service, position, annual_leave_days")
      .eq("id", leaveRequest.user_id)
      .maybeSingle()
    if (staffProfileError || !staffProfile) return NextResponse.json({ error: "Staff location could not be verified." }, { status: 404 })

    const existingBreakdown = leaveRequest.adjustment_breakdown && typeof leaveRequest.adjustment_breakdown === "object" && !Array.isArray(leaveRequest.adjustment_breakdown)
      ? leaveRequest.adjustment_breakdown as Record<string, unknown>
      : {}
    const priorDays = Math.max(0, Number(leaveRequest.prior_leave_days_deducted ?? existingBreakdown.prior_leave_days ?? 0))
    const hasStoredPriorDays = leaveRequest.prior_leave_days_deducted != null || existingBreakdown.prior_leave_days != null
    const daysAlreadyEnjoyed = hasStoredPriorDays
      ? priorDays
      : Math.max(0, Number(extractAlreadyEnjoyedDays(leaveRequest.adjustment_reason || leaveRequest.memo_draft_body) || 0))
    const outstandingDays = Math.max(0, Number(leaveRequest.outstanding_leave_days_added ?? existingBreakdown.outstanding_days ?? 0))
    const travellingDays = Math.max(0, Number(leaveRequest.travelling_days_added ?? existingBreakdown.travelling_days ?? 2))
    const profileEntitlement = resolveEntitlementFromProfile(staffProfile).annualLeaveDays
    const baseEntitlement = Math.max(0, Number(profileEntitlement || leaveRequest.entitlement_days || leaveRequest.requested_days || 0))
    const expectedGrantedDays = calculateAnnualLeaveMemoBreakdown({
      baseEntitlementDays: baseEntitlement,
      daysAlreadyEnjoyed,
      outstandingDays,
      travellingDays,
    }).grantedDays + publicHolidayDaysAdded
    if (memoTable.manual_granted_days_override !== true && memoTableGrantedDays !== expectedGrantedDays) {
      return NextResponse.json({ error: `Granted days must match the annual calculation (${expectedGrantedDays}) unless the Regional Manager records a manual override.` }, { status: 400 })
    }
    if (memoTable.manual_granted_days_override === true && memoTableRemarks.length < 10) {
      return NextResponse.json({ error: "Manual granted-day overrides require explanatory remarks of at least 10 characters." }, { status: 400 })
    }

    const ownedLocationIds = await resolveOwnedLocationIdsForRegionalManager(
      admin,
      user.id,
      profile.assigned_location_id,
      profile.region_id,
    )
    const inManagerScope = isRegionalManagerScopeMatch(
      profile.region_id,
      ownedLocationIds,
      staffProfile.assigned_location_id,
      staffProfile.region_id,
    )
    let explicitlyLinked = false
    if (!inManagerScope) {
      const { data: linkage, error: linkageError } = await admin
        .from("loan_hod_linkages")
        .select("id")
        .eq("hod_user_id", user.id)
        .eq("staff_user_id", leaveRequest.user_id)
        .maybeSingle()
      if (linkageError) return NextResponse.json({ error: "Unable to verify the reviewer assignment." }, { status: 500 })
      explicitlyLinked = Boolean(linkage)
    }
    if (!inManagerScope && !explicitlyLinked) {
      return NextResponse.json({ error: "This request is outside your Regional Manager scope." }, { status: 403 })
    }

    const savedAt = new Date().toISOString()
    const currentBreakdown = leaveRequest.adjustment_breakdown && typeof leaveRequest.adjustment_breakdown === "object" && !Array.isArray(leaveRequest.adjustment_breakdown)
      ? leaveRequest.adjustment_breakdown
      : {}
    const memoThroughRecord = memoThrough
      ? { ...memoThrough, updated_by: user.id, updated_role: role, updated_at: savedAt }
      : currentBreakdown.memo_through || null
    const nextBreakdown = {
      ...currentBreakdown,
      public_holiday_days: 0,
      public_holiday_days_added: publicHolidayDaysAdded,
      regional_manager_memo_table: managerMemoTable,
      ...(memoThroughRecord ? { memo_through: memoThroughRecord } : {}),
    }
    let updateQuery: any = admin
      .from("leave_plan_requests")
      .update({
        adjustment_breakdown: nextBreakdown,
        holiday_days_deducted: 0,
        memo_draft_subject: memoSubject,
        memo_draft_body: memoBody,
        memo_draft_cc: memoCc || null,
        memo_draft_last_edited_by: user.id,
        memo_draft_last_edited_at: savedAt,
        memo_draft_last_edited_role: String(profile.role || "regional_manager"),
        updated_at: savedAt,
      })
      .eq("id", requestId)
      .eq("status", leaveRequest.status)
      .or("is_archived.is.null,is_archived.eq.false")
      .is("regional_manager_approved_at", null)

    updateQuery = leaveRequest.hod_decision == null
      ? updateQuery.is("hod_decision", null)
      : updateQuery.eq("hod_decision", leaveRequest.hod_decision)
    if (leaveRequest.workflow_stage) updateQuery = updateQuery.eq("workflow_stage", leaveRequest.workflow_stage)

    const { data: updated, error: updateError } = await updateQuery
      .select("id, memo_draft_subject, memo_draft_body, memo_draft_cc, memo_draft_last_edited_at, adjustment_breakdown")
      .maybeSingle()
    if (updateError) return NextResponse.json({ error: "Could not save the memo draft." }, { status: 500 })
    if (!updated) return NextResponse.json({ error: "The request changed while you were saving. Refresh and try again." }, { status: 409 })

    const { error: auditError } = await admin.from("leave_workflow_audit_events").insert({
      request_id: requestId,
      actor_user_id: user.id,
      event_type: "regional_manager_saved_annual_memo_draft",
      from_status: leaveRequest.status,
      to_status: leaveRequest.status,
      metadata: {
        memo_reference: leaveRequest.memo_reference,
        subject_changed: true,
        body_characters: memoBody.length,
        cc_characters: memoCc.length,
        memo_table: managerMemoTable,
        memo_through: memoThroughRecord,
        saved_at: savedAt,
      },
    })
    if (auditError) console.error("[regional-manager-memo-draft] Audit insert failed:", auditError.message)

    return NextResponse.json({
      success: true,
      savedAt: updated.memo_draft_last_edited_at || savedAt,
      memoTable: (updated.adjustment_breakdown as any)?.regional_manager_memo_table || managerMemoTable,
      memoThrough: (updated.adjustment_breakdown as any)?.memo_through || memoThroughRecord,
    })
  } catch (error) {
    console.error("[regional-manager-memo-draft] Save failed:", error)
    return NextResponse.json({ error: "Could not save the Regional Manager memo draft." }, { status: 500 })
  }
}
