import { NextRequest, NextResponse } from "next/server"
import { jsPDF } from "jspdf"
import autoTable from "jspdf-autotable"
import fs from "fs"
import path from "path"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isHrApproverRole, isHrLeaveOfficeRole, isManagerRole, isStaffRole, calculateWorkingDays, resolveAnnualLeaveAdviceYear } from "@/lib/leave-planning"
import { resolveEntitlementFromProfile } from "@/lib/annual-leave-entitlement"
import { isHrRecordsRole } from "@/lib/hr-workflow"
import { isHrExecutiveRole } from "@/lib/role-capabilities"
import { calculateAnnualLeaveMemoBreakdown, calculateAnnualLeaveMemoDates, countPublicHolidayDaysInRange, extractAlreadyEnjoyedDays, getNextWorkingDay } from "@/lib/annual-leave-calculator"
import { ensureMemoSecurity, type MemoType } from "@/lib/memo-security"
import { getLeaveMemoAccess } from "@/lib/leave-memo-access"
import { formatDateDDMMYYYY } from "@/lib/date-utils"
import { DEFAULT_MEMO_THROUGH, normalizeMemoThrough } from "@/lib/leave-memo-through"
import { isRegionalManagerMemoTableSourceCurrent } from "@/lib/regional-leave-queue"
import { resolveLeaveMemoApprovalDate } from "@/lib/leave-memo-approval-date"
import { resolveRegionalManagerSignature } from "@/lib/regional-manager-signature"
import { buildLeaveMemoCcList, getPermanentLeaveMemoCc } from "@/lib/leave-memo-cc"
import { isInterimLeaveMemoContent, normalizeAnnualLeaveMemoContent, syncAnnualLeaveMemoDates } from "@/lib/annual-leave-memo-content"

export const runtime = "nodejs"

function mapLeaveTypeToMemoType(leaveTypeKey: string): MemoType {
  const key = String(leaveTypeKey || "").toLowerCase()
  const known = new Set([
    "annual", "casual", "sick", "maternity", "paternity", "study", "compassionate", "part", "no_pay", "absence",
  ])
  if (known.has(key)) return `leave_${key}` as MemoType
  return "leave_generic"
}

function fmtName(profile?: any): string {
  const direct = String(profile?.full_name || profile?.display_name || "").trim()
  if (direct) return direct.toUpperCase()
  const first = String(profile?.first_name || "").trim()
  const middle = String(profile?.middle_name || profile?.other_name || "").trim()
  const last = String(profile?.last_name || profile?.surname || "").trim()
  return [first, middle, last].filter(Boolean).join(" ")
}

function fmtDate(value?: string | null): string {
  if (!value) return formatDateDDMMYYYY(new Date())
  const formatted = formatDateDDMMYYYY(value)
  return formatted === "Invalid Date" ? String(value) : formatted
}

function ordinalSuffix(n: number): string {
  const v = n % 100
  const s = ["th", "st", "nd", "rd"]
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}

const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"]
const DAY_NAMES   = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"]

function fmtFormalDate(value?: string | null): string {
  if (!value) return ""
  return fmtDate(value)
}

function fmtFormalDateWithWeekday(value?: string | null): string {
  if (!value) return ""
  return fmtDate(value)
}

function normalizeRole(r: string | null | undefined): string {
  return String(r || "")
    .toLowerCase()
    .trim()
    .replace(/[-\s]+/g, "_")
}

function isValidIsoDate(value: unknown): value is string {
  const normalized = String(value || "")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return false
  const date = new Date(`${normalized}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === normalized
}



function leaveTypeLabel(key: string): string {
  const map: Record<string, string> = {
    annual: "Annual Leave",
    sick: "Sick Leave",
    maternity: "Maternity Leave",
    paternity: "Paternity Leave",
    study: "Study Leave",
    compassionate: "Compassionate Leave",
    part_leave: "Part Leave",
    no_pay: "Leave Without Pay",
    casual: "Casual Leave",
    leave_of_absence: "Leave of Absence",
  }
  return map[key] || String(key).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
}

function renderMemoTemplate(template: string, data: Record<string, any>) {
  const rendered = String(template || "")
    .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => {
      const value = data[key]
      return value === null || value === undefined ? "" : String(value)
    })
    .replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, "")
  return rendered.replace(/[ \t]+\n/g, "\n").trim()
}


function leaveReferenceCode(leaveTypeKey: string) {
  const map: Record<string, string> = {
    annual: "AL",
    sick: "SL",
    maternity: "MAT",
    paternity: "PAT",
    study: "STL",
    compassionate: "CL",
    part_leave: "PL",
    no_pay: "LWP",
    casual: "CSL",
    leave_of_absence: "LOA",
  }
  return map[String(leaveTypeKey || "").toLowerCase()] || "LV"
}

const MEMO_WATERMARK_TEXT = "QCC-LOANLEAVE-APP"

function applySignatureSideWatermark(doc: jsPDF, sigY: number, marginLeft: number) {
  if (sigY <= 0) return
  const targetPage = doc.getNumberOfPages()
  doc.setPage(targetPage)
  doc.setTextColor(200, 200, 200)
  doc.setFont("helvetica", "bold")
  doc.setFontSize(12)
  doc.text(MEMO_WATERMARK_TEXT, marginLeft + 2, sigY + 8, { angle: -15 })
}

function pickBestSignature(rows: any[]): any | null {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const active = rows.filter((row) => row?.is_active === true)
  if (active.length === 0) return null

  const score = (row: any) => {
    const mode = String(row?.signature_mode || "").toLowerCase()
    const hasImage = (mode === "" || mode === "draw" || mode === "upload") && String(row?.signature_data_url || "").trim().length > 0
    const hasTyped = (mode === "" || mode === "typed") && String(row?.signature_text || "").trim().length > 0
    const stage = String(row?.approval_stage || "").toLowerCase()
    const stageBoost = stage === "regional_manager" ? 60 : stage === "hr_approver" ? 50 : stage === "director_hr" ? 40 : stage === "manager_hr" ? 30 : 0
    return (hasImage ? 100 : hasTyped ? 10 : 0) + stageBoost
  }

  return [...active]
    .filter((row) => score(row) > 0)
    .sort((a, b) => score(b) - score(a))[0] || null
}

/** Returns the saved final subject when present, replacing legacy annual template copy with the official advice heading. */
function getMemoSubject(leaveTypeKey: string, leavePeriod: string, draftSubject?: string | null, allowManagerDraft = false): string {
  const normalizedLeaveType = String(leaveTypeKey || "annual").toLowerCase().replace(/[\s-]+/g, "_")
  const isAnnual = normalizedLeaveType === "annual" || normalizedLeaveType === "annual_leave"
  const yearPart = isAnnual
    ? resolveAnnualLeaveAdviceYear(leavePeriod)
    : String(leavePeriod || new Date().getFullYear())
  const savedSubject = String(draftSubject || "").trim()
  if (isAnnual && savedSubject) return normalizeAnnualLeaveMemoContent(yearPart, savedSubject, "").subject
  if (savedSubject && (allowManagerDraft || !isAnnual)) return savedSubject
  const map: Record<string, string> = {
    annual:           `ANNUAL LEAVE ADVICE FOR ${yearPart}`,
    annual_leave:     `ANNUAL LEAVE ADVICE FOR ${yearPart}`,
    casual:           "RE: CASUAL LEAVE",
    sick:             "RE: SICK LEAVE",
    maternity:        "RE: MATERNITY LEAVE",
    paternity:        "RE: PATERNITY LEAVE",
    study:            "RE: STUDY LEAVE",
    compassionate:    "RE: COMPASSIONATE LEAVE",
    part_leave:       "RE: PART LEAVE",
    no_pay:           "RE: LEAVE WITHOUT PAY",
    leave_of_absence: "RE: LEAVE OF ABSENCE",
  }
  return map[normalizedLeaveType] || `${leaveTypeLabel(leaveTypeKey).toUpperCase()} ADVICE FOR ${yearPart}`
}

/**
 * Builds the body paragraphs for each leave type when no memo_draft_body exists.
 * Returns { paragraphs: string[], closing: string, useTable: boolean } where
 * useTable=true means annual leave table format should be rendered by the PDF layer.
 */
function buildBuiltinBody(lr: any, effectiveStart: string, effectiveEnd: string, effectiveDays: number, returnDateIso: string, holidays: string[] = [], annualMemoYear?: string): {
  paragraphs: string[]
  closing: string
  useTable: boolean
  tableEntitlement?: number
  tableTravellingDays?: number
} {
  const leaveType = String(lr.leave_type_key || "annual").toLowerCase()
  const submittedFormal = fmtFormalDate(lr.submitted_at || lr.created_at)
  const startFormal = fmtFormalDate(effectiveStart)
  const endFormal = fmtFormalDate(effectiveEnd)
  const returnFormal = fmtFormalDateWithWeekday(returnDateIso)
  const currentYear = new Date().getFullYear()
  const yearPart = leaveType === "annual" || leaveType === "annual_leave"
    ? annualMemoYear || resolveAnnualLeaveAdviceYear(effectiveStart, lr.leave_year_period)
    : String(lr.leave_year_period || `${currentYear}/${currentYear + 1}`)
  const calYear = yearPart.split("/")[0]
  const travellingDays = Number(lr.travelling_days_added || 0)
  
  // Use HR executor's final dates/days if set (they may have modified before signing);
  // otherwise fall back to HR office adjusted dates, then original requested dates.
  // CRITICAL: entitlement_days is NEVER used for memo generation — only for HR office reference during calculations.
  const finalStartDate = lr.hr_approved_start_date || lr.adjusted_start_date || lr.preferred_start_date
  const finalEndDate = lr.hr_approved_end_date || lr.adjusted_end_date || lr.preferred_end_date
  const baseLeaveDays = lr.hr_approved_days !== null && lr.hr_approved_days !== undefined
    ? Number(lr.hr_approved_days)
    : (Number(lr.adjusted_days) || Number(lr.requested_days) || 0)

  // Note: effectiveStart, effectiveEnd, effectiveDays are parameters passed to buildBuiltinBody()
  // They're already set by the caller with finalStartDate, finalEndDate, and baseLeaveDays

  const adjustmentParagraph = lr.adjustment_reason
    ? `Adjustment Details: ${String(lr.adjustment_reason).trim()}`
    : ""

  switch (leaveType) {
    case "annual":
    case "annual_leave": {
      const yearRange = `January to December ${calYear}`
      // Compute actual working days between the granted leave dates (excl. weekends & public holidays)
      // This is the authoritative figure — never use the stored entitlement_days lookup value.
      const computedWorkingDays = calculateWorkingDays(effectiveStart, effectiveEnd, holidays).workingDays
      // Use the stored adjusted_days if it was explicitly set by HR office (may include travel adjustments),
      // otherwise fall back to the computed working-days figure so the table never shows a stale entitlement.
  const actualBaseDays = baseLeaveDays > 0 ? baseLeaveDays : computedWorkingDays
      const baseEntitlement = Number(lr.entitlement_days || lr.leave_entitlement_days || actualBaseDays)
      const outstandingDays = Math.max(0, Number(
        lr.outstanding_leave_days_added
          ?? lr.outstanding_leave_days
          ?? (lr.adjustment_breakdown as any)?.outstanding_days
          ?? 0,
      ))
  const entitlementForDisplay = baseEntitlement + outstandingDays
      return {
        useTable: true,
        paragraphs: [
          `In accordance with COCOBOD's vacation leave policy, we wish to inform you that approval has been granted for you to proceed on your annual leave in respect of the year ${yearRange}.`,
          "Your leave details are shown below.",
        ],
        closing: "We wish you a pleasant and relaxing vacation.",
        tableEntitlement: entitlementForDisplay,
        tableTravellingDays: travellingDays,
      }
    }

    case "casual":
      return {
        useTable: false,  // NEVER use table for casual leave
        paragraphs: [
          `We acknowledge receipt of your letter dated ${submittedFormal} in relation to the above-mentioned subject and wish to inform you that Management has given approval for you to proceed on ${effectiveDays} working day(s) casual leave with effect from ${startFormal} to ${endFormal}.`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }

    case "part_leave":
      return {
        useTable: false,  // NEVER use table for part leave
        paragraphs: [
          `We acknowledge receipt of your letter dated ${submittedFormal} in connection with the above-mentioned subject and wish to inform you that approval has been given for you to proceed on ${effectiveDays} working day(s) part leave with effect from ${startFormal} to ${endFormal}.`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }

    case "leave_of_absence": {
      const months = Math.max(1, Math.round(effectiveDays / 22))
      return {
        useTable: false,
        paragraphs: [
          `We refer to your application dated ${submittedFormal} in relation to the above-mentioned subject and wish to inform you that Management has approved your application for leave of absence for a period of ${months} (${months}) month${months === 1 ? "" : "s"} with effect from ${startFormal} to ${endFormal}.`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }
    }

    case "maternity":
      return {
        useTable: false,
        paragraphs: [
          `We refer to your application dated ${submittedFormal} in relation to the above-mentioned subject and wish to inform you that Management has approved your maternity leave with effect from ${startFormal} to ${endFormal} (${effectiveDays} calendar days).`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }

    case "paternity":
      return {
        useTable: false,
        paragraphs: [
          `We refer to your application dated ${submittedFormal} in relation to the above-mentioned subject and wish to inform you that Management has approved your paternity leave with effect from ${startFormal} to ${endFormal} (${effectiveDays} calendar days).`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }

    case "sick":
      return {
        useTable: false,
        paragraphs: [
          `We refer to your application dated ${submittedFormal} in relation to the above-mentioned subject and wish to inform you that Management has approved your sick leave with effect from ${startFormal} to ${endFormal} (${effectiveDays} day(s)).`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }

    case "study":
      return {
        useTable: false,
        paragraphs: [
          `We refer to your application dated ${submittedFormal} in relation to the above-mentioned subject and wish to inform you that Management has approved your study leave with effect from ${startFormal} to ${endFormal} (${effectiveDays} day(s)).`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }

    case "compassionate":
      return {
        useTable: false,
        paragraphs: [
          `We refer to your application dated ${submittedFormal} in relation to the above-mentioned subject and wish to inform you that Management has approved your compassionate leave with effect from ${startFormal} to ${endFormal} (${effectiveDays} day(s)).`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }

    case "no_pay":
      return {
        useTable: false,
        paragraphs: [
          `We refer to your application dated ${submittedFormal} in relation to the above-mentioned subject and wish to inform you that Management has approved your leave without pay with effect from ${startFormal} to ${endFormal} (${effectiveDays} day(s)).`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }

    default:
      return {
        useTable: false,
        paragraphs: [
          `We refer to your application dated ${submittedFormal} on the above subject and wish to inform you that Management has approved your ${leaveTypeLabel(leaveType).toLowerCase()} with effect from ${startFormal} to ${endFormal} (${effectiveDays} day(s)).`,
          `You are expected to resume duty on ${returnFormal}.`,
          ...(adjustmentParagraph ? [adjustmentParagraph] : []),
        ],
        closing: "You can count on our co-operation.",
      }
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const params = await context.params
    const leaveId = params.id

    // Token-based verification (memo_token stored on the request)
    const token = request.nextUrl.searchParams.get("token") || ""

    // Determine the current user. When a valid memo token is provided we allow
    // access without an active browser session (supports new-tab downloads).
    let user: any = null
    const {
      data: { user: sessionUser },
      error: authError,
    } = await supabase.auth.getUser()
    const hasAuthenticatedSession = Boolean(!authError && sessionUser)

    if (hasAuthenticatedSession && sessionUser) {
      user = sessionUser
    }

    // If no session but a token was supplied, validate the token against the
    // leave request before proceeding so we can serve the PDF unauthenticated.
    if (!user && token) {
      const { data: tokenCheck } = await admin
        .from("leave_plan_requests")
        .select("user_id, memo_token, status")
        .eq("id", leaveId)
        .single()

      if (!tokenCheck) {
        return NextResponse.json({ error: "Leave request not found" }, { status: 404 })
      }
      const storedToken = String((tokenCheck as any).memo_token || "")
      if (!storedToken || token !== storedToken) {
        return NextResponse.json({ error: "Invalid or expired memo token." }, { status: 401 })
      }
      // Use a synthetic user object that identifies the applicant
      user = { id: (tokenCheck as any).user_id }
    }

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const [{ data: currentProfile }, { data: leaveRequest, error: leaveError }] = await Promise.all([
      admin
        .from("user_profiles")
        .select("id, role, department_id, departments(name, code), first_name, last_name, position")
        .eq("id", user.id)
        .single(),
      admin
        .from("leave_plan_requests")
        .select("*")
        .eq("id", leaveId)
        .single(),
    ])

    if (!currentProfile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 })
    }
    if (leaveError || !leaveRequest) {
      return NextResponse.json({ error: "Leave request not found" }, { status: 404 })
    }

  const leaveWorkflowRoute = String((leaveRequest as any).workflow_route || "").toLowerCase()
  const isRegionalLeave = leaveWorkflowRoute === "regional" || leaveWorkflowRoute === "regional_hr"

  // Load the latest carryover balance because older requests may not have the
    // HR-entered outstanding days copied onto leave_plan_requests yet.
    const { data: outstandingBalance } = await admin
      .from("outstanding_leave_balances")
      .select("carryover_to_next_year, leave_year_period, created_at")
      .eq("user_id", (leaveRequest as any).user_id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
  if (outstandingBalance && Number((leaveRequest as any).outstanding_leave_days_added || (leaveRequest as any).outstanding_leave_days || 0) <= 0) {
  ;(leaveRequest as any).outstanding_leave_days_added = Number(outstandingBalance.carryover_to_next_year || 0)
  }

    // CRITICAL: Also fetch the related leave_payment_memo to get the SELECTED SIGNER data
    // The selectedSigner is stored in leave_payment_memos.memo_body, NOT leave_plan_requests
    const { data: paymentMemo } = await admin
      .from("leave_payment_memos")
      .select("id, memo_body, status")
      .eq("leave_plan_request_id", leaveId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle()

    const role = normalizeRole((currentProfile as any).role)
    const deptName = (currentProfile as any)?.departments?.name || null
    const deptCode = (currentProfile as any)?.departments?.code || null

    // Try to parse memo_body from PAYMENT MEMO to get preferred approver data (selectedSigner)
    // This is where the selected HR Executive signer info is stored
    let memoBodyApprover: any = null
    let selectedSignerFromMemo: any = null
    try {
      if (paymentMemo?.memo_body) {
        const memoBodies = typeof paymentMemo.memo_body === 'string' 
          ? JSON.parse(paymentMemo.memo_body)
          : paymentMemo.memo_body
        
        // Check for selectedSigner first (from submit-memo)
        if (memoBodies?.selectedSigner) {
          selectedSignerFromMemo = memoBodies.selectedSigner
          console.log("[v0] Found selectedSigner from payment memo:", selectedSignerFromMemo)
        }
        
        // Check for approver (added during approve-secure)
        if (memoBodies?.approver) {
          memoBodyApprover = memoBodies.approver
          console.log("[v0] Found approver from payment memo:", memoBodyApprover)
        }
        
        // Check if it's an array
        if (Array.isArray(memoBodies)) {
          const lastMemo = memoBodies[memoBodies.length - 1]
          if (lastMemo?.selectedSigner) selectedSignerFromMemo = lastMemo.selectedSigner
          if (lastMemo?.approver) memoBodyApprover = lastMemo.approver
        }
      }
    } catch (parseErr) {
      console.warn("[v0] Failed to parse payment memo_body:", parseErr)
    }

    // Access control: applicant, HR approver, HR leave office, HOD, admin, loan_office, secretary
    const isApplicant = (leaveRequest as any).user_id === user.id
    const isRegionalHr = ["regional_hr", "regional_hr_officer", "regional_hr_office", "regional_hr_leave_office", "regional_leave_office"].includes(role)
    const isHrRecords = isHrRecordsRole(role)
    const isHrExecutiveReader = isHrExecutiveRole(role)
    const canAccess =
      isApplicant ||
      isHrExecutiveReader ||
      role === "admin" ||
      role === "administrator" ||
      role === "secretary" ||
      role === "loan_office" || (role === "hr_loan_office" || role === "leave_loan_officer") || role === "accounts_loan_office" ||
      role === "hr_executive" ||
      role === "accounts_executive" ||
      role === "managing_director" ||
      isHrApproverRole(role, deptName, deptCode) ||
      isHrLeaveOfficeRole(role) ||
      isRegionalHr ||
      isHrRecords ||
      isManagerRole(role) ||
      (leaveRequest as any).hod_reviewer_id === user.id ||
      (leaveRequest as any).hr_office_reviewer_id === user.id ||
      (leaveRequest as any).hr_approver_id === user.id

    if (!canAccess) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    // Anonymous downloads require a valid memo token. Authenticated authorized roles
    // use their server-verified role access, so an old optional token cannot block them.
    if (token && !hasAuthenticatedSession) {
      const storedToken = String((leaveRequest as any).memo_token || "")
      if (!storedToken || token !== storedToken) {
        return NextResponse.json({ error: "Invalid or expired memo token." }, { status: 401 })
      }
    } else if (!isHrExecutiveReader && !isHrApproverRole(role, deptName, deptCode) && !isHrLeaveOfficeRole(role) && !isRegionalHr && !isHrRecords && role !== "admin" && role !== "administrator" && role !== "hr_executive" && role !== "accounts_executive" && role !== "managing_director" && role !== "secretary") {
      // No token provided — allow the applicant or loan_office to download their own memo, or HOD/manager.
      if (!isApplicant && role !== "loan_office" && (role !== "hr_loan_office" && role !== "leave_loan_officer") && role !== "accounts_loan_office" && !isManagerRole(role)) {
        return NextResponse.json({ error: "A valid memo token is required." }, { status: 401 })
      }
    }

    const finalizedMemoStatuses = new Set(["approved", "hr_approved", "regional_manager_approved"])
    const isFinalApproval = finalizedMemoStatuses.has(String((leaveRequest as any).status || "").toLowerCase())

    if (!isFinalApproval) {
      return NextResponse.json(
        { error: "Leave memo is only available after final approval." },
        { status: 400 },
      )
    }

    // Resolve applicant profile
    const { data: applicantProfile } = await admin
      .from("user_profiles")
      .select("*, departments(name, code)")
      .eq("id", (leaveRequest as any).user_id)
      .single()

    const memoAccess = getLeaveMemoAccess({
      status: String((leaveRequest as any).status || ""),
      workflowStage: String((leaveRequest as any).workflow_stage || ""),
      workflowRoute: leaveWorkflowRoute,
      leaveType: String((leaveRequest as any).leave_type_key || ""),
      leaveStartDate: String((leaveRequest as any).hr_approved_start_date || (leaveRequest as any).adjusted_start_date || (leaveRequest as any).preferred_start_date || ""),
      staffCategory: String((leaveRequest as any).staff_category || (applicantProfile as any)?.staff_category || ""),
      staffPosition: String((applicantProfile as any)?.position || ""),
  memoReference: String((leaveRequest as any).memo_reference || ""),
  referenceNumber: String((leaveRequest as any).reference_number || ""),
  memoReferenceLocked: Boolean((leaveRequest as any).memo_reference_locked),
    })
    if (!memoAccess.canDownload) {
      return NextResponse.json({ error: memoAccess.reason || "This leave memo is not available yet." }, { status: 423, headers: { "Cache-Control": "no-store" } })
    }

    // Annual entitlement is based on the applicant profile; travel days stay separate.
  if (leaveRequest && String((leaveRequest as any).leave_type_key || "annual").toLowerCase() === "annual" && applicantProfile) {
  const annualEntitlement = resolveEntitlementFromProfile(applicantProfile as any)
  const savedEntitlement = Number((leaveRequest as any).entitlement_days || 0)
  const outstandingDays = Number((leaveRequest as any).outstanding_leave_days_added ?? (leaveRequest as any).outstanding_leave_days ?? 0)
  const baseEntitlement = outstandingDays > 0 && savedEntitlement > 0
    ? Math.max(0, savedEntitlement - outstandingDays)
    : Math.max(annualEntitlement.annualLeaveDays, savedEntitlement)
  ;(leaveRequest as any).entitlement_days = baseEntitlement + Math.max(0, outstandingDays)
  }

    // Resolve HOD profile (THRO)
    let hodProfile: any = null
    const hodId = String((leaveRequest as any).hod_reviewer_id || "")
    if (hodId) {
      const { data } = await admin
        .from("user_profiles")
        .select("id, first_name, last_name, position, role")
        .eq("id", hodId)
        .maybeSingle()
      hodProfile = data
    }
    if (!hodProfile) {
      const { data: linkage } = await admin
        .from("loan_hod_linkages")
        .select("hod_user_id")
        .eq("staff_user_id", (leaveRequest as any).user_id)
        .limit(1)
        .maybeSingle()
      if ((linkage as any)?.hod_user_id) {
        const { data } = await admin
          .from("user_profiles")
          .select("id, first_name, last_name, position, role")
          .eq("id", (linkage as any).hod_user_id)
          .maybeSingle()
        hodProfile = data
      }
    }

    // Resolve HR approver profile + signature
    // PRIORITY for leave approval memos: leave_plan_requests.hr_approver_id
    // PRIORITY for payment advice memos: selectedSigner from payment memo memo_body
    
    let signerToUse: any = null
    
    // For payment advice memos: use selectedSigner from memo_body (highest priority)
    if (paymentMemo && selectedSignerFromMemo) {
      signerToUse = selectedSignerFromMemo
    }
    // For leave approval memos: use hr_approver_id from leave_plan_requests
    else if (!paymentMemo) {
      const regionalManagerId = String((leaveRequest as any).regional_manager_id || "")
      const hrApproverId = String((leaveRequest as any).hr_approver_id || "")
      if (regionalManagerId) {
        signerToUse = {
          id: regionalManagerId,
          name: (leaveRequest as any).regional_manager_name,
          signature_data_url: (leaveRequest as any).regional_manager_signature_data_url,
          signature_text: (leaveRequest as any).regional_manager_signature_text,
          position: "REGIONAL MANAGER",
        }
      } else if (hrApproverId) {
        signerToUse = { id: hrApproverId }
      }
    }
    // Last resort: use memoBodyApprover if available
    else if (memoBodyApprover) {
      signerToUse = memoBodyApprover
    }
    
    const hrApproverId = signerToUse?.id || ""
    let hrApproverProfile: any = null
    let hrSignatureData: any = null
    

    
    if (hrApproverId) {
      let signatureQuery: any = admin
        .from("approval_signature_registry")
        .select("workflow_domain, approval_stage, signature_mode, signature_text, signature_data_url, is_active, updated_at")
        .eq("user_id", hrApproverId)
        .eq("is_active", true)
        .order("updated_at", { ascending: false })
      if (!paymentMemo) signatureQuery = signatureQuery.eq("workflow_domain", "leave")

      const [{ data: hrProf }, { data: hrSigRows }] = await Promise.all([
        admin
          .from("user_profiles")
          .select("id, first_name, last_name, position, role, signature_data_url")
          .eq("id", hrApproverId)
          .maybeSingle(),
        signatureQuery,
      ])
      hrApproverProfile = hrProf
      if (paymentMemo) {
        hrSignatureData = pickBestSignature(hrSigRows || [])
      } else {
        const leaveSignature = resolveRegionalManagerSignature(hrProf?.signature_data_url, hrSigRows || [])
        hrSignatureData = leaveSignature
          ? {
              signature_data_url: leaveSignature.signatureDataUrl,
              signature_text: leaveSignature.signatureText,
              signature_mode: leaveSignature.signatureMode,
              is_active: true,
            }
          : null
      }
      

    }

    // Fetch public holidays for working-days calculation
    let holidayDatesForMemo: string[] = []
    try {
      const { data: holidayRows } = await admin
        .from("ghana_public_holidays")
        .select("holiday_date")
        .order("holiday_date", { ascending: true })
      if (holidayRows) {
        holidayDatesForMemo = holidayRows.map((h: any) => String(h.holiday_date).slice(0, 10))
      }
    } catch {
      // proceed without holidays — weekends still excluded
    }

    // Load QCC logo
    let logoBase64: string | null = null
    try {
      const possibleLogoPaths = [
        path.join(process.cwd(), "public", "images", "qcc-logo.png"),
        path.join(process.cwd(), "newattendanceapp", "public", "images", "qcc-logo.png"),
        path.join(process.cwd(), "public", "qcc-logo.png"),
      ]

      const resolvedLogoPath = possibleLogoPaths.find((candidate) => fs.existsSync(candidate))
      if (resolvedLogoPath) {
        logoBase64 = fs.readFileSync(resolvedLogoPath).toString("base64")
      }
    } catch {
      // continue without logo
    }

    // ─── Build memo content ─────────────�����─────────────────────────────
    const lr = leaveRequest as any
    const ap = applicantProfile as any
    const leaveTypeKey = String(lr.leave_type_key || "annual").toLowerCase()
    const isAnnualLeaveType = leaveTypeKey === "annual" || leaveTypeKey === "annual_leave"
    const memoAdjustmentBreakdown = lr.adjustment_breakdown && typeof lr.adjustment_breakdown === "object" && !Array.isArray(lr.adjustment_breakdown)
      ? lr.adjustment_breakdown as Record<string, unknown>
      : {}
    const annualPriorLeaveDaysDeducted = Math.max(0, Number(lr.prior_leave_days_deducted ?? memoAdjustmentBreakdown.prior_leave_days ?? 0))
    const hasStoredPriorLeaveDays = lr.prior_leave_days_deducted != null || memoAdjustmentBreakdown.prior_leave_days != null
    const annualExplicitDeduction = hasStoredPriorLeaveDays
      ? annualPriorLeaveDaysDeducted
      : extractAlreadyEnjoyedDays(lr.adjustment_reason || lr.memo_draft_body)
    const annualDaysAlreadyEnjoyed = Math.max(0, Number(annualExplicitDeduction || 0))
    const annualOutstandingDays = Math.max(0, Number(
      lr.outstanding_leave_days_added ?? lr.outstanding_leave_days ?? memoAdjustmentBreakdown.outstanding_days ?? 0,
    ))
    const annualTravellingDays = Math.max(0, Number(lr.travelling_days_added ?? memoAdjustmentBreakdown.travelling_days ?? 2))
    const annualProfileEntitlement = ap ? resolveEntitlementFromProfile(ap).annualLeaveDays : 0
    const annualStoredEntitlement = Math.max(0, annualProfileEntitlement || Number(lr.entitlement_days || lr.leave_entitlement_days || lr.requested_days || 0))
    const calculatedAnnualBreakdown = isAnnualLeaveType
      ? calculateAnnualLeaveMemoBreakdown({
          baseEntitlementDays: annualStoredEntitlement,
          daysAlreadyEnjoyed: annualDaysAlreadyEnjoyed,
          outstandingDays: annualOutstandingDays,
          travellingDays: annualTravellingDays,
        })
      : null
    const regionalManagerMemoDraft = ["regional_manager", "regional_manager_officer"].includes(normalizeRole(lr.memo_draft_last_edited_role))
    const rawRegionalManagerMemoTable = (lr.adjustment_breakdown as any)?.regional_manager_memo_table
    const rawOfficeMemoTable = (lr.adjustment_breakdown as any)?.office_memo_table
    const baseEffectiveStart = String(lr.hr_approved_start_date || lr.adjusted_start_date || lr.preferred_start_date || "")
    const baseEffectiveEnd = String(lr.hr_approved_end_date || lr.adjusted_end_date || lr.preferred_end_date || "")
    const expectedAnnualMemoDates = calculatedAnnualBreakdown && baseEffectiveStart
      ? calculateAnnualLeaveMemoDates({
          startDate: baseEffectiveStart,
          entitlementDays: calculatedAnnualBreakdown.baseEntitlementDays + calculatedAnnualBreakdown.outstandingDays,
          grantedDays: calculatedAnnualBreakdown.grantedDays,
          holidayDates: holidayDatesForMemo,
        })
      : null
    const expectedAnnualGrantedDays = expectedAnnualMemoDates?.grantedDays ?? calculatedAnnualBreakdown?.grantedDays ?? 0
    const expectedAnnualEndDate = expectedAnnualMemoDates?.endDate.toISOString().slice(0, 10) || ""
    const rawTableStart = String(rawRegionalManagerMemoTable?.start_date || "")
    const rawTableEnd = String(rawRegionalManagerMemoTable?.end_date || "")
    const rawTableEntitledDays = Number(rawRegionalManagerMemoTable?.entitled_days)
    const rawTableGrantedDays = Number(rawRegionalManagerMemoTable?.granted_days)
    const regionalManagerMemoTableIsCurrent = regionalManagerMemoDraft
      && isAnnualLeaveType
      && rawRegionalManagerMemoTable
      && isRegionalManagerMemoTableSourceCurrent(lr)
      && isValidIsoDate(rawTableStart)
      && isValidIsoDate(rawTableEnd)
      && rawTableStart === String(lr.adjusted_start_date || lr.preferred_start_date || "")
      && rawTableEnd >= rawTableStart
      && Number.isInteger(rawTableEntitledDays) && rawTableEntitledDays >= 0 && rawTableEntitledDays <= 365
      && Number.isInteger(rawTableGrantedDays) && rawTableGrantedDays >= 1 && rawTableGrantedDays <= 365
      && (rawRegionalManagerMemoTable.manual_granted_days_override === true
        || (rawTableGrantedDays === expectedAnnualGrantedDays && rawTableEnd >= expectedAnnualEndDate))
    const regionalManagerMemoTable = regionalManagerMemoTableIsCurrent ? rawRegionalManagerMemoTable : null
    const officeTableStart = String(rawOfficeMemoTable?.start_date || "")
    const officeTableEnd = String(rawOfficeMemoTable?.end_date || "")
    const officeTableGrantedDays = Number(rawOfficeMemoTable?.granted_days)
    const currentGrantedDays = Number(lr.hr_approved_days ?? lr.adjusted_days ?? lr.requested_days ?? 0)
    const officeTableIsCurrent = isAnnualLeaveType
      && rawOfficeMemoTable
      && isValidIsoDate(officeTableStart)
      && isValidIsoDate(officeTableEnd)
      && officeTableStart === baseEffectiveStart
      && officeTableEnd === baseEffectiveEnd
      && String(rawOfficeMemoTable.source_start_date || "") === baseEffectiveStart
      && String(rawOfficeMemoTable.source_end_date || "") === baseEffectiveEnd
      && Number.isInteger(officeTableGrantedDays) && officeTableGrantedDays >= 1 && officeTableGrantedDays <= 365
      && Number(rawOfficeMemoTable.source_granted_days) === officeTableGrantedDays
      && officeTableGrantedDays === currentGrantedDays
      && (rawOfficeMemoTable.manual_granted_days_override === true
        || (officeTableGrantedDays === expectedAnnualGrantedDays && officeTableEnd >= expectedAnnualEndDate))
      && String(rawOfficeMemoTable.entitled_label || "").trim().length <= 160
      && String(rawOfficeMemoTable.remarks || "").length <= 1000
    const officeMemoTable = officeTableIsCurrent ? rawOfficeMemoTable : null

    const effectiveStart = regionalManagerMemoTable
      ? rawTableStart
      : officeMemoTable ? officeTableStart : baseEffectiveStart
    const effectiveEnd = regionalManagerMemoTable
      ? rawTableEnd
      : officeMemoTable ? officeTableEnd : baseEffectiveEnd
    let effectiveDays = regionalManagerMemoTable
      ? rawTableGrantedDays
      : officeMemoTable ? officeTableGrantedDays
      : lr.hr_approved_days !== null && lr.hr_approved_days !== undefined
        ? Number(lr.hr_approved_days)
        : (Number(lr.adjusted_days) || Number(lr.requested_days) || 0)
  const isCalendarLeave = leaveTypeKey === "maternity" || leaveTypeKey === "paternity"
  let adjustedEffectiveEnd = effectiveEnd
  let calendarEffectiveDays = effectiveDays
  if (isCalendarLeave && effectiveStart) {
    const start = new Date(effectiveStart)
    const storedCalendarDays = Number(lr.entitlement_days || lr.leave_entitlement_days || effectiveDays || 0)
    if (storedCalendarDays > 0) {
      calendarEffectiveDays = storedCalendarDays
      const end = new Date(start)
      end.setDate(end.getDate() + storedCalendarDays - 1)
      adjustedEffectiveEnd = end.toISOString().slice(0, 10)
    } else if (effectiveEnd) {
      const end = new Date(effectiveEnd)
      calendarEffectiveDays = Math.max(1, Math.floor((end.getTime() - start.getTime()) / 86400000) + 1)
    }
  }
    let annualMemoDates: ReturnType<typeof calculateAnnualLeaveMemoDates> | null = null
    // One canonical breakdown drives the printed grant and its date calculations.
    const annualBreakdown = calculatedAnnualBreakdown
    if (isAnnualLeaveType && annualBreakdown) {
      annualMemoDates = calculateAnnualLeaveMemoDates({
        startDate: effectiveStart,
        entitlementDays: regionalManagerMemoTable
          ? rawTableEntitledDays
          : annualBreakdown.baseEntitlementDays + annualBreakdown.outstandingDays,
        grantedDays: regionalManagerMemoTable
          ? rawTableGrantedDays
          : officeMemoTable ? officeTableGrantedDays : annualBreakdown.grantedDays,
        daysAlreadyEnjoyed: 0,
        travellingDays: regionalManagerMemoTable ? 0 : annualBreakdown.travellingDays,
        holidayDates: holidayDatesForMemo,
        grantedDaysIncludesPublicHolidays: Boolean(regionalManagerMemoTable || officeMemoTable),
      })
      if (regionalManagerMemoTable) {
        const finalTableEnd = new Date(`${rawTableEnd}T00:00:00`)
        annualMemoDates = {
          ...annualMemoDates,
          endDate: finalTableEnd,
          resumptionDate: getNextWorkingDay(rawTableEnd, holidayDatesForMemo),
          grantedDays: rawTableGrantedDays,
          publicHolidayDays: countPublicHolidayDaysInRange(effectiveStart, rawTableEnd, holidayDatesForMemo),
        }
        adjustedEffectiveEnd = rawTableEnd
        effectiveDays = rawTableGrantedDays
      } else if (officeMemoTable) {
        const finalTableEnd = new Date(`${officeTableEnd}T00:00:00`)
        annualMemoDates = {
          ...annualMemoDates,
          endDate: finalTableEnd,
          resumptionDate: getNextWorkingDay(officeTableEnd, holidayDatesForMemo),
          grantedDays: officeTableGrantedDays,
          publicHolidayDays: countPublicHolidayDaysInRange(effectiveStart, officeTableEnd, holidayDatesForMemo),
        }
        adjustedEffectiveEnd = officeTableEnd
        effectiveDays = officeTableGrantedDays
      } else {
        const savedAnnualEnd = String(lr.hr_approved_end_date || lr.adjusted_end_date || "")
        // Ignore legacy saved end dates that stop before the holiday-inclusive grant requires.
        const savedEndMatchesGrant = Number(lr.adjusted_days) === annualMemoDates.grantedDays
          && savedAnnualEnd >= annualMemoDates.endDate.toISOString().slice(0, 10)
        if (isValidIsoDate(savedAnnualEnd) && savedEndMatchesGrant) {
          const savedEndDate = new Date(`${savedAnnualEnd}T00:00:00`)
          annualMemoDates = {
            ...annualMemoDates,
            endDate: savedEndDate,
            resumptionDate: getNextWorkingDay(savedAnnualEnd, holidayDatesForMemo),
            grantedDays: annualMemoDates.grantedDays,
            publicHolidayDays: countPublicHolidayDaysInRange(effectiveStart, savedAnnualEnd, holidayDatesForMemo),
          }
          adjustedEffectiveEnd = savedAnnualEnd
          effectiveDays = annualMemoDates.grantedDays
        } else {
          adjustedEffectiveEnd = annualMemoDates.endDate.toISOString().slice(0, 10)
          effectiveDays = annualMemoDates.grantedDays
        }
      }
    }

  // Calendar leave resumes on the next calendar day; other leave resumes on the next working day.
  const nextCalendarDay = new Date(`${adjustedEffectiveEnd}T00:00:00`)
  nextCalendarDay.setDate(nextCalendarDay.getDate() + 1)
  const returnDate = isCalendarLeave
    ? nextCalendarDay
    : (annualMemoDates?.resumptionDate || getNextWorkingDay(adjustedEffectiveEnd, holidayDatesForMemo))
    const returnDateIso = returnDate.toISOString()

    const leaveLabel   = leaveTypeLabel(leaveTypeKey)

    const rawDraftSubject = String(lr.memo_draft_subject || lr.memo_subject || "").trim()
    const rawDraftBody = String(lr.memo_draft_body || lr.memo_body || "").trim()
    const looksLikeInterimWorkflowMemo = isInterimLeaveMemoContent(rawDraftSubject, rawDraftBody)
  const safeDraftSubject = looksLikeInterimWorkflowMemo ? "" : rawDraftSubject
  const safeDraftBody = looksLikeInterimWorkflowMemo ? "" : rawDraftBody
  const isAnnualMemo = leaveTypeKey === "annual" || leaveTypeKey === "annual_leave"
  const memoYear = isAnnualMemo
    ? resolveAnnualLeaveAdviceYear(effectiveStart, lr.leave_year_period)
    : String(lr.leave_year_period || "").split("/")[0]
  const annualMemoContent = isAnnualMemo
    ? normalizeAnnualLeaveMemoContent(memoYear, safeDraftSubject, safeDraftBody)
    : null
  const finalDraftSubject = annualMemoContent?.subject || safeDraftSubject
  const usableDraftBody = annualMemoContent?.body || safeDraftBody

  // Use the same saved annual memo draft shown during HR Executive review.
  const subject = getMemoSubject(leaveTypeKey, memoYear, finalDraftSubject, regionalManagerMemoDraft)

    // Body paragraphs
    const templateData = {
      leave_type: leaveLabel,
      leave_start_date: fmtFormalDate(effectiveStart),
      leave_end_date: fmtFormalDate(adjustedEffectiveEnd),
      approved_days: String(isCalendarLeave ? calendarEffectiveDays : effectiveDays),
      submitted_date: fmtFormalDate(lr.submitted_at || lr.created_at),
      return_to_work_date: fmtFormalDateWithWeekday(returnDateIso),
    }
    const renderedDraftBody = renderMemoTemplate(usableDraftBody, templateData)
    const draftBody = leaveTypeKey === "annual" || leaveTypeKey === "annual_leave"
      ? syncAnnualLeaveMemoDates(renderedDraftBody, templateData)
        .replace(/(respect of the year January to December\s+)\d{4}/i, `$1${memoYear}`)
      : renderedDraftBody

    let paragraphs: string[]
    let closingLine: string
    let useTable = false
    let tableEntitlement = 0
    let tableTravellingDays = 0

    if (isAnnualLeaveType) {
      const built = buildBuiltinBody(lr, effectiveStart, adjustedEffectiveEnd, isCalendarLeave ? calendarEffectiveDays : effectiveDays, returnDateIso, holidayDatesForMemo, memoYear)
      paragraphs = draftBody
        ? draftBody.split(/\n{2,}/).map((paragraph) => paragraph.trim()).filter(Boolean)
        : built.paragraphs
      closingLine = draftBody && /pleasant and relaxing vacation/i.test(draftBody) ? "" : built.closing
      useTable = built.useTable
      tableEntitlement = built.tableEntitlement ?? 0
      tableTravellingDays = built.tableTravellingDays ?? 0
    } else if (draftBody) {
      paragraphs = draftBody
        .split(/\n{2,}/)
        .map((paragraph) => paragraph.trim())
        .filter(Boolean)
      closingLine = ""
      useTable = false
    } else {
      const built = buildBuiltinBody(lr, effectiveStart, adjustedEffectiveEnd, isCalendarLeave ? calendarEffectiveDays : effectiveDays, returnDateIso, holidayDatesForMemo, memoYear)
      paragraphs = built.paragraphs
      closingLine = built.closing
      // The official leave-period table is exclusively for annual leave.
      useTable = false
    }

    // ─── Generate PDF ────────────────────────────────────────────────
    const doc = new jsPDF({ unit: "mm", format: "a4" })
    const pageWidth    = doc.internal.pageSize.getWidth()
    const pageHeight   = doc.internal.pageSize.getHeight()
    const marginLeft   = 24
    const marginRight  = 20
    const contentWidth = pageWidth - marginLeft - marginRight

    // ── Letterhead ───────────────────────────���──────────────────────
    if (logoBase64) {
      try {
        doc.addImage(`data:image/png;base64,${logoBase64}`, "PNG", marginLeft, 10, 26, 26)
      } catch { /* skip */ }
    }

    // Company name block (centred)
    doc.setTextColor(0, 0, 0)
    doc.setFont("times", "bold")
    doc.setFontSize(16)
    doc.text("QUALITY CONTROL COMPANY LTD.", pageWidth / 2, 18, { align: "center" })
    doc.setFontSize(13)
    doc.text("(COCOBOD)", pageWidth / 2, 26, { align: "center" })

    // P.O. Box block (top-right)
    doc.setFont("times", "italic")
    doc.setFontSize(8)
    doc.setTextColor(0, 0, 0)
    const rightX = pageWidth - marginRight
    doc.text("P.O. Box M54", rightX, 19, { align: "right" })
    doc.text("Accra", rightX, 24, { align: "right" })
    doc.text("Ghana", rightX, 29, { align: "right" })

    // Green divider line
    doc.setDrawColor(44, 98, 22)
    doc.setLineWidth(0.7)
    doc.line(marginLeft, 43, pageWidth - marginRight, 43)
    doc.setLineWidth(0.2)
    doc.setDrawColor(200, 200, 200)

    let y = 51

    // Ref No + Date row (modern styling)
    doc.setTextColor(0, 0, 0)
    doc.setFont("times", "normal")
    doc.setFontSize(9)
    let managingDirectorApprovedAt: string | null = null
    if (!paymentMemo && String(lr.workflow_stage || "").toLowerCase() === "md_approved") {
      const { data: mdApprovalEvent, error: mdApprovalEventError } = await admin
        .from("leave_workflow_audit_events")
        .select("metadata, created_at")
        .eq("request_id", leaveId)
        .eq("event_type", "manager_leave_md_approved")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
      if (mdApprovalEventError) console.warn("[leave-memo] Could not load final MD approval timestamp:", mdApprovalEventError.message)
      const approvalMetadata = mdApprovalEvent?.metadata && typeof mdApprovalEvent.metadata === "object"
        ? mdApprovalEvent.metadata as Record<string, unknown>
        : {}
      managingDirectorApprovedAt = String(approvalMetadata.approved_at || mdApprovalEvent?.created_at || lr.updated_at || "").trim() || null
    }
    const approvalDate = paymentMemo
      ? (lr.hr_approved_at || lr.created_at)
      : resolveLeaveMemoApprovalDate({
          workflowRoute: leaveWorkflowRoute,
          workflowStage: String(lr.workflow_stage || ""),
          regionalManagerApprovedAt: lr.regional_manager_approved_at,
          managingDirectorApprovedAt,
          hrApprovedAt: lr.hr_approved_at,
          createdAt: lr.created_at,
        })
    // Regional leave is complete after Regional Manager approval and does not use
    // the HR Records reference workflow. Non-regional leave keeps the reference gate.
    const refNum = String(lr.memo_reference || "").trim()
    if (!isRegionalLeave && !refNum) {
      return NextResponse.json({
        error: "Memo reference pending HR Records. Preview and download will be available after HR Records assigns the official reference.",
        code: "MEMO_REFERENCE_REQUIRED",
      }, {
        status: 409,
        headers: { "Cache-Control": "no-store" },
      })
    }
    doc.text(`Our Ref No:  ${refNum || String(lr.request_number || lr.id || "REGIONAL")}`, marginLeft, y)
    doc.text(`Date:  ${fmtFormalDate(approvalDate)}`, pageWidth - marginRight, y, { align: "right" })
    y += 10

    // ── Recipient block (modern styling) ──────────���───────────────────────────────────
    const applicantFullName = fmtName(ap).toUpperCase() || "REQUESTING STAFF"
    const staffNo           = String(ap?.employee_id || ap?.staff_number || "")
    const applicantPosition = String(ap?.position || "STAFF").toUpperCase()
    const applicantDept     = String((ap?.departments as any)?.name || "").toUpperCase()

    doc.setFont("times", "bold")
    doc.setFontSize(9.5)
    doc.setTextColor(0, 0, 0)
    doc.text(staffNo ? `${applicantFullName}  (S/NO.:  ${staffNo})` : applicantFullName, marginLeft, y)
    y += 5.5
    doc.setFont("times", "normal")
    doc.setFontSize(9)
    doc.setTextColor(60, 60, 60)  // Slightly muted for secondary info
    doc.text(applicantPosition, marginLeft, y)
    y += 5.5
    if (applicantDept) { 
      doc.text(applicantDept, marginLeft, y)
      y += 5.5
    }
    y += 4

    // ── THRO block ───────────────────────────────────────────────────
    const savedMemoThrough = (lr.adjustment_breakdown as any)?.memo_through
    const fallbackMemoThrough = isRegionalLeave
      ? DEFAULT_MEMO_THROUGH
      : {
          title: String((hodProfile as any)?.position || (hodProfile as any)?.role || ""),
          organization: DEFAULT_MEMO_THROUGH.organization,
          office: String(lr.staff_location_name || (ap?.departments as any)?.name || "HEAD OFFICE"),
        }
    const memoThrough = normalizeMemoThrough(savedMemoThrough, fallbackMemoThrough)
    const shouldRenderMemoThrough = Boolean(savedMemoThrough || hodProfile || isRegionalLeave)
    if (shouldRenderMemoThrough) {
      doc.setFont("times", "normal")
      doc.setFontSize(9.2)
      doc.setTextColor(0, 0, 0)
      doc.text("THRO:", marginLeft, y)
      doc.text(memoThrough.title.toUpperCase(), marginLeft + 14, y)
      y += 5.5
      const organizationLines = doc.splitTextToSize(memoThrough.organization.toUpperCase(), contentWidth - 14)
      doc.text(organizationLines, marginLeft + 14, y)
      y += organizationLines.length * 5.5
      doc.setTextColor(60, 60, 60)
      const officeLines = doc.splitTextToSize(memoThrough.office.toUpperCase(), contentWidth - 14)
      doc.text(officeLines, marginLeft + 14, y)
      y += officeLines.length * 5.5 + 4.5
    }

    // ── Subject line ─────────────────────────────────────────────────
    doc.setFont("times", "bold")
    doc.setFontSize(9.5)
    doc.setTextColor(0, 0, 0)
    const subjectLines = doc.splitTextToSize(subject, contentWidth)
    doc.text(subjectLines, marginLeft, y)
    // Underline each subject line
    doc.setDrawColor(0, 0, 0)
    doc.setLineWidth(0.3)
    let underlineY = y + 1.5
    for (const line of subjectLines) {
      const w = doc.getTextWidth(line)
      doc.line(marginLeft, underlineY, marginLeft + Math.min(w, contentWidth), underlineY)
      underlineY += 5.5
    }
    y += subjectLines.length * 5.5 + 8

    // ── Body paragraphs ───────���──────────────────────────────────────
    doc.setFont("times", "normal")
    doc.setFontSize(9.5)
    doc.setTextColor(0, 0, 0)

    for (const para of paragraphs) {
      const lines = doc.splitTextToSize(para, contentWidth)
      doc.text(lines, marginLeft, y)
      y += lines.length * 5.5 + 5
    }

    // ── Annual leave table ─────────────────────────────────────────────
    if (useTable === true) {
      const isAnnualMemo = isAnnualLeaveType
      // Reuse the holiday-inclusive annual memo dates for the printed entitlement,
      // grant, end date, and resumption date so every figure stays consistent.
      const outstandingDays = annualBreakdown?.outstandingDays ?? 0
      const travelDays = annualBreakdown?.travellingDays ?? Math.max(0, Number(lr.travelling_days_added || 0))
      const baseEntitlement = annualBreakdown?.baseEntitlementDays !== undefined
        ? annualBreakdown.baseEntitlementDays + annualBreakdown.daysAlreadyEnjoyed // gross, pre-deduction figure for display
        : Math.max(0, Number(lr.entitlement_days || lr.leave_entitlement_days || 0) || effectiveDays)
      const grossEntitlement = isAnnualMemo ? baseEntitlement + outstandingDays : baseEntitlement
      const entitlementLabel = regionalManagerMemoTable
        ? `${rawTableEntitledDays} day${rawTableEntitledDays === 1 ? "" : "s"}`
        : officeMemoTable
          ? String(officeMemoTable.entitled_label || "")
          : isAnnualMemo
            ? [
                `${baseEntitlement} day${baseEntitlement !== 1 ? "s" : ""}`,
                outstandingDays > 0 ? `${outstandingDays} outstanding day${outstandingDays !== 1 ? "s" : ""}` : "",
                travelDays > 0 ? `${travelDays} travelling day${travelDays !== 1 ? "s" : ""}` : "",
                (annualMemoDates?.publicHolidayDays || 0) > 0 ? `${annualMemoDates!.publicHolidayDays} public holiday day${annualMemoDates!.publicHolidayDays !== 1 ? "s" : ""}` : "",
              ].filter(Boolean).join(" plus ")
            : String(grossEntitlement)

      const totalGranted = regionalManagerMemoTable
        ? rawTableGrantedDays
      : officeMemoTable
        ? officeTableGrantedDays
        : Math.max(0, Number(annualMemoDates?.grantedDays ?? effectiveDays))

      const remarksParts: string[] = []
      // Public holidays are added to the entitlement and granted-day totals.
      // Free-text reasons are displayed only and never parsed to change the total.
      if ((annualMemoDates?.publicHolidayDays || 0) > 0) {
        remarksParts.push(`${annualMemoDates!.publicHolidayDays} public holiday day(s) added to the granted total`)
      }
      if (annualPriorLeaveDaysDeducted > 0) remarksParts.push(`${annualPriorLeaveDaysDeducted} day(s) given/already enjoyed deducted`)
      if (travelDays > 0) remarksParts.push(`${travelDays} travelling day(s) added`)
      if (outstandingDays > 0) remarksParts.push(`${outstandingDays} outstanding day(s) added to entitlement`)
      // Use one canonical calculation summary. Do not append the free-text
      // adjustment reason because it already contains these same clauses.
      const remarksSummary = regionalManagerMemoTable
        ? String(regionalManagerMemoTable.remarks || "").trim() || "No day adjustment applied"
        : officeMemoTable
          ? String(officeMemoTable.remarks ?? "")
          : Array.from(new Set(remarksParts)).join("; ") || "No day adjustment applied"

      autoTable(doc, {
        startY: y,
        margin: { left: marginLeft, right: marginRight },
        tableWidth: contentWidth,
        styles: {
          font: "times",
          fontSize: 8.5,
          textColor: [0, 0, 0],
          lineColor: [0, 0, 0],
          lineWidth: 0.3,
          cellPadding: [1.5, 1.5],
          overflow: "linebreak",
          valign: "middle",
        },
        headStyles: { fillColor: [255, 255, 255], textColor: [0, 0, 0], fontStyle: "bold", halign: "center", fontSize: 8 },
        bodyStyles: { halign: "center", fontSize: 8.5 },
        columnStyles: {
          0: { cellWidth: 28 }, // Entitled
          1: { cellWidth: 28 }, // Granted
          2: { cellWidth: 32 }, // From
          3: { cellWidth: 32 }, // To
          4: { halign: "left", cellWidth: "auto" }, // Remarks - left aligned, flexible width
        },
        head: [["Number of Days\nEntitled", "Number of Days\nGranted", "From", "To", "Remarks"]],
        body: [
          [
            entitlementLabel,
            String(totalGranted || effectiveDays),
            fmtFormalDate(effectiveStart),
            fmtFormalDate(adjustedEffectiveEnd),
            remarksSummary,
          ],
          [
            { content: String(totalGranted || effectiveDays), colSpan: 5, styles: { halign: "center", fontStyle: "bold", fontSize: 8.5 } },
          ],
        ],
      })

      y = (doc as any).lastAutoTable.finalY + 8

      // Resume duty line (bold date) is separate only when the saved body does not contain it.
      if (!/resume\s+(?:duty\s+)?on/i.test(draftBody)) {
        const resumeLabel = "You are to resume duty on "
        const resumeDate = fmtFormalDate(returnDateIso)
        const resumeWidth = doc.getTextWidth(resumeLabel)
        doc.setFont("times", "normal")
        doc.text(resumeLabel, marginLeft, y)
        doc.setFont("times", "bold")
        doc.text(`${resumeDate}.`, marginLeft + resumeWidth, y)
        y += 8
      }
    } else {
      // For non-table types (casual, part_leave, paternity, etc.), resume duty is already in paragraphs
    }

    // ── Closing line ────────────────────────────────────────────��────
    if (closingLine) {
      doc.setFont("times", "normal")
      doc.setFontSize(9.5)
      const closingLines = doc.splitTextToSize(closingLine, contentWidth)
      doc.text(closingLines, marginLeft, y)
      y += closingLines.length * 5.5 + 6
    } else {
      y += 7
    }

    // ── Signature block ───────────────────────────────────────────────
    // CRITICAL: Use selectedSigner from memo_body ONLY, never fall back to stale leave_plan_requests data
    // signerToUse contains selectedSignerFromMemo or memoBodyApprover
    
    let signerNameForMemo = ""
    let signerPositionForMemo = ""
    let signerSignatureUrl = ""
    let signerSignatureText = ""
    
    // Use selectedSigner data (which is stored during submit-memo and approve-secure)
    if (signerToUse?.name) {
      signerNameForMemo     = signerToUse.name
      signerPositionForMemo = signerToUse.position || "HR EXECUTIVE"
      signerSignatureUrl    = signerToUse.signature_data_url || signerToUse.signature_image_url || ""
      signerSignatureText   = String(signerToUse.signature_text || "").trim()
    }
    // For leave approval memos: signerToUse only has {id}, so use hrApproverProfile
    else if (hrApproverProfile) {
      signerNameForMemo     = fmtName(hrApproverProfile).toUpperCase()
      signerPositionForMemo = String((hrApproverProfile as any)?.position || "HR EXECUTIVE").toUpperCase()
      // Signature comes from the active workflow registry or profile fallback.
      signerSignatureUrl    = String((hrSignatureData as any)?.signature_data_url || (hrApproverProfile as any)?.signature_data_url || "").trim()
      signerSignatureText   = String((hrSignatureData as any)?.signature_text || "").trim()
    } else {
      signerNameForMemo     = "HR EXECUTIVE"
      signerPositionForMemo = "HR DEPARTMENT"
    }

    // Final signature URL: prefer signer's own URL, fall back to registry
    const registrySigDataUrl = String((hrSignatureData as any)?.signature_data_url || "").trim()
    const finalSignatureUrl = signerSignatureUrl || registrySigDataUrl || String((hrApproverProfile as any)?.signature_data_url || "").trim()
    const finalSignatureText = signerSignatureText || String((hrSignatureData as any)?.signature_text || "").trim()
    const regionalManagerSignerPosition = String(signerToUse?.position || hrApproverProfile?.position || "").trim().toLowerCase()
    const regionalManagerSignerRole = String(hrApproverProfile?.role || "").trim().toLowerCase().replace(/[\s-]+/g, "_")
    const hasRegionalManagerSigner = Boolean(String((leaveRequest as any).regional_manager_id || "").trim())
      || regionalManagerSignerPosition.includes("regional manager")
      || ["regional_manager", "regional_manager_officer"].includes(regionalManagerSignerRole)
    const requiresRegionalManagerSignature = !paymentMemo && (isRegionalLeave || Boolean((leaveRequest as any).regional_manager_approved_at) || hasRegionalManagerSigner)
    if (requiresRegionalManagerSignature && !hasRegionalManagerSigner) {
      return NextResponse.json(
        { error: "This regional leave memo has no recorded Regional Manager approver and cannot be issued." },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      )
    }

    let sigImgY = -1
    let signatureRendered = false

    if (finalSignatureUrl && finalSignatureUrl.length > 10) {
      try {
        if (finalSignatureUrl.startsWith("data:")) {
          const dataUrlMatch = finalSignatureUrl.match(/^data:image\/(png|jpe?g);base64,/i)
          if (dataUrlMatch) {
            const imageFormat = dataUrlMatch[1].toLowerCase() === "png" ? "PNG" : "JPEG"
            sigImgY = y
            doc.addImage(finalSignatureUrl, imageFormat, marginLeft, y, 50, 18)
            y += 22
            signatureRendered = true
          }
        } else if (finalSignatureUrl.startsWith("http")) {
          const response = await fetch(finalSignatureUrl)
          if (response.ok) {
            const blob = await response.blob()
            const contentType = String(blob.type || "").toLowerCase()
            const imageFormat = contentType === "image/png" ? "PNG" : contentType === "image/jpeg" ? "JPEG" : null
            if (imageFormat) {
              const arrayBuffer = await blob.arrayBuffer()
              const base64 = Buffer.from(arrayBuffer).toString("base64")
              sigImgY = y
              doc.addImage(`data:${contentType};base64,${base64}`, imageFormat, marginLeft, y, 50, 18)
              y += 22
              signatureRendered = true
            }
          }
        }
      } catch (signatureError) {
        console.warn("[v0] Could not render saved signature image:", signatureError)
      }
    }

    if (!signatureRendered && finalSignatureText) {
      doc.setFont("times", "italic")
      doc.setFontSize(14)
      doc.setTextColor(0, 0, 0)
      const typedSignatureLines = doc.splitTextToSize(finalSignatureText, contentWidth)
      doc.text(typedSignatureLines, marginLeft, y + 10)
      y += Math.max(16, typedSignatureLines.length * 5.5 + 8)
      signatureRendered = true
    }

    if (!signatureRendered && requiresRegionalManagerSignature) {
      return NextResponse.json(
        { error: "This approved regional leave memo cannot be issued without the Regional Manager's saved signature. Ask the manager to save a signature and re-approve the request." },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      )
    }

    if (!signatureRendered) {
      doc.setDrawColor(150, 150, 150)
      doc.setLineWidth(0.2)
      doc.line(marginLeft, y + 8, marginLeft + 50, y + 8)
      y += 2
    }
    
    // Add signer name (modern styling)
    doc.setFont("times", "bold")
    doc.setFontSize(10)
    doc.setTextColor(0, 0, 0)
    doc.text(signerNameForMemo.toUpperCase(), marginLeft, y)
    y += 5
    
    // Add position
    doc.setFont("times", "normal")
    doc.setFontSize(9)
    doc.setTextColor(60, 60, 60)
    doc.text(signerPositionForMemo.toUpperCase(), marginLeft, y)
    y += 5
    doc.text("FOR: MANAGING DIRECTOR", marginLeft, y)
    y += 14

    // ── CC block ─────────────────────────────────────────────────────
    doc.setFont("times", "bold")
    doc.setFontSize(8.5)
    doc.text("cc:", marginLeft, y)
    doc.setFont("times", "normal")
  const ccSource = lr.memo_draft_cc ?? lr.cc_recipients ?? lr.cc_list ?? ""
  const { data: ccSettingsRow, error: ccSettingsError } = await admin
    .from("system_settings")
    .select("settings")
    .eq("id", 1)
    .maybeSingle()
  if (ccSettingsError) {
    console.error("[leave-memo] Could not load the permanent CC list:", ccSettingsError.message)
    return NextResponse.json({ error: "Unable to load the current permanent memo CC list." }, { status: 503 })
  }
  const permanentCcRecipients = getPermanentLeaveMemoCc(ccSettingsRow?.settings)
  const ccList = buildLeaveMemoCcList(ccSource, permanentCcRecipients)
    const ccIndent = marginLeft + 10
    for (const cc of ccList) {
      doc.text(cc, ccIndent, y)
      y += 4.8
    }
    y += 3

    // ── Footer ─────────��──────────────────────────────────────────────
    doc.setDrawColor(44, 98, 22)
    doc.setLineWidth(0.5)
    doc.line(marginLeft, pageHeight - 18, pageWidth - marginRight, pageHeight - 18)
    doc.setFont("times", "normal")
    doc.setFontSize(7.5)
    doc.setTextColor(80, 80, 80)
    doc.text(
      "Tel: +233-571-461-114  |  +233-571-461-113  |  Fax: GA-105-8378  |  Email: info@qccgh.com  |  www.qccgh.com",
      pageWidth / 2, pageHeight - 12, { align: "center" }
    )

    applySignatureSideWatermark(doc, sigImgY, marginLeft)

    // ─── Anti-forgery security stamp: verification code + QR code ─────────
    try {
      const memoSecurity = await ensureMemoSecurity({
        memoType: mapLeaveTypeToMemoType(leaveTypeKey),
        memoId: String(lr.id),
        fields: {
          status: lr.status,
          leaveType: leaveTypeKey,
          applicant: applicantFullName,
          referenceNumber: refNum || String(lr.request_number || lr.id || ""),
          leaveStartDate: effectiveStart,
          leaveEndDate: adjustedEffectiveEnd,
          approvedDays: Number(isCalendarLeave ? calendarEffectiveDays : effectiveDays),
          returnToWorkDate: returnDateIso,
          memoSubject: subject,
          memoBody: [...paragraphs, closingLine].filter(Boolean).join("\n\n"),
          memoEntitlement: String(officeMemoTable?.entitled_label || (regionalManagerMemoTable ? `${rawTableEntitledDays} days` : lr.entitlement_days || lr.requested_days || "")),
          memoRemarks: String(officeMemoTable?.remarks || regionalManagerMemoTable?.remarks || ""),
        },
        referenceNumber: refNum || String(lr.request_number || lr.id || ""),
        staffId: String(lr.user_id || ""),
        staffName: applicantFullName,
        issuedBy: String(lr.memo_draft_last_edited_by || lr.hr_approver_id || "") || null,
        allowAdminReissue: normalizeRole(lr.memo_draft_last_edited_role) === "admin",
        adminAmendedAt: lr.memo_draft_last_edited_at || null,
        amendmentReason: "Approved leave memo amendment recorded by an administrator.",
        lock: true,
      })

      const stampPage = doc.getNumberOfPages()
      doc.setPage(stampPage)
      const qrSize = 16
      const qrX = pageWidth - marginRight - qrSize
      const qrY = pageHeight - 26
      if (memoSecurity.qrDataUrl) {
        doc.addImage(memoSecurity.qrDataUrl, "PNG", qrX, qrY, qrSize, qrSize)
      }

    } catch (securityError) {
      console.error("[v0] Failed to stamp leave memo security data:", securityError)
    }

    const pdfBytes = doc.output("arraybuffer")

    return new Response(pdfBytes, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="leave-memo-${String(leaveId).slice(0, 8)}.pdf"`,
        "Cache-Control": "no-store",
      },
    })
  } catch (error) {
    console.error("[leave-memo] GET error:", error)
    const msg = error instanceof Error ? error.message : String(error)
    const stack = error instanceof Error ? error.stack : ""
    console.error("[leave-memo] Stack:", stack)
    return NextResponse.json({ error: `Failed to generate leave memo: ${msg}`, details: stack }, { status: 500 })
  }
}
