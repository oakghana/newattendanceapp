"use client"

// ============================================================
// Leave Planning Client — V2 Redesign (4-stage workflow)
// Standard: Staff → HOD Review → HR Leave Office → HR Approval + Memo
// Regional non-annual: Staff → Regional HR Office → Regional Manager → HR Processing
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import useSWR from "swr"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { SignaturePad } from "@/components/leave/signature-pad"
import { StaffLeaveHistory } from "@/components/leave/staff-leave-history"
import { HODResumptionConfirmations } from "@/components/leave/hod-resumption-confirmations"
import { YetToApplyList } from "@/components/leave/yet-to-apply-list"
import { DepartmentDateConflictNotice } from "@/components/leave/department-date-conflict-notice"
import { AnnualDateEditNote } from "@/components/leave/annual-date-edit-note"
import { OriginalDatesEditor } from "@/components/leave/original-dates-editor"
import { AnnualLeaveWindowAdminControl } from "@/components/leave/annual-leave-window-admin-control"
import { HR_OFFICE_DATE_EDIT_STATUSES, REGIONAL_DATE_EDIT_STATUSES } from "@/lib/annual-leave-date-edit"
import { TrackedMemoEditor } from "@/components/memo/tracked-memo-editor"
import { PermanentMemoCcEditor } from "@/components/leave/permanent-memo-cc-editor"
import { DEFAULT_PERMANENT_LEAVE_MEMO_CC, buildLeaveMemoCcList, getAdditionalLeaveMemoCc as getAdditionalCcRecipients } from "@/lib/leave-memo-cc"
import { DEFAULT_MEMO_THROUGH, normalizeMemoThrough, validateMemoThrough, type MemoThroughFields } from "@/lib/leave-memo-through"
import { isInterimLeaveMemoContent, normalizeAnnualLeaveMemoContent, stripAnnualLeavePeriodSentence } from "@/lib/annual-leave-memo-content"
import { QccMemoPreviewModal } from "@/components/leave/hr-approvals-tab"
import { resolveRegionalManagerSignature } from "@/lib/regional-manager-signature"
import {
  isHrApproverRole,
  isHrLeaveOfficeRole,
  isManagerRole,
  isHodRole,
  isStaffRole,
  getStatusLabel,
  getStatusColor,
  HOD_PENDING_STATUSES,
  HR_OFFICE_PENDING_STATUSES,
  HR_APPROVER_PENDING_STATUSES,
  STAFF_EDITABLE_STATUSES,
  getWeekendsAndHolidaysInRange,
  calculateWorkingDays,
  resolveAnnualLeaveAdviceYear,
} from "@/lib/leave-planning"
import { getLeaveWorkflowView } from "@/lib/hr-workflow"
import { getSavedRegionalReference, isRegionalAnnualApprovedReview, isRegionalAnnualAwaitingHrReference, isRegionalAnnualManagerStageReview, isRegionalAnnualMissingReferenceReview, isRegionalAnnualReadyForApproval, isRegionalManagerApprovalFinalized, isRegionalManagerApprovalStageOpen, isRegionalManagerApprovalWindowOpen, getRegionalManagerApprovalOpensOn, isRegionalManagerMemoTableSourceCurrent, isRegionalManagerForwardedRequest } from "@/lib/regional-leave-queue"
import { computeLeaveDays, computeReturnToWorkDate, getMaternityEntitlementDays, getMaternityEntitlementWeeks } from "@/lib/leave-policy"
import { calculateAnnualLeaveMemoBreakdown, calculateAnnualLeaveMemoDates, countPublicHolidayDaysInRange, extractAlreadyEnjoyedDays, getNextWorkingDay } from "@/lib/annual-leave-calculator"
import { resolveEntitlementFromProfile } from "@/lib/annual-leave-entitlement"
import { useToast } from "@/hooks/use-toast"
import {
  CheckCircle2,
  ClipboardList,
  Send,
  UserCheck,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Download,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  CalendarDays,
  Plus,
  Minus,
  XCircle,
  Pencil,
  Trash2,
  Search,
  Clock3,
  ArrowUpDown,
  BarChart3,
  Activity,
  MapPin,
  Users,
  LayoutList,
  Info,
  FileText,
  Save,
  Eye,
  Loader2,
} from "lucide-react"

const ANNUAL_START_MONTH_OPTIONS = [
  { value: "01", label: "January" },
  { value: "02", label: "February" },
  { value: "03", label: "March" },
  { value: "04", label: "April" },
  { value: "05", label: "May" },
  { value: "06", label: "June" },
  { value: "07", label: "July" },
  { value: "08", label: "August" },
  { value: "09", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
] as const

interface LeaveAnalyticsRecord {
  id: string
  user_id: string
  staff_name: string
  employee_id?: string | null
  rank?: string | null
  leave_type_key: string
  start_date: string
  end_date: string
  days: number
  submitted_at?: string | null
  location_name?: string | null
  location_address?: string | null
  department_name?: string | null
}

interface LeaveAnalyticsPayload {
  rangeStart: string
  rangeEnd: string
  analytics: typeof EMPTY_HR_ANALYTICS
}

interface HrTemplateOption {
  id: string
  template_key: string
  template_name: string
  description?: string | null
  subject_template: string
  body_template: string
  cc_recipients?: string | null
  is_active: boolean
  category?: string | null
}

interface RegistrySignature {
  workflow_domain: string
  approval_stage: string
  signature_mode: SignatureMode
  signature_text: string | null
  signature_data_url: string | null
}

// ─── Helpers ────────────────────────────────────────────────────────────────

type SignatureMode = "typed" | "upload" | "draw"

interface LeaveTypeOption {
  leaveTypeKey: string
  leaveTypeLabel: string
  entitlementDays: number
  leaveYearPeriod: string
  is_active?: boolean
}

interface LeavePlanningClientProps {
  annualEntitlement?: {
    annualLeaveDays: number
    travelDays: number
    totalEntitlement: number
    tierLabel: string
  }
  profile: {
    id?: string
    role: string
    firstName?: string
    lastName?: string
    departmentName: string | null
    departmentCode: string | null
    isAssignedHod?: boolean
  }
  initialHolidays?: Array<{ holiday_date: string; holiday_name: string }>
  initialActiveTab?: string
}

const MANDATORY_LEAVE_MEMO_CC = [...DEFAULT_PERMANENT_LEAVE_MEMO_CC]
const MANDATORY_LEAVE_MEMO_CC_TEXT = MANDATORY_LEAVE_MEMO_CC.join("\n")

type LeaveMemoCcSettingsResponse = {
  permanentCc: string[]
  updatedAt?: string | null
  updatedByName?: string | null
}

type OfficeMemoTableDraft = {
  entitled_label: string
  granted_days: number
  start_date: string
  end_date: string
  remarks: string
  source_start_date?: string
  source_end_date?: string
  source_granted_days?: number
  manual_granted_days_override?: boolean
  updated_at?: string
}

async function fetchLeaveMemoCcSettings(url: string): Promise<LeaveMemoCcSettingsResponse> {
  const response = await fetch(url, { cache: "no-store" })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || "Unable to load the permanent CC list.")
  return result as LeaveMemoCcSettingsResponse
}

function getAdditionalLeaveMemoCc(value?: string | null, permanentCc: readonly string[] = MANDATORY_LEAVE_MEMO_CC) {
  return getAdditionalCcRecipients(value, permanentCc).join("\n")
}

function buildLeaveMemoCc(value?: string | null, permanentCc: readonly string[] = MANDATORY_LEAVE_MEMO_CC) {
  return buildLeaveMemoCcList(value, permanentCc).join("\n")
}

function isInterimWorkflowMemo(subject?: string | null, body?: string | null) {
  return isInterimLeaveMemoContent(subject, body)
}

function isValidIsoDateValue(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function isHrExecutiveCorrectionReturn(request: any) {
  const status = String(request?.status || "").toLowerCase()
  const stage = String(request?.workflow_stage || "").toLowerCase()
  const hasCorrectionRecord = Boolean(request?.hr_approver_id && String(request?.hr_approval_note || "").trim())
  return status === "hr_rejected"
    || stage === "hr_leave_office_correction"
    || (status === "pending_hr_leave_processing" && hasCorrectionRecord && !request?.hr_approved_at)
}

function pickFinalMemoField(savedValue: string | null | undefined, fallbackValue: string, subject?: string | null, body?: string | null) {
  const value = String(savedValue || "").trim()
  return value && !isInterimWorkflowMemo(subject, body) ? value : fallbackValue
}

async function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ""))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

function fmtDate(val?: string | null) {
  if (!val) return "—"
  try {
    return new Date(val).toLocaleDateString("en-GH", { day: "2-digit", month: "short", year: "numeric" })
  } catch { return val }
}

function isInUpcomingLeaveMonth(value?: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const start = new Date(`${value}T00:00:00`)
  if (Number.isNaN(start.getTime())) return false
  const now = new Date()
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  return start.getFullYear() === nextMonth.getFullYear() && start.getMonth() === nextMonth.getMonth()
}

function fmtName(user?: any) {
  if (!user) return "—"
  return [user.first_name, user.last_name].filter(Boolean).join(" ") || user.employee_id || "—"
}

function getMainHodMemoThrough(request: any): MemoThroughFields {
  const staffDepartment = String(request?.user?.departments?.name || request?.department_name || "").trim()
  const mainHodDepartment = String(request?.primary_hod?.departments?.name || "").trim()
  const mainHodLocation = String(request?.primary_hod?.geofence_locations?.name || "").trim()
  const mainHodPosition = String(request?.primary_hod?.position || "").trim()
  return {
    title: mainHodPosition || (mainHodDepartment ? `${mainHodDepartment} HEAD` : staffDepartment ? `${staffDepartment} HEAD` : DEFAULT_MEMO_THROUGH.title),
    organization: DEFAULT_MEMO_THROUGH.organization,
    office: mainHodLocation || mainHodDepartment || staffDepartment || DEFAULT_MEMO_THROUGH.office,
  }
}

function isOfficeMemoTableCurrent(requestValue: unknown, tableValue: unknown, startDate: string, endDate: string, adjustments: { holiday: number; prior: number; outstanding: number; travel: number; calculatedGrantedDays: number }) {
  if (!requestValue || typeof requestValue !== "object" || !tableValue || typeof tableValue !== "object") return false
  const request = requestValue as Record<string, unknown>
  const table = tableValue as Record<string, unknown>
  const breakdownValue = request.adjustment_breakdown
  const breakdown = breakdownValue && typeof breakdownValue === "object" ? breakdownValue as Record<string, unknown> : {}
  const tableStart = String(table.start_date || "").slice(0, 10)
  const tableEnd = String(table.end_date || "").slice(0, 10)
  const tableGrantedDays = Number(table.granted_days)
  const sourceStart = String(table.source_start_date || tableStart).slice(0, 10)
  const sourceEnd = String(table.source_end_date || tableEnd).slice(0, 10)
  const sourceGrantedDays = Number(table.source_granted_days ?? tableGrantedDays)
  const savedGrantedDays = Number(request.hr_approved_days ?? request.adjusted_days ?? request.requested_days ?? 0)
  const adjustmentsMatch = adjustments.holiday === Number(request.holiday_days_deducted ?? breakdown.public_holiday_days ?? 0)
    && adjustments.prior === Number(request.prior_leave_days_deducted ?? breakdown.prior_leave_days ?? 0)
    && adjustments.outstanding === Number(request.outstanding_leave_days_added ?? breakdown.outstanding_days ?? 0)
    && adjustments.travel === Number(request.travelling_days_added ?? breakdown.travelling_days ?? 0)
  return tableStart === startDate && tableEnd === endDate
    && sourceStart === startDate && sourceEnd === endDate
    && Number.isInteger(tableGrantedDays) && tableGrantedDays >= 1 && tableGrantedDays <= 365
    && sourceGrantedDays === tableGrantedDays && savedGrantedDays === tableGrantedDays
    && (table.manual_granted_days_override === true || tableGrantedDays === adjustments.calculatedGrantedDays)
    && adjustmentsMatch
}

function resolveOfficeMemoThrough(request: any, value?: unknown): MemoThroughFields {
  const defaults = getMainHodMemoThrough(request)
  const through = normalizeMemoThrough(value, defaults)
  const department = String(request?.user?.departments?.name || request?.department_name || "").trim()
  const genericTitles = new Set(["HR OFFICER", "DEPARTMENT HEAD", department ? `${department} HEAD`.toUpperCase() : ""])
  if (genericTitles.has(through.title.trim().toUpperCase())) {
    return { ...through, title: defaults.title, office: defaults.office }
  }
  return through
}

function leaveTypeLabelShort(key: string) {
  const map: Record<string, string> = {
    annual: "Annual", sick: "Sick", maternity: "Maternity", paternity: "Paternity",
    study: "Study", compassionate: "Compassionate", part_leave: "Part Leave",
    no_pay: "Leave Without Pay", casual: "Casual", leave_of_absence: "Leave of Absence",
  }
  return map[key] || key
}

function toIsoDate(value: Date) {
  return value.toISOString().slice(0, 10)
}

function normalizeLeaveTypeKey(value: string) {
  return String(value || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
}

function getActiveLeaveYearPeriod(referenceDate: Date = new Date()) {
  return String(referenceDate.getFullYear())
}

function getLeaveYearPeriodOptions(referenceDate: Date = new Date(), forwardCount = 10) {
  const year = Math.max(referenceDate.getFullYear(), 2026)
  return Array.from({ length: forwardCount + 1 }, (_, index) => String(year + index))
}

function getDefaultSelectedLeaveYearPeriod(referenceDate: Date = new Date()) {
  return String(referenceDate.getFullYear() + 1)
}

function isNovemberPlanningWindow(referenceDate: Date = new Date()) {
  return referenceDate.getMonth() === 10 && referenceDate.getDate() <= 30
}

function pickSavedLeaveSignature(signatures: RegistrySignature[]): RegistrySignature | null {
  const leaveSignatures = signatures.filter((signature) => signature.workflow_domain === "leave")
  const stagePriority = ["hr_approver", "director_hr", "manager_hr"]

  for (const stage of stagePriority) {
    const match = leaveSignatures.find((signature) => signature.approval_stage === stage)
    if (match) return match
  }

  return leaveSignatures[0] || null
}

// ─── Corporate Memo Template Builder ────────────────────────────────────────
function fmtLongDate(val?: string | null) {
  if (!val) return "—"
  try {
    return new Date(val).toLocaleDateString("en-GH", { day: "2-digit", month: "long", year: "numeric" })
  } catch {
    return val
  }
}

function getOrdinalSuffix(day: number) {
  if (day >= 11 && day <= 13) return "th"
  return day % 10 === 1 ? "st" : day % 10 === 2 ? "nd" : day % 10 === 3 ? "rd" : "th"
}

function fmtFormalDate(val?: string | null) {
  if (!val) return "—"
  try {
    const d = new Date(val)
    if (Number.isNaN(d.getTime())) return String(val)
    const day = d.getDate()
    const month = d.toLocaleDateString("en-GH", { month: "long" })
    const year = d.getFullYear()
    return `${day}${getOrdinalSuffix(day)} ${month}, ${year}`
  } catch {
    return String(val)
  }
}

function fmtFormalDateWithWeekday(val?: string | null) {
  if (!val) return "—"
  try {
    const d = new Date(val)
    if (Number.isNaN(d.getTime())) return String(val)
    const weekday = d.toLocaleDateString("en-GH", { weekday: "long" })
    return `${weekday}, ${fmtFormalDate(val)}`
  } catch {
    return String(val)
  }
}

function nextBusinessDateIso(val?: string | null) {
  if (!val) return null
  const ret = new Date(val)
  if (Number.isNaN(ret.getTime())) return null
  ret.setDate(ret.getDate() + 1)
  if (ret.getDay() === 6) ret.setDate(ret.getDate() + 2)
  if (ret.getDay() === 0) ret.setDate(ret.getDate() + 1)
  return ret.toISOString().slice(0, 10)
}

function syncMemoLeaveDates(
  body: string,
  previous: { start: string; end: string; days: number },
  current: { start: string; end: string; days: number },
) {
  let nextBody = String(body || "")
  const replaceDate = (oldDate: string, newDate: string) => {
    if (!oldDate || !newDate || oldDate === newDate) return
    const oldFormats = [fmtLongDate(oldDate), fmtFormalDate(oldDate), fmtFormalDateWithWeekday(oldDate), fmtDate(oldDate)]
    const newFormats = [fmtLongDate(newDate), fmtFormalDate(newDate), fmtFormalDateWithWeekday(newDate), fmtDate(newDate)]
    oldFormats.forEach((oldValue, index) => {
      if (oldValue && oldValue !== "—" && oldValue !== newFormats[index]) {
        nextBody = nextBody.split(oldValue).join(newFormats[index])
      }
    })
  }

  replaceDate(previous.start, current.start)
  replaceDate(previous.end, current.end)
  const previousReturn = nextBusinessDateIso(previous.end)
  const currentReturn = nextBusinessDateIso(current.end)
  if (previousReturn && currentReturn) replaceDate(previousReturn, currentReturn)

  const memoDateToken = String.raw`\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s*,?\s+\d{4}`
  const leavePeriodPattern = new RegExp(`(with effect from\\s+)${memoDateToken}(\\s+to\\s+)${memoDateToken}`, "i")
  nextBody = nextBody.replace(leavePeriodPattern, `$1${fmtLongDate(current.start)}$2${fmtLongDate(current.end)}`)
  const currentReturnDate = currentReturn ? fmtLongDate(currentReturn) : ""
  if (currentReturnDate) {
    nextBody = nextBody.replace(/(resume duty on\s+)\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s*,?\s+\d{4}/i, `$1${currentReturnDate}`)
  }
  if (Number.isFinite(current.days)) {
    nextBody = nextBody.replace(/(covers\s+)\d+(?=\s+working day\(s\))/i, `$1${current.days}`)
  }
  return nextBody
}



function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedValue(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])
  return debouncedValue
}

function renderMemoDraftTemplate(template: string, data: Record<string, string>) {
  return String(template || "")
    .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => data[key] ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function buildMemoTemplateData(req: any): Record<string, string> {
  const leaveType = String(req.leave_type_key || "annual")
  const effectiveStart = req.adjusted_start_date || req.preferred_start_date
  const effectiveEnd = req.adjusted_end_date || req.preferred_end_date
  const effectiveDays = String(req.adjusted_days || req.requested_days || 0)
  const effectiveDaysNumber = Number(req.adjusted_days || req.requested_days || 0)
  const approvedMonths = Number(req.approved_months || req.requested_months || Math.max(1, Math.round(effectiveDaysNumber / 30)))
  const entitlementDays = Number(req.entitlement_days || 0)
  const outstandingLeaveDays = Math.max(
    0,
    Number(req.outstanding_leave_days_added ?? req.outstanding_leave_days ?? 0),
  )
  const priorLeaveDays = Number(req.prior_leave_days_deducted || 0)
  const travellingDays = Number(req.travelling_days_added || 0)
  const adjustmentLines = [
    outstandingLeaveDays > 0 ? `${outstandingLeaveDays} outstanding leave day(s) added to entitlement.` : "",
    priorLeaveDays > 0 ? `Less prior leave enjoyed: ${priorLeaveDays} day(s).` : "",
    travellingDays > 0 ? `Travelling days added: ${travellingDays} day(s).` : "",
  ].filter(Boolean)

  const savedReason = String(req.adjustment_reason || "").trim()
  const normalizedReason = savedReason.toLowerCase()
  const missingAdjustmentLines = adjustmentLines.filter(
    (line) => !normalizedReason.includes(line.replace(/\.$/, "").toLowerCase()),
  )
  const adjustmentParagraph = savedReason
    ? `${[savedReason, ...missingAdjustmentLines].join(" ")}\n\n`
    : adjustmentLines.length > 0
      ? `${adjustmentLines.join(" ")}\n\n`
      : ""

  const travellingParagraph = travellingDays > 0
    ? `This approval includes ${travellingDays} travelling day(s) as part of the approved leave arrangement.\n\n`
    : ""

  const returnDateIso = nextBusinessDateIso(effectiveEnd)

  return {
    leave_type: leaveTypeLabelShort(leaveType),
    leave_type_full: leaveTypeLabelShort(leaveType).toUpperCase(),
    submitted_date: fmtLongDate(req.submitted_at || req.created_at),
    submitted_date_formal: fmtFormalDate(req.submitted_at || req.created_at),
    leave_start_date: fmtLongDate(effectiveStart),
    leave_end_date: fmtLongDate(effectiveEnd),
    leave_start_date_formal: fmtFormalDate(effectiveStart),
    leave_end_date_formal: fmtFormalDate(effectiveEnd),
    approved_days: effectiveDays,
    approved_months: String(approvedMonths),
    approved_months_text: `${approvedMonths} (${approvedMonths}) month${approvedMonths === 1 ? "" : "s"}`,
    return_to_work_date: returnDateIso ? fmtLongDate(returnDateIso) : "—",
    return_to_work_date_formal: returnDateIso ? fmtFormalDateWithWeekday(returnDateIso) : "—",
    leave_year_period: req.leave_type_key === "annual"
      ? String(req.adjusted_start_date || req.preferred_start_date || "").slice(0, 4) || String(new Date().getFullYear() + 1)
      : String(req.leave_year_period || getActiveLeaveYearPeriod()).split("/")[0],
    outstanding_leave_days: String(outstandingLeaveDays),
    travelling_days_balance_sentence: travellingDays > 0 ? ` plus ${travellingDays} travelling day(s)` : "",
    staff_name: String(req.staff_name || ""),
    employee_id: String(req.employee_id || ""),
    department_name: String(req.department_name || ""),
    rank: String(req.rank || ""),
    adjustment_paragraph: adjustmentParagraph,
    travelling_paragraph: travellingParagraph,
  }
}

function getBuiltinHrTemplateOptions(): HrTemplateOption[] {
  const commonCc = MANDATORY_LEAVE_MEMO_CC_TEXT
  return [
    {
      id: "builtin-annual-leave-approval",
      template_key: "builtin_leave_annual_approval",
      template_name: "Annual Leave Approval",
      description: "Official QCC annual leave approval wording",
      subject_template: "ANNUAL LEAVE ADVICE FOR {{leave_year_period}}",
      body_template: [
        "In accordance with COCOBOD's vacation leave policy, we wish to inform you that approval has been granted for you to proceed on your annual leave in respect of the year January to December {{leave_year_period}}.",
        "Your leave details are shown below.",
      ].join("\n\n"),
      cc_recipients: commonCc,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-casual-leave-approval",
      template_key: "builtin_leave_casual_approval",
      template_name: "Casual Leave Approval",
      description: "Based on the current QCC casual leave response style",
      subject_template: "RE: CASUAL LEAVE",
      body_template: [
        "We acknowledge receipt of your letter dated {{submitted_date_formal}} in relation to the above-mentioned subject and wish to inform you that Management has given approval for you to proceed on {{approved_days}} working day(s) casual leave with effect from {{leave_start_date_formal}} to {{leave_end_date_formal}}.",
        "You are expected to resume duty on {{return_to_work_date_formal}}.",
        "{{adjustment_paragraph}}{{travelling_paragraph}}You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: commonCc,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-part-leave-approval",
      template_key: "builtin_leave_part_leave_approval",
      template_name: "Part Leave Approval",
      description: "Official QCC part leave response style (formal letter wording)",
      subject_template: "RE: PART LEAVE",
      body_template: [
        "We acknowledge receipt of your letter dated {{submitted_date_formal}} in connection with the above-mentioned subject and wish to inform you that approval has been given for you to proceed on {{approved_days}} working days part leave with effect from {{leave_start_date_formal}} to {{leave_end_date_formal}}.",
        "You are expected to resume duty on {{return_to_work_date_formal}}.",
        "Your outstanding leave days for {{leave_year_period}} stands at {{outstanding_leave_days}} working day(s){{travelling_days_balance_sentence}}.",
        "{{adjustment_paragraph}}",
        "You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: commonCc,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-maternity-leave-approval",
      template_key: "builtin_leave_maternity_approval",
      template_name: "Maternity Leave Approval",
      description: "Based on the current QCC maternity leave response style",
      subject_template: "RE: MATERNITY LEAVE",
      body_template: [
        "We refer to the maternity leave certificate / supporting medical recommendation received in relation to the above subject and wish to inform you that, in accordance with company policy, Management has approved your maternity leave with effect from {{leave_start_date}} to {{leave_end_date}}.",
        "The approved period covers {{approved_days}} day(s). You are expected to resume duty on {{return_to_work_date}}.",
        "{{adjustment_paragraph}}{{travelling_paragraph}}You will be entitled to one (1) hour off duty upon resumption until your child attains one (1) year, subject to company policy.",
        "We congratulate you on the delivery of your baby.",
        "You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: commonCc,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-leave-of-absence-approval",
      template_key: "builtin_leave_leave_of_absence_approval",
      template_name: "Leave of Absence Approval",
      description: "Official QCC Leave of Absence approval wording (formal letter style)",
      subject_template: "RE: LEAVE OF ABSENCE",
      body_template: [
        "We acknowledge receipt of your letter dated {{submitted_date}} on the above subject and wish to inform you that Management has approved your request for {{approved_months_text}} Leave of Absence effective {{leave_start_date}}.",
        "Leave Period: {{leave_start_date}} to {{leave_end_date}}.",
        "Please note that the period of leave of absence shall not count towards your length of service and placement upon resumption shall depend on the availability of vacancy at the time.",
        "You are advised to notify Management at least one (1) month prior to your resumption of duty for further action.",
        "By copy of this letter, the Accounts Manager is advised to take note and delete your name from the payroll till otherwise advised.",
        "{{adjustment_paragraph}}You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: `${commonCc}\nAccounts Manager`,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-sick-leave-approval",
      template_key: "builtin_leave_sick_approval",
      template_name: "Sick Leave Approval",
      description: "Professional sick leave approval wording",
      subject_template: "RE: SICK LEAVE",
      body_template: [
        "We refer to your sick leave application dated {{submitted_date}} in respect of the above subject and wish to inform you that Management has approved your sick leave with effect from {{leave_start_date}} to {{leave_end_date}}.",
        "The approved period covers {{approved_days}} day(s). You are expected to resume duty on {{return_to_work_date}}.",
        "Management wishes you a speedy recovery. Kindly ensure that your medical certificate and related documents are regularised with Human Resources.",
        "You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: commonCc,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-paternity-leave-approval",
      template_key: "builtin_leave_paternity_approval",
      template_name: "Paternity Leave Approval",
      description: "Professional paternity leave approval wording",
      subject_template: "RE: PATERNITY LEAVE",
      body_template: [
        "We refer to your application dated {{submitted_date}} in relation to the above subject and wish to inform you that Management has approved your paternity leave with effect from {{leave_start_date}} to {{leave_end_date}}.",
        "The approved period covers {{approved_days}} day(s). You are expected to resume duty on {{return_to_work_date}}.",
        "Management extends its congratulations to you and your family.",
        "You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: commonCc,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-study-leave-approval",
      template_key: "builtin_leave_study_approval",
      template_name: "Study Leave Approval",
      description: "Professional study leave approval wording",
      subject_template: "RE: STUDY LEAVE",
      body_template: [
        "We refer to your application dated {{submitted_date}} in relation to the above subject and wish to inform you that Management has approved your study leave with effect from {{leave_start_date}} to {{leave_end_date}}.",
        "The approved period covers {{approved_days}} day(s). You are expected to resume duty on {{return_to_work_date}}.",
        "Please ensure that all official duties are properly handed over and that your progress report is submitted to Human Resources after the study period where applicable.",
        "You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: commonCc,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-compassionate-leave-approval",
      template_key: "builtin_leave_compassionate_approval",
      template_name: "Compassionate Leave Approval",
      description: "Professional compassionate leave approval wording",
      subject_template: "RE: COMPASSIONATE LEAVE",
      body_template: [
        "We acknowledge receipt of your application dated {{submitted_date}} in relation to the above subject and wish to inform you that Management has approved your compassionate leave with effect from {{leave_start_date}} to {{leave_end_date}}.",
        "The approved period covers {{approved_days}} day(s). You are expected to resume duty on {{return_to_work_date}}.",
        "Management extends its sympathies to you and your family.",
        "You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: commonCc,
      is_active: true,
      category: "builtin",
    },
    {
      id: "builtin-no-pay-leave-approval",
      template_key: "builtin_leave_no_pay_approval",
      template_name: "Leave Without Pay Approval",
      description: "Professional leave without pay approval wording",
      subject_template: "RE: LEAVE WITHOUT PAY",
      body_template: [
        "We refer to your application dated {{submitted_date}} in relation to the above subject and wish to inform you that Management has approved your leave without pay with effect from {{leave_start_date}} to {{leave_end_date}}.",
        "The approved period covers {{approved_days}} day(s). You are expected to resume duty on {{return_to_work_date}}.",
        "Please note that this leave is approved without pay for the entire approved period.",
        "You can count on our co-operation.",
      ].join("\n\n"),
      cc_recipients: `${commonCc}\nAccounts Manager`,
      is_active: true,
      category: "builtin",
    },
  ]
}

function getDefaultMemoTemplateKey(leaveTypeKey: string) {
  return `builtin_leave_${String(leaveTypeKey || "annual")}_approval`
}

function renderTemplateForRequest(template: Pick<HrTemplateOption, "subject_template" | "body_template" | "cc_recipients">, req: any) {
  const data = buildMemoTemplateData(req)
  return {
    subject: renderMemoDraftTemplate(template.subject_template || "", data),
    body: renderMemoDraftTemplate(template.body_template || "", data),
    cc: renderMemoDraftTemplate(template.cc_recipients || "", data),
  }
}

function buildMemoTemplate(req: any): { subject: string; body: string; cc: string; templateKey: string } {
  const leaveType = String(req.leave_type_key || "annual")
  const fallbackTemplate = getBuiltinHrTemplateOptions().find((template) => template.template_key === getDefaultMemoTemplateKey(leaveType))
    || getBuiltinHrTemplateOptions()[0]
  const rendered = renderTemplateForRequest(fallbackTemplate, req)
  return {
    ...rendered,
    templateKey: fallbackTemplate.template_key,
  }
}
// ────────────────────────────────────────────────���───────────────────────────

function getCurrentMonthRange() {
  const now = new Date()
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0))
  return { start: toIsoDate(start), end: toIsoDate(end) }
}

function downloadLeaveAnalyticsCsv(rows: LeaveAnalyticsRecord[], fileName: string) {
  const headers = [
    "Staff Name",
    "Employee ID",
    "Rank",
    "Leave Type",
    "Start Date",
    "End Date",
    "Days",
    "Location",
    "Department",
    "Submitted At",
  ]

  const body = rows.map((row) => [
    row.staff_name,
    row.employee_id || "",
    row.rank || "",
    leaveTypeLabelShort(row.leave_type_key),
    row.start_date,
    row.end_date,
    String(row.days || 0),
    row.location_name || "",
    row.department_name || "",
    row.submitted_at ? fmtDate(row.submitted_at) : "",
  ])

  const csv = [headers, ...body]
    .map((line) => line.map((cell) => `"${String(cell).replaceAll("\"", "\"\"")}"`).join(","))
    .join("\n")

  const blob = new Blob([csv], { type: "text/csv" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

async function downloadLeaveRequestsExcel(rows: any[], fileName: string, sheetName = "Leave Requests") {
  const XLSX = await import("xlsx")
  const body = rows.map((r: any) => {
    const req = r?.leave_plan_request || r
    const user = r?.user || req?.user
    return {
      "Staff Name": [user?.first_name, user?.last_name].filter(Boolean).join(" ") || String(r?.staff_name || req?.staff_name || ""),
      "Employee ID": String(user?.employee_id || req?.employee_id || ""),
      Rank: String(
        r?.rank ||
        r?.position ||
        user?.rank ||
        user?.position ||
        user?.job_title ||
        user?.jobTitle ||
        req?.rank ||
        req?.position ||
        req?.job_title ||
        req?.jobTitle ||
        "",
      ),
      Department: String(user?.departments?.name || user?.department_name || req?.department_name || ""),
      Location: String(user?.geofence_locations?.name || user?.location_name || req?.location_name || ""),
      "Leave Type": leaveTypeLabelShort(String(req?.leave_type_key || "")),
      "Start Date": String(req?.adjusted_start_date || req?.preferred_start_date || ""),
      "End Date": String(req?.adjusted_end_date || req?.preferred_end_date || ""),
      Days: Number(req?.adjusted_days || req?.requested_days || 0),
      Status: getStatusLabel(String(req?.status || ""), Boolean(req?.memo_reference_locked)),
      "Review Decision": r?.leave_plan_request ? String(r?.decision || "") : "",
      "Reviewer Note": r?.leave_plan_request ? String(r?.recommendation || "") : "",
      "Memo Reference": String(req?.memo_reference || req?.reference_number || ""),
      "Submitted At": req?.submitted_at ? fmtDate(req.submitted_at) : req?.created_at ? fmtDate(req.created_at) : "",
    }
  })
  const columns = ["Staff Name", "Employee ID", "Rank", "Department", "Location", "Leave Type", "Start Date", "End Date", "Days", "Status", "Review Decision", "Reviewer Note", "Memo Reference", "Submitted At"]
  const worksheet = XLSX.utils.json_to_sheet(body, { header: columns })
  worksheet["!cols"] = columns.map((col) => ({ wch: Math.min(40, Math.max(col.length + 2, ...body.map((row: any) => String(row[col] ?? "").length + 2))) }))
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName.slice(0, 31))
  XLSX.writeFile(workbook, fileName)
}

async function downloadLeaveAnalyticsPdf(rows: LeaveAnalyticsRecord[], fileName: string, title: string) {
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ])
  const autoTable = autoTableMod.default
  const doc = new jsPDF({ orientation: "landscape" })

  doc.setFontSize(14)
  doc.text(title, 14, 15)

  autoTable(doc, {
    startY: 22,
    head: [["Staff Name", "Employee ID", "Leave Type", "Start", "End", "Days", "Location"]],
    body: rows.map((row) => [
      row.staff_name,
      row.employee_id || "",
      leaveTypeLabelShort(row.leave_type_key),
      row.start_date,
      row.end_date,
      String(row.days || 0),
      row.location_name || row.department_name || "",
    ]),
    styles: { fontSize: 8 },
    headStyles: { fillColor: [10, 122, 117] },
  })

  doc.save(fileName)
}

// ─── Stage Progress Indicator ────────────────────────────────────────────────
function WorkflowStages({ status }: { status: string }) {
  const isRegional = status.startsWith("pending_regional_") || status === "regional_hr_office_review" || status === "regional_hr_approved"
  const stages = isRegional
    ? [
        { label: "Submitted", Icon: Send },
        { label: "Regional HR Office Review", Icon: ClipboardList },
        { label: "Regional Manager Approval", Icon: UserCheck },
      ]
    : [
        { label: "Submitted", Icon: Send },
        { label: "HOD Review", Icon: UserCheck },
        { label: "HR Leave Office", Icon: ClipboardList },
        { label: "HR Approval", Icon: ShieldCheck },
      ]
  const rejected = status === "hod_rejected" || status === "manager_rejected"
  const hrRejected = status === "hr_rejected"
  const stageIndex = isRegional
    ? status === "approved" ? 4
      : status === "pending_hr_leave_processing" || status === "pending_hr_records_reference" ? 3
      : status === "pending_regional_hr_office_review" || status === "pending_regional_hr_review" || status === "pending_regional_manager_approval" ? 2
      : 1
    : status === "hr_approved" ? 4
      : hrRejected || status === "hr_office_forwarded" || status === "pending_hr_leave_processing" ? 3
      : status === "hod_approved" || status === "manager_confirmed" ? 2
      : 1

  return (
    <div className="flex items-center w-full py-2">
      {stages.map(({ label, Icon }, i) => {
        const step = i + 1
        const done = step < stageIndex
        const active = step === stageIndex
        const stepRejected = rejected && step === 2
        return (
          <div key={label} className="flex items-center flex-1 min-w-0">
            <div className="flex flex-col items-center flex-shrink-0">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center border-2 transition-all ${
                stepRejected ? "bg-red-500 border-red-500 text-white"
                : done ? "bg-emerald-500 border-emerald-500 text-white"
                : active ? "bg-green-700 border-green-700 text-white ring-4 ring-green-200"
                : "bg-white border-slate-300 text-slate-400"
              }`}>
                {stepRejected ? <XCircle className="w-4 h-4" />
                : done ? <CheckCircle2 className="w-4 h-4" />
                : <Icon className="w-4 h-4" />}
              </div>
              <span className={`text-[10px] mt-1 font-medium whitespace-nowrap ${
                stepRejected ? "text-red-600"
                : done ? "text-emerald-600"
                : active ? "text-green-800 font-semibold"
                : "text-slate-400"
              }`}>{label}</span>
            </div>
            {i < stages.length - 1 && (
              <div className={`h-0.5 flex-1 mx-1 ${done ? "bg-emerald-400" : "bg-slate-200"}`} />
            )}
          </div>
        )
      })}
    </div>
  )
}

// ─── InfoPill ───────────────────────────────────────────────────────������────���───
function InfoPill({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded-lg p-2 text-center border ${highlight ? "bg-green-50 border-green-200" : "bg-slate-50 border-slate-200"}`}>
      <p className="text-[10px] uppercase font-medium text-slate-500">{label}</p>
      <p className={`text-sm font-bold ${highlight ? "text-green-800" : "text-slate-800"}`}>{value}</p>
    </div>
  )
}

function StaffHistoryPanel({
  history,
  currentRequestId,
}: {
  history: any[]
  currentRequestId?: string
}) {
  const rows = (history || []).filter((item: any) => String(item?.id || "") !== String(currentRequestId || "")).slice(0, 5)
  if (rows.length === 0) return null

  return (
    <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50/60 p-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-violet-900">Staff Leave History</p>
      <div className="mt-2 space-y-2">
        {rows.map((entry: any) => {
          const status = String(entry?.status || "")
          const start = String(entry?.adjusted_start_date || entry?.preferred_start_date || "")
          const end = String(entry?.adjusted_end_date || entry?.preferred_end_date || "")
          const days = Number(entry?.adjusted_days || entry?.requested_days || 0)
          const leaveType = leaveTypeLabelShort(String(entry?.leave_type_key || "annual"))
          return (
            <div key={String(entry?.id || `${start}-${end}-${status}`)} className="rounded border border-violet-100 bg-white px-2 py-1.5">
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs text-slate-700">
                  {leaveType} · {fmtDate(start)} to {fmtDate(end)} · {days} day(s)
                </p>
                <Badge className={`text-[10px] border ${getStatusColor(status)}`}>{getStatusLabel(status)}</Badge>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function ScientificMetricCard({
  label,
  value,
  hint,
  accent,
  icon,
}: {
  label: string
  value: string | number
  hint: string
  accent: string
  icon: ReactNode
}) {
  return (
    <div className={`rounded-2xl border bg-white/95 p-4 shadow-sm ${accent}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-slate-500">{label}</p>
          <p className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">{value}</p>
          <p className="mt-1 text-xs text-slate-500">{hint}</p>
        </div>
        <div className="rounded-2xl border border-white/70 bg-white p-3 text-slate-700 shadow-sm">
          {icon}
        </div>
      </div>
    </div>
  )
}

function ScientificBarChart({
  title,
  rows,
  valueKey,
  colorClass,
  emptyMessage,
  formatter,
}: {
  title: string
  rows: any[]
  valueKey: string
  colorClass: string
  emptyMessage: string
  formatter?: (row: any) => string
}) {
  const maxValue = rows.reduce((max, row) => Math.max(max, Number(row?.[valueKey] || 0)), 0)
  return (
    <Card className="border border-slate-200 bg-white shadow-sm">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm text-slate-900">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-slate-500">{emptyMessage}</p>
        ) : (
          <div className="space-y-3">
            {rows.map((row, index) => {
              const value = Number(row?.[valueKey] || 0)
              const width = maxValue > 0 ? Math.max(8, Math.round((value / maxValue) * 100)) : 0
              return (
                <div key={`${title}-${index}`} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-700">{formatter ? formatter(row) : String(row?.name || row?.status || row?.leave_type_key || "Item")}</span>
                    <span className="text-slate-500">{value}</span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
                    <div className={`h-full rounded-full ${colorClass}`} style={{ width: `${width}%` }} />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function CurrentLeaveRoster({ rows }: { rows: any[] }) {
  return (
    <Card className="border border-slate-200 bg-white shadow-sm">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm text-slate-900">Currently On Leave</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-slate-500">No staff are currently on approved leave.</p>
        ) : (
          <div className="space-y-3">
            {rows.map((row: any) => (
              <div key={String(row?.id || row?.employee_id || row?.staff_name)} className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{row?.staff_name || "Staff"}</p>
                    <p className="text-xs text-slate-500">{row?.employee_id || "No ID"} · {leaveTypeLabelShort(String(row?.leave_type_key || "annual"))}</p>
                  </div>
                  <Badge className="border border-emerald-200 bg-emerald-50 text-emerald-700">{row?.days || 0}d</Badge>
                </div>
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-600">
                  <span>{fmtDate(row?.start_date)} to {fmtDate(row?.end_date)}</span>
                  <span>•</span>
                  <span>{row?.location_name || "Unassigned Location"}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

const EMPTY_HR_ANALYTICS = {
  totals: {
    outstanding_requests: 0,
    approved_total: 0,
    staff_on_leave_now: 0,
    staff_yet_to_enjoy: 0,
    staff_completed_leave: 0,
    completed_leave_requests: 0,
    unique_staff_in_range: 0,
  },
  outstanding_by_status: [],
  leave_type_breakdown: [],
  location_ranking: [],
  current_leave_roster: [],
  daily_leave_counts: [],
  monthly_leave_counts: [],
  records: [],
}
function DateChangeNotice({ req }: { req: any }) {
  const { toast } = useToast()
  const [localStatus, setLocalStatus] = useState<string | null>(null)
  const [showConcern, setShowConcern] = useState(false)
  const [note, setNote] = useState("")
  const [saving, setSaving] = useState(false)
  const status = localStatus || String(req.date_change_ack_status || "")
  if (!status) return null

  const respond = async (response: "acknowledged" | "concern") => {
    setSaving(true)
    try {
      const res = await fetch("/api/leave/planning/date-change-ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leave_plan_request_id: req.id, response, note }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || "Could not save your response")
      setLocalStatus(response)
      setShowConcern(false)
      toast({ title: response === "acknowledged" ? "Thanks, confirmed" : "Concern sent to your supervisor" })
    } catch (e) {
      toast({ title: "Could not save", description: e instanceof Error ? e.message : "Try again", variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Alert className="mt-3 border-amber-300 bg-amber-50 py-3">
      <AlertCircle className="h-4 w-4 text-amber-600" />
      <AlertDescription className="ml-1 space-y-2 text-xs text-amber-900">
        <p>
          <strong>Dates changed by {req.date_change_by_role || "your supervisor"}.</strong>{" "}
          {req.date_change_original_start && req.date_change_original_end && (
            <>You asked for {fmtDate(req.date_change_original_start)} to {fmtDate(req.date_change_original_end)}. </>
          )}
          The new dates stand.
          {req.adjustment_reason ? <> Reason: {req.adjustment_reason}</> : null}
        </p>
        {status === "pending" && (
          <>
            {showConcern ? (
              <div className="space-y-2">
                <Textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  placeholder="Briefly tell your supervisor your concern"
                  className="bg-white text-xs"
                />
                <div className="flex gap-2">
                  <Button size="sm" disabled={saving} onClick={() => respond("concern")}>Send concern</Button>
                  <Button size="sm" variant="ghost" disabled={saving} onClick={() => setShowConcern(false)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button size="sm" disabled={saving} onClick={() => respond("acknowledged")}>I am okay with these dates</Button>
                <Button size="sm" variant="outline" disabled={saving} onClick={() => setShowConcern(true)}>I have a concern</Button>
              </div>
            )}
          </>
        )}
        {status === "acknowledged" && <p className="font-medium text-emerald-700">You confirmed these dates.</p>}
        {status === "concern" && <p className="font-medium">Your concern was sent. The supervisor dates still apply.</p>}
      </AlertDescription>
    </Alert>
  )
}

// ─── Leave Request Card ───��───────────────────────────────────────────���───────
function LeaveRequestCard({ req, onEdit, onDelete, onViewMemo, canEdit }: {
  req: any; onEdit?: () => void; onDelete?: () => void; onViewMemo?: () => void; canEdit: boolean
}) {
  const effectiveStart = req.adjusted_start_date || req.preferred_start_date
  const effectiveEnd = req.adjusted_end_date || req.preferred_end_date
  const effectiveDays = req.adjusted_days || req.requested_days
  const isRegionalAnnual = ["regional", "regional_hr"].includes(String(req.workflow_route || "").toLowerCase())
    && ["annual", "annual_leave"].includes(String(req.leave_type_key || req.leave_type || "").toLowerCase())
  const hasRegionalReference = Boolean(getSavedRegionalReference(req))
  return (
    <Card className="border border-slate-200 shadow-sm hover:shadow-md transition-shadow">
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <p className="font-semibold text-slate-800 text-sm">
              {leaveTypeLabelShort(req.leave_type_key)} — {req.leave_type_key === "annual" ? String(new Date().getFullYear() + 1) : String(req.leave_year_period || getActiveLeaveYearPeriod()).split("/")[0]}
            </p>
  <p className="text-xs text-slate-500 mt-0.5">
  {fmtDate(effectiveStart)} → {fmtDate(effectiveEnd)}
  <span className="ml-2 font-medium text-slate-700">{effectiveDays} day(s)</span>
  </p>
  <p className="text-xs text-slate-500 mt-1">
  <span className="font-medium text-slate-700">Submitted for audit:</span>{" "}
  {req.submitted_at ? new Date(req.submitted_at).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "Not available"}
  </p>
          </div>
          <Badge className={`text-xs border ${getStatusColor(req.status)} shrink-0`}>
            {getStatusLabel(req.status, Boolean(req.memo_reference_locked))}
          </Badge>
        </div>
        <WorkflowStages status={req.status} />
        <DateChangeNotice req={req} />
        {req.adjustment_reason && !req.date_change_ack_status && (
          <Alert className="mt-3 py-2 border-blue-200 bg-blue-50">
            <AlertCircle className="h-3 w-3 text-blue-600" />
            <AlertDescription className="text-xs text-blue-800 ml-1">
              <strong>HR Office adjustment:</strong> {req.adjustment_reason}
              {req.adjusted_days && req.original_requested_days && req.adjusted_days !== req.original_requested_days && (
                <span className="ml-1">({req.original_requested_days}d → {req.adjusted_days}d)</span>
              )}
            </AlertDescription>
          </Alert>
        )}
        {req.manager_recommendation && (
          <p className="text-xs text-slate-600 mt-2 bg-slate-50 p-2 rounded border border-slate-200">
            <strong>HOD note:</strong> {req.manager_recommendation}
          </p>
        )}
        {req.memo_subject && req.memo_body && req.status !== "hr_approved" && (
          <div className="mt-2 rounded border border-emerald-200 bg-emerald-50 p-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">Auto Memo Reference</p>
            <p className="mt-1 text-xs font-medium text-emerald-900">{String(req.memo_subject)}</p>
            <p className="mt-1 text-xs text-emerald-800 line-clamp-4">{String(req.memo_body)}</p>
          </div>
        )}
        {req.hr_approval_note && (
          <p className="text-xs text-slate-600 mt-2 bg-slate-50 p-2 rounded border border-slate-200">
            <strong>HR note:</strong> {req.hr_approval_note}
          </p>
        )}
        {/* Approver Information */}
        {(req.hod_approver_name || req.hr_office_reviewer_name || req.hr_approver_name) && (
          <div className="mt-3 p-2 bg-slate-50 rounded border border-slate-200 space-y-1">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Approval Trail</p>
            {req.hod_approver_name && (
              <p className="text-xs text-slate-700">
                <span className="font-medium">HOD:</span> {req.hod_approver_name}
                {req.hod_approved_at && <span className="text-slate-500 ml-1">({fmtDate(req.hod_approved_at)})</span>}
              </p>
            )}
            {req.hr_office_reviewer_name && (
              <p className="text-xs text-slate-700">
                <span className="font-medium">HR Office:</span> {req.hr_office_reviewer_name}
                {req.hr_office_reviewed_at && <span className="text-slate-500 ml-1">({fmtDate(req.hr_office_reviewed_at)})</span>}
              </p>
            )}
            {req.hr_approver_name && (
              <p className="text-xs text-slate-700">
                <span className="font-medium">HR Executive:</span> {req.hr_approver_name}
                {req.hr_approved_at && <span className="text-slate-500 ml-1">({fmtDate(req.hr_approved_at)})</span>}
              </p>
            )}
          </div>
        )}
        <div className="flex gap-2 mt-3 justify-end flex-wrap">
          {((req.status === "hr_approved" && req.memo_token) || ["approved", "regional_manager_approved"].includes(String(req.status || "").toLowerCase())) && (!isRegionalAnnual || hasRegionalReference) && onViewMemo && (
            <Button size="sm" variant="outline"
              className="h-7 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50"
              onClick={onViewMemo}>
              <Download className="w-3 h-3 mr-1" /> Download Memo
            </Button>
          )}
          {req.status === "hod_changes_requested" && !req.hr_office_forwarded && onEdit && (
            <>
              <Button size="sm" variant="outline"
                className="h-7 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                onClick={onEdit}>
                <CheckCircle2 className="w-3 h-3 mr-1" /> Accept Changes
              </Button>
              <Button size="sm" variant="outline"
                className="h-7 text-xs border-orange-300 text-orange-700 hover:bg-orange-50"
                onClick={onEdit}>
                Counter-Offer
              </Button>
            </>
          )}
          {canEdit && req.status !== "hod_changes_requested" && onEdit && (
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onEdit}>
              <Pencil className="w-3 h-3 mr-1" /> Edit
            </Button>
          )}
          {canEdit && onDelete && (
            <Button size="sm" variant="outline"
              className="h-7 text-xs border-red-200 text-red-600 hover:bg-red-50"
              onClick={onDelete}>
              <Trash2 className="w-3 h-3 mr-1" /> Withdraw
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

function HrExecRejectForm({
  requestId, requestType, submitting, onSubmit, onCancel,
}: {
  requestId: string
  requestType: "deferment" | "recall"
  submitting: boolean
  onSubmit: (reason: string) => void
  onCancel: () => void
}) {
  const [reason, setReason] = useState("")
  return (
    <div className="mt-2 space-y-2 border-t pt-2">
      <Label className="text-xs font-semibold">Rejection Reason (required)</Label>
      <Textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={`Reason for rejecting this ${requestType} request…`}
        rows={2}
        className="resize-none text-sm"
      />
      <div className="flex gap-2">
        <Button size="sm" variant="outline"
          className="border-red-300 text-red-700 hover:bg-red-50 h-7 text-xs"
          disabled={submitting || !reason.trim()}
          onClick={() => onSubmit(reason)}>
          {submitting ? "Processing…" : "Confirm Reject"}
        </Button>
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

// ─── Main Component ──────────���───────────────────�����������───────────────────────────�����
// SINGLE SOURCE OF TRUTH for the annual leave End Date shown/saved anywhere in the
// HR Office review panel. Uses the exact same formula as the printed memo
// (lib/annual-leave-calculator): granted = entitlement - enjoyed + outstanding + travel,
// then End Date = Start Date + granted working days (weekends skipped).
// Never let HR Office type the End Date by hand for annual leave -- that manual-entry
// path is what previously produced End Dates (and day totals) that disagreed with the
// printed memo and with the manually signed COCOBOD leave-advice worksheet.
function computeAnnualAdjustedEndDate(
  startDate: string,
  entitlementDays: number,
  daysAlreadyEnjoyed: number,
  outstandingDays: number,
  travellingDays: number,
  holidayDates: string[] = [],
): { endDateIso: string; grantedDays: number; publicHolidayDays: number } {
  if (!startDate) return { endDateIso: "", grantedDays: 0, publicHolidayDays: 0 }
  const breakdown = calculateAnnualLeaveMemoBreakdown({
    baseEntitlementDays: entitlementDays,
    daysAlreadyEnjoyed,
    outstandingDays,
    travellingDays,
  })
  const dates = calculateAnnualLeaveMemoDates({
    startDate,
    entitlementDays: breakdown.baseEntitlementDays + breakdown.outstandingDays,
    grantedDays: breakdown.grantedDays,
    travellingDays: breakdown.travellingDays,
    holidayDates,
  })
  return {
    endDateIso: dates.endDate.toISOString().slice(0, 10),
    grantedDays: dates.grantedDays,
    publicHolidayDays: dates.publicHolidayDays,
  }
}

export function LeavePlanningClient({ profile, annualEntitlement = { annualLeaveDays: 0, travelDays: 0, totalEntitlement: 0, tierLabel: "Not configured" }, initialHolidays = [], initialActiveTab }: LeavePlanningClientProps) {
  const { toast } = useToast()
  const normalizedRole = String(profile.role || "").toLowerCase().trim().replace(/[-\s]+/g, "_")

  const isStaff = isStaffRole(normalizedRole)
  const isHod = (isHodRole(normalizedRole) || profile.isAssignedHod === true) && !isHrLeaveOfficeRole(normalizedRole)
  const isRegionalHr = ["regional_hr", "regional_hr_officer", "regional_hr_office", "regional_hr_leave_office", "regional_leave_office"].includes(normalizedRole) || (normalizedRole.includes("regional") && normalizedRole.includes("hr"))
  const isRegionalManager = ["regional_manager", "regional_manager_officer"].includes(normalizedRole)
  const isHrOffice = isHrLeaveOfficeRole(normalizedRole) || isRegionalHr
  const isHrApprover = isHrApproverRole(normalizedRole, profile.departmentName, profile.departmentCode) && !isHrOffice
  const isAdmin = ["admin", "administrator"].includes(normalizedRole)
  const isDistrictOfficer = normalizedRole === "district_officer"
  const canViewLeaveAnalytics = isHrApprover || isHrOffice || isAdmin
  const isNationwideAnnualLeaveViewer = ["hr_leave_office", "hr_office", "leave_loan_officer", "loan_officer", "hr_loan_office"].includes(normalizedRole)
  const canSeeAllRequests = isHrApprover || isHrOffice || isAdmin || isDistrictOfficer || isNationwideAnnualLeaveViewer
  const canManageLeaveTypePolicy = isHrOffice || isAdmin
  const { data: permanentCcSettings, error: permanentCcSettingsError, mutate: mutatePermanentCcSettings } = useSWR<LeaveMemoCcSettingsResponse>(
    "/api/leave/memo-cc-settings",
    fetchLeaveMemoCcSettings,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const permanentCcRecipients = Array.isArray(permanentCcSettings?.permanentCc)
    ? permanentCcSettings.permanentCc
    : MANDATORY_LEAVE_MEMO_CC
  const canEditPermanentCc = (isHrOffice || isAdmin) && Boolean(permanentCcSettings) && !permanentCcSettingsError
  const isLoanOffice = [
    "loan_officer",
    "loan_office",
    "hr_loan_office",
    "leave_loan_officer",
    "accounts_loan_office",
  ].includes(normalizedRole)
  const todayIsoDate = useMemo(() => toIsoDate(new Date()), [])
  const annualPlanningYear = useMemo(() => new Date().getFullYear() + 1, [])
  const annualPlanningYearStart = `${annualPlanningYear}-01-01`
  const annualPlanningYearEnd = `${annualPlanningYear}-12-31`
  const activeLeaveYearPeriod = useMemo(() => getActiveLeaveYearPeriod(), [])
  const canBackdateLeaveApplication = isHrOffice || ["regional_hr_leave_office", "regional_leave_office"].includes(normalizedRole)
  // Every authenticated role may submit a leave request. Role and location
  // continue to control the downstream review route and reviewer permissions.
  const canSelfApply = true // Regional HR Office users retain the Apply for Leave action

  // ── Data ────────────────────────────────────────────────────────────
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<any>(null)
  const [activeTab, setActiveTab] = useState(initialActiveTab || (isRegionalManager ? "hod-review" : "my-leaves"))
  const [hrOfficeShowArchived, setHrOfficeShowArchived] = useState(false)
  const [hrOfficePageSize, setHrOfficePageSize] = useState(100)
  const [isArchivingAllLeaves, setIsArchivingAllLeaves] = useState(false)
  const [hrOfficePage, setHrOfficePage] = useState(1)
  const [hrOfficeSearch, setHrOfficeSearch] = useState("")
  const [hrOfficeStatusFilter, setHrOfficeStatusFilter] = useState("all")
  const [hrOfficeAnnualMonthFilter, setHrOfficeAnnualMonthFilter] = useState("all")
  const [hrOfficeSortBy, setHrOfficeSortBy] = useState("priority")
  const [hrOfficeTab, setHrOfficeTab] = useState("operations")
  const [hrOfficeAutoRefresh, setHrOfficeAutoRefresh] = useState(true)
  const [hrOfficeLastRefresh, setHrOfficeLastRefresh] = useState<string | null>(null)
  const [regionalForwardedMonthFilter, setRegionalForwardedMonthFilter] = useState("all")
  const [regionalForwardedSearch, setRegionalForwardedSearch] = useState("")
  const [regionalForwardedPage, setRegionalForwardedPage] = useState(1)
  const [regionalForwardedEditingId, setRegionalForwardedEditingId] = useState<string | null>(null)
  const [regionalReferenceEditingId, setRegionalReferenceEditingId] = useState<string | null>(null)
  const [regionalReferenceValue, setRegionalReferenceValue] = useState("")
  const [regionalReferenceReason, setRegionalReferenceReason] = useState("")
  const [regionalThroughEditingId, setRegionalThroughEditingId] = useState<string | null>(null)
  const [regionalThroughReason, setRegionalThroughReason] = useState("")
  const [hrOfficeControlsExpanded, setHrOfficeControlsExpanded] = useState(false)
  const [allRequestsSearch, setAllRequestsSearch] = useState("")
  const [allRequestsStatusFilter, setAllRequestsStatusFilter] = useState("all")
  const [allRequestsLocationFilter, setAllRequestsLocationFilter] = useState("all")
  const [allRequestsDeptFilter, setAllRequestsDeptFilter] = useState("all")
  const [allRequestsAnnualMonthFilter, setAllRequestsAnnualMonthFilter] = useState("01")
  const [allRequestsYearFilter, setAllRequestsYearFilter] = useState("active")
  const [allRequestsPage, setAllRequestsPage] = useState(1)
  const [adminDeleteRequest, setAdminDeleteRequest] = useState<any>(null)
  const [adminDeleteReason, setAdminDeleteReason] = useState("")
  const [adminDeleteSubmitting, setAdminDeleteSubmitting] = useState(false)
  const allRequestsPageSize = 25
  const debouncedAllRequestsSearch = useDebouncedValue(allRequestsSearch, 300)
  const adminAllRequestsUrl = isAdmin && activeTab === "all-requests"
    ? (() => {
        const params = new URLSearchParams({
          view: "admin-planning",
          month: allRequestsYearFilter === "all" ? "all" : allRequestsAnnualMonthFilter,
          leave_year_period: allRequestsYearFilter === "all" ? "all" : String(annualPlanningYear),
          search: debouncedAllRequestsSearch,
          status: allRequestsStatusFilter,
          department: allRequestsDeptFilter,
          location: allRequestsLocationFilter,
          page: String(allRequestsPage),
          page_size: String(allRequestsPageSize),
        })
        return `/api/leave/all-requests?${params.toString()}`
      })()
    : null
  const { data: adminAllRequestsData, error: adminAllRequestsError, isLoading: adminAllRequestsLoading, mutate: mutateAdminAllRequests } = useSWR(
    adminAllRequestsUrl,
    async (url: string) => {
      const response = await fetch(url, { cache: "no-store" })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Unable to load All Requests")
      return result
    },
    { keepPreviousData: true, revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const allRequestsSource: any[] = useMemo(() => {
    if (isAdmin) return adminAllRequestsData?.requests || []
    return (isHrOffice || isNationwideAnnualLeaveViewer)
      ? (data?.allRequests || data?.requests || [])
      : (data?.requests || [])
  }, [adminAllRequestsData, data, isAdmin, isHrOffice, isNationwideAnnualLeaveViewer])
  const regionalForwardedRequests: any[] = useMemo(() => {
    if (!isRegionalHr) return []
    return allRequestsSource
      .filter((request: any) => {
        const type = String(request?.leave_type_key || "").toLowerCase()
        return ["annual", "annual_leave"].includes(type)
          && request?.is_archived !== true
          && isRegionalManagerForwardedRequest(request)
      })
      .sort((left: any, right: any) => {
        const leftStart = String(left?.adjusted_start_date || left?.preferred_start_date || "")
        const rightStart = String(right?.adjusted_start_date || right?.preferred_start_date || "")
        return leftStart.localeCompare(rightStart)
      })
  }, [allRequestsSource, isRegionalHr])
  const [hodLocationFilter, setHodLocationFilter] = useState("all")
  const [hodDeptFilter, setHodDeptFilter] = useState("all")
  const [hodReviewView, setHodReviewView] = useState<"requests" | "ready" | "approved" | "missing-reference" | "yet-to-apply">(() => isRegionalManager ? "ready" : "requests")
  const [regionalManagerAnnualMonthFilter, setRegionalManagerAnnualMonthFilter] = useState("all")
  const [regionalManagerAnnualSearch, setRegionalManagerAnnualSearch] = useState("")
  const [regionalManagerReadyPage, setRegionalManagerReadyPage] = useState(1)
  const [regionalManagerApprovedPage, setRegionalManagerApprovedPage] = useState(1)
  const [regionalManagerMissingReferencePage, setRegionalManagerMissingReferencePage] = useState(1)
  const [regionalManagerDisapprovalReview, setRegionalManagerDisapprovalReview] = useState<any>(null)
  const [regionalManagerDisapprovalReason, setRegionalManagerDisapprovalReason] = useState("")
  const [regionalManagerDisapprovalSubmitting, setRegionalManagerDisapprovalSubmitting] = useState(false)
  const [regionalManagerMemoReview, setRegionalManagerMemoReview] = useState<any>(null)
  const [regionalManagerMemoBase, setRegionalManagerMemoBase] = useState({ subject: "", body: "", cc: "" })
  const [regionalManagerMemoSubject, setRegionalManagerMemoSubject] = useState("")
  const [regionalManagerMemoBody, setRegionalManagerMemoBody] = useState("")
  const [regionalManagerMemoCc, setRegionalManagerMemoCc] = useState("")
  const [regionalManagerMemoTable, setRegionalManagerMemoTable] = useState({ entitledDays: "", grantedDays: "", startDate: "", endDate: "", remarks: "" })
  const [regionalManagerMemoThrough, setRegionalManagerMemoThrough] = useState<MemoThroughFields>({ ...DEFAULT_MEMO_THROUGH })
  const [regionalManagerMemoSaving, setRegionalManagerMemoSaving] = useState(false)
  const [missingReferenceReturnIds, setMissingReferenceReturnIds] = useState<string[]>([])
  const [missingReferenceReturnReason, setMissingReferenceReturnReason] = useState("")
  const [missingReferenceReturnSubmitting, setMissingReferenceReturnSubmitting] = useState(false)
  const [allRequestsView, setAllRequestsView] = useState<"requests" | "yet-to-apply">("requests")
  const [hrOfficeLocationFilter, setHrOfficeLocationFilter] = useState("all")
  const [hrOfficeDeptFilter, setHrOfficeDeptFilter] = useState("all")
  const [hrOfficeRankFilter, setHrOfficeRankFilter] = useState("all")
  const [hrApproverLocationFilter, setHrApproverLocationFilter] = useState("all")
  const [hrApproverDeptFilter, setHrApproverDeptFilter] = useState("all")
  const [analyticsRange, setAnalyticsRange] = useState(() => getCurrentMonthRange())
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [analyticsData, setAnalyticsData] = useState<LeaveAnalyticsPayload | null>(null)

  // ── HR Executive HOD Review ─────────────────────────────���──���─��───────
  const [hodReviewRequests, setHodReviewRequests] = useState<any[]>([])
  const [hodReviewLoading, setHodReviewLoading] = useState(false)
  const [hrExecHodLocationFilter, setHrExecHodLocationFilter] = useState("all")
  const [hrExecHodDeptFilter, setHrExecHodDeptFilter] = useState("all")

  // ── HR Approver Data ────────────────────���������───────────────────────────
  const [hrApproverData, setHrApproverData] = useState<any>(null)
  const [hrApproverLoading, setHrApproverLoading] = useState(false)

  // ── HR Approve sub-tab ���───────────────────────────────────────────��──
  const [hrApproveSubTab, setHrApproveSubTab] = useState<"pending" | "approved" | "deferments" | "recalls">("pending")
  const [hrApprovalQueueView, setHrApprovalQueueView] = useState<"all" | "annual">("all")

  // ── HR Executive Deferment / Recall ──────────────────────────────────
  const [hrExecDeferRecallData, setHrExecDeferRecallData] = useState<{ deferments: any[]; recalls: any[] }>({ deferments: [], recalls: [] })
  const [hrExecDeferRecallLoading, setHrExecDeferRecallLoading] = useState(false)
  const [hrExecDeferRecallTab, setHrExecDeferRecallTab] = useState<"pending" | "deferments" | "recalls">("pending")
  const [hrExecDeferExpandedId, setHrExecDeferExpandedId] = useState<string | null>(null)
  const [hrExecDeferSubmitting, setHrExecDeferSubmitting] = useState<string | null>(null)

  // ── Submit form ─────────────────────────────────────────────────────
  const [editingId, setEditingId] = useState<string | null>(null)
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("") // Auto-calculated from start date + entitlement
  const [calculatingEndDate, setCalculatingEndDate] = useState(false)
  // Store full calculation result from the API for accurate display
  const [calculationResult, setCalculationResult] = useState<{
    endDate: string;
    daysCount: number;
    estimatedReturn: string;
    businessDays: number;
    weekendDays: number;
    holidayDays: number;
    totalCalendarDays: number;
    holidaysInPeriod?: Array<{ date: string; name: string }>;
  } | null>(null)
  const [leaveType, setLeaveType] = useState("") // Start empty to show placeholder hint
  const [maternityDeliveryType, setMaternityDeliveryType] = useState<string>("normal")
  const [maternityDeliveryDate, setMaternityDeliveryDate] = useState("")
  const [maternityMedicalReport, setMaternityMedicalReport] = useState<File | null>(null)
  const [maternityMedicalReportUrl, setMaternityMedicalReportUrl] = useState<string | null>(null)
  const [uploadingMaternityReport, setUploadingMaternityReport] = useState(false)
  const [reason, setReason] = useState("")
  const [leaveTypes, setLeaveTypes] = useState<LeaveTypeOption[]>([])
  const [myAnnualEntitlement, setMyAnnualEntitlement] = useState<{
    annualLeaveDays: number
    travelDays: number
    totalEntitlement: number
    tierLabel: string
  } | null>(annualEntitlement)
  const [leaveYearPeriod, setLeaveYearPeriod] = useState(() => getDefaultSelectedLeaveYearPeriod())
  const [policyActivePeriod, setPolicyActivePeriod] = useState(() => String(new Date().getFullYear() + 1))
  const [leaveTypeDrafts, setLeaveTypeDrafts] = useState<Record<string, { leaveTypeLabel: string; entitlementDays: string; isActive: boolean }>>({})
  const [newLeaveTypeKey, setNewLeaveTypeKey] = useState("")
  const [newLeaveTypeLabel, setNewLeaveTypeLabel] = useState("")
  const [newLeaveTypeDays, setNewLeaveTypeDays] = useState("")
  const [leaveTypeSavingKey, setLeaveTypeSavingKey] = useState<string | null>(null)
  const [signatureMode, setSignatureMode] = useState<SignatureMode>("typed")
  const [typedSignature, setTypedSignature] = useState("")
  const [uploadedSigUrl, setUploadedSigUrl] = useState<string | null>(null)
  const [drawnSigUrl, setDrawnSigUrl] = useState<string | null>(null)
  const [holidays, setHolidays] = useState<Array<{ holiday_date: string; holiday_name: string }>>(initialHolidays || [])
  const [holidaysLoading, setHolidaysLoading] = useState(false)

  const defaultStaffSignature = useMemo(() => {
    const fullName = [String(profile.firstName || "").trim(), String(profile.lastName || "").trim()]
      .filter(Boolean)
      .join(" ")
      .trim()
    return fullName || "Staff Signature"
  }, [profile.firstName, profile.lastName])

  // ── HOD review ──────────────────────────────────────────────────────
  const [hodAction, setHodAction] = useState<Record<string, "approve" | "approve_adjusted" | "reject" | "recommend_change">>({})
  const [hodNote, setHodNote] = useState<Record<string, string>>({})
  const [hodAdjStart, setHodAdjStart] = useState<Record<string, string>>({})
  const [hodAdjEnd, setHodAdjEnd] = useState<Record<string, string>>({})
  const [hodMemoReference, setHodMemoReference] = useState<Record<string, string>>({})
  const [hodSubmitting, setHodSubmitting] = useState<string | null>(null)

  // ── HR Leave Office ─────��────────���──────────���──────────────����────────
  const [officeExpanded, setOfficeExpanded] = useState<string | null>(null)
  const [officeMemoPreviewId, setOfficeMemoPreviewId] = useState<string | null>(null)
  const [officeMemoSaving, setOfficeMemoSaving] = useState<string | null>(null)
  const [officeAdjStart, setOfficeAdjStart] = useState<Record<string, string>>({})
  const [officeAdjEnd, setOfficeAdjEnd] = useState<Record<string, string>>({})
  const [districtDateEditing, setDistrictDateEditing] = useState<string | null>(null)
  const [districtStart, setDistrictStart] = useState<Record<string, string>>({})
  const [districtEnd, setDistrictEnd] = useState<Record<string, string>>({})
  const [districtReason, setDistrictReason] = useState<Record<string, string>>({})
  const [districtSaving, setDistrictSaving] = useState<string | null>(null)
  const [officeHolidayDays, setOfficeHolidayDays] = useState<Record<string, string>>({})
  const [officeTravelDays, setOfficeTravelDays] = useState<Record<string, string>>({})
  const [officePriorDays, setOfficePriorDays] = useState<Record<string, string>>({})
  const [officeOutstandingDays, setOfficeOutstandingDays] = useState<Record<string, string>>({})
  const [officeReason, setOfficeReason] = useState<Record<string, string>>({})
  const [officeRefNumber, setOfficeRefNumber] = useState<Record<string, string>>({})
  const [officeMemoSubject, setOfficeMemoSubject] = useState<Record<string, string>>({})
  const [officeMemoBody, setOfficeMemoBody] = useState<Record<string, string>>({})
  const [officeMemoThrough, setOfficeMemoThrough] = useState<Record<string, MemoThroughFields>>({})
  const [officeMemoTableDrafts, setOfficeMemoTableDrafts] = useState<Record<string, OfficeMemoTableDraft>>({})
  const officeMemoDateSnapshots = useRef<Record<string, { start: string; end: string; days: number }>>({})
  const [officeMemoCc, setOfficeMemoCc] = useState<Record<string, string>>({})
  const [officeTemplateKey, setOfficeTemplateKey] = useState<Record<string, string>>({})
  const [officeSubmitting, setOfficeSubmitting] = useState<string | null>(null)
  // HR Executive selector for forwarding
  const [hrExecutives, setHrExecutives] = useState<Array<{ id: string; name: string; role: string; role_label: string }>>([])
  const [selectedHrExecutive, setSelectedHrExecutive] = useState<Record<string, string>>({})
  const [loadingHrExecutives, setLoadingHrExecutives] = useState(false)

  // ── HR Approver ──────────────────�������─────────────────���────────────────
  const [hrNote, setHrNote] = useState<Record<string, string>>({})
  const [hrSigMode, setHrSigMode] = useState<SignatureMode>("typed")
  const [hrSigTyped, setHrSigTyped] = useState("")
  const [hrSigDataUrl, setHrSigDataUrl] = useState<string | null>(null)
  const [hrSignatureRegistryLoading, setHrSignatureRegistryLoading] = useState(false)
  const [hrSignatureRegistrySaving, setHrSignatureRegistrySaving] = useState(false)
  const [hrMemoSubject, setHrMemoSubject] = useState<Record<string, string>>({})
  const [hrMemoBody, setHrMemoBody] = useState<Record<string, string>>({})
  const [hrMemoCc, setHrMemoCc] = useState<Record<string, string>>({})
  const [hrOriginalSubject, setHrOriginalSubject] = useState<Record<string, string>>({})
  const [hrOriginalBody, setHrOriginalBody] = useState<Record<string, string>>({})
  const [hrOriginalCc, setHrOriginalCc] = useState<Record<string, string>>({})
  const [hrSubmitting, setHrSubmitting] = useState<string | null>(null)
  const [hrExpandedId, setHrExpandedId] = useState<string | null>(null)
  const [templateOptions, setTemplateOptions] = useState<HrTemplateOption[]>([])

  // ── Computed ────���──────────────────────────���──────────────���──────�����������������─
  const activeSig = useMemo(() => {
    if (signatureMode === "typed") return { text: (typedSignature || defaultStaffSignature) || null, dataUrl: null }
    if (signatureMode === "upload") return { text: null, dataUrl: uploadedSigUrl }
    return { text: null, dataUrl: drawnSigUrl }
  }, [signatureMode, typedSignature, uploadedSigUrl, drawnSigUrl, defaultStaffSignature])

  const computedDays = useMemo(() => {
    if (!startDate || !endDate) return 0
    if (leaveType === "maternity" || leaveType === "paternity") {
      const start = new Date(startDate)
      const end = new Date(endDate)
      return Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start
        ? 0
        : Math.floor((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1
    }
    return computeLeaveDays(startDate, endDate)
  }, [startDate, endDate, leaveType])

  const selectedLeaveType = useMemo(() => {
  const base = leaveTypes.find((t) => t.leaveTypeKey === leaveType)
  if (!base) return base
  // Annual Leave entitlement is tiered by staff category / years of service
  // (Senior & Manager = 36 flat; Junior = 24/28/32/36 by years of service),
  // never a flat policy number — override it with the per-staff calculated value.
  if ((leaveType === "annual" || leaveType === "annual_leave") && myAnnualEntitlement) {
  // Travel days are tracked separately; Annual Leave entitlement is the annual leave days only.
  return { ...base, entitlementDays: myAnnualEntitlement.annualLeaveDays }
  }
  // Maternity entitlement is delivery-specific (normal/CS/twins), never the stale
  // fixed policy-catalog value (previously a flat 90 days) — override it here too.
  if (leaveType === "maternity") {
  return { ...base, entitlementDays: getMaternityEntitlementDays(maternityDeliveryType) }
  }
  return base
  }, [leaveTypes, leaveType, myAnnualEntitlement, maternityDeliveryType])
  
  // Filter for active leave types only (for the application dropdown)
  const activeLeaveTypes = useMemo(
    () => leaveTypes.filter((t) => t.is_active !== false),
    [leaveTypes],
  )
  
  // Auto-calculate end date when start date or leave type changes
  useEffect(() => {
    if (!startDate || !leaveType) {
      setEndDate("")
      setCalculationResult(null)
      return
    }
    const calculateEndDate = async () => {
      setCalculatingEndDate(true)
      setCalculationResult(null)
      try {
        const res = await fetch("/api/leave/calculate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            startDate,
            leaveType,
            leaveYearPeriod,
            // Pass entitlement directly from the loaded policy so the API
            // does not need to look it up (avoids key-mismatch bugs)
            entitlementDays: selectedLeaveType?.entitlementDays ?? null,
          }),
        })
        const result = await res.json()
        if (result.success && result.calculation?.endDate) {
          setEndDate(result.calculation.endDate)
          setCalculationResult(result.calculation)
        } else {
          // Fallback: same day, 1 working day
          setEndDate(startDate)
          setCalculationResult(null)
        }
      } catch {
        setEndDate(startDate)
        setCalculationResult(null)
      } finally {
        setCalculatingEndDate(false)
      }
    }
    void calculateEndDate()
  }, [startDate, leaveType, leaveYearPeriod, selectedLeaveType])
  const leaveYearPeriodOptions = useMemo(() => getLeaveYearPeriodOptions(), [])
  const inNovemberPlanningWindow = useMemo(() => isNovemberPlanningWindow(), [])

  // ── Real-time same-month conflict warning ────────────────────────────
  const sameMonthConflict = useMemo(() => {
    const requestList = (data?.myRequests || data?.requests || []) as any[]
    if (!startDate || !leaveType || requestList.length === 0) return null
    const newStart = new Date(startDate)
    if (Number.isNaN(newStart.getTime())) return null
    const newYear = newStart.getFullYear()
    const newMonth = newStart.getMonth()
    const BLOCKING = [
      "pending",
      "pending_hod",
      "pending_hr",
      "pending_manager_review",
      "pending_hod_review",
      "manager_changes_requested",
      "hod_changes_requested",
      "manager_confirmed",
      "hod_approved",
      "hr_office_forwarded",
      "approved",
      "hr_approved",
    ]

    return requestList.find((r: any) => {
      if (r.leave_type_key !== leaveType) return false
      if (r.is_archived) return false
      if (editingId && r.id === editingId) return false
      if (!BLOCKING.includes(String(r.status || ""))) return false

      const rStart = new Date(r.preferred_start_date)
      const rEnd = new Date(r.preferred_end_date)
      if (Number.isNaN(rStart.getTime()) || Number.isNaN(rEnd.getTime())) return false

      let cursor = new Date(rStart.getFullYear(), rStart.getMonth(), 1)
      const rEndMonth = new Date(rEnd.getFullYear(), rEnd.getMonth(), 1)
      while (cursor <= rEndMonth) {
        if (cursor.getFullYear() === newYear && cursor.getMonth() === newMonth) return true
        cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1)
      }
      return false
    }) || null
  }, [startDate, leaveType, data?.myRequests, data?.requests, editingId])

  // ── Loaders ──────────────────────────��──────────────────────────────
  const loadData = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const query = hrOfficeShowArchived ? "?includeArchived=true" : ""
      const res = await fetch(`/api/leave/planning${query}`, { cache: "no-store" })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed to load data")
      setData(json)
      setHrOfficeLastRefresh(new Date().toISOString())
      
      const outstandingMap = json.outstandingLeaveMap && typeof json.outstandingLeaveMap === "object"
        ? Object.fromEntries(Object.entries(json.outstandingLeaveMap).map(([userId, days]) => [userId, String(Math.max(0, Number(days) || 0))]))
        : {}
      if (Object.keys(outstandingMap).length > 0) setOfficeOutstandingDays((current) => ({ ...current, ...outstandingMap }))
    } catch (e) {
      console.error("[v0] Load data error:", e)
      setError(e instanceof Error ? e.message : "Failed to load data")
    } finally {
      setLoading(false)
    }
  }, [hrOfficeShowArchived])

  const submitAdminDeleteRequest = async () => {
    if (!isAdmin || !adminDeleteRequest?.id || adminDeleteSubmitting) return
    const reason = adminDeleteReason.trim()
    if (reason.length < 10) {
      toast({ title: "Deletion reason required", description: "Explain why this pending request should be removed (at least 10 characters).", variant: "destructive" })
      return
    }
    setAdminDeleteSubmitting(true)
    try {
      const response = await fetch(`/api/leave/delete-request?id=${encodeURIComponent(String(adminDeleteRequest.id))}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not delete the leave request.")
      toast({ title: "Leave request deleted", description: "The pending request was removed; staff may submit a replacement request." })
      setAdminDeleteRequest(null)
      setAdminDeleteReason("")
      if (allRequestsFiltered.length <= 1 && allRequestsPage > 1) setAllRequestsPage((page) => Math.max(1, page - 1))
      await mutateAdminAllRequests()
      await loadData()
    } catch (error) {
      toast({ title: "Could not delete request", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
    } finally {
      setAdminDeleteSubmitting(false)
    }
  }

  const loadHodReview = useCallback(async () => {
    if (!isHrOffice || isHod) return // Only fetch for HR managers who are not also HODs
    setHodReviewLoading(true)
    try {
      const res = await fetch("/api/leave/hod-review", { cache: "no-store" })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed to load HOD review requests")
      setHodReviewRequests(json.requests || [])
    } catch (e) {
      console.error("[v0] Load HOD review error:", e)
    } finally {
      setHodReviewLoading(false)
    }
  }, [isHrOffice, isHod])

  const loadHrApproverData = useCallback(async () => {
    if (!isHrApprover) return
    setHrApproverLoading(true)
    try {
      const res = await fetch("/api/leave/planning/hr-approve", { cache: "no-store" })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed to load HR approver requests")
      setHrApproverData(json)
    } catch (e) {
      console.error("[v0] Load HR approver data error:", e)
    } finally {
      setHrApproverLoading(false)
    }
  }, [isHrApprover])

  const loadHrExecDeferRecallData = useCallback(async () => {
    if (!isHrApprover || !profile.id) return
    setHrExecDeferRecallLoading(true)
    try {
      const params = new URLSearchParams({ hr_executive_id: profile.id, user_role: profile.role, type: "all", status: "all" })
      const res = await fetch(`/api/leave/deferment-recall/hr-executive-requests?${params}`, { cache: "no-store" })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed to load deferment/recall requests")
      setHrExecDeferRecallData({ deferments: json.deferments || [], recalls: json.recalls || [] })
    } catch (e) {
      console.error("[v0] Load HR exec defer/recall error:", e)
    } finally {
      setHrExecDeferRecallLoading(false)
    }
  }, [isHrApprover, profile.id, profile.role])

  const submitHrExecDecision = useCallback(async (
    requestId: string,
    requestType: "deferment" | "recall",
    decision: "approved" | "rejected",
    rejectionReason?: string
  ) => {
    if (!profile.id) return
    setHrExecDeferSubmitting(requestId)
    try {
      const res = await fetch("/api/leave/deferment-recall/hr-executive-decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request_id: requestId,
          request_type: requestType,
          decision,
          rejection_reason: rejectionReason,
          hr_executive_id: profile.id,
          hr_executive_role: profile.role,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Decision failed")
      toast({ title: decision === "approved" ? "Approved" : "Rejected", description: json.message || "Decision recorded." })
      setHrExecDeferExpandedId(null)
      void loadHrExecDeferRecallData()
    } catch (e: any) {
      toast({ title: "Error", description: e.message, variant: "destructive" })
    } finally {
      setHrExecDeferSubmitting(null)
    }
  }, [profile.id, profile.role, loadHrExecDeferRecallData, toast])

  const loadPolicy = useCallback(async () => {
    try {
      const res = await fetch("/api/leave/policy", { cache: "no-store" })
      const json = await res.json()
      if (!res.ok) return
      setPolicyActivePeriod(String(json.activePeriod || new Date().getFullYear() + 1).split("/")[0])
      // Include all leave types (active and inactive), excluding only Sick Leave
      const types: LeaveTypeOption[] = Array.isArray(json.leaveTypes)
        ? json.leaveTypes.filter((t: any) => 
            t.leaveTypeKey !== "sick_leave" && 
            String(t.leaveTypeLabel || "").toLowerCase() !== "sick leave"
          )
        : []
  const hasPartLeave = types.some((t) => t.leaveTypeKey === "part_leave")
  setLeaveTypes(hasPartLeave ? types : [
  ...types,
  { leaveTypeKey: "part_leave", leaveTypeLabel: "Part Leave", entitlementDays: 15, leaveYearPeriod: String(new Date().getFullYear()), is_active: true },
  ])
  } catch { /* silent */ }
  }, [])

  // Load the tiered per-staff Annual Leave entitlement (Senior/Manager = 36 flat;
  // Junior tiered by years of service: 1-3y=24, 4-5y=28, 6-10y=32, 11y+=36).
  // This overrides the flat "Annual Leave" policy value shown/used for the annual type.
  const loadMyAnnualEntitlement = useCallback(async () => {
  try {
  const res = await fetch("/api/leave/annual-entitlement", { cache: "no-store" })
  const json = await res.json()
  if (!res.ok || !json.entitlement) return
  setMyAnnualEntitlement(json.entitlement)
  } catch { /* silent */ }
  }, [])

  const loadTemplateOptions = useCallback(async () => {
    try {
      const res = await fetch("/api/leave/templates", { cache: "no-store" })
      const json = await res.json()
      if (!res.ok) return
      const remoteTemplates = Array.isArray(json.templates)
        ? json.templates.filter((row: HrTemplateOption) => row.is_active !== false)
        : []
      setTemplateOptions([...getBuiltinHrTemplateOptions(), ...remoteTemplates])
    } catch {
      setTemplateOptions(getBuiltinHrTemplateOptions())
    }
  }, [])

  const loadHolidays = useCallback(async () => {
    try {
      setHolidaysLoading(true)
      const res = await fetch("/api/leave/holidays", { cache: "no-store" })
      const json = await res.json()
      if (!res.ok) return
      setHolidays(Array.isArray(json.holidays) ? json.holidays : [])
    } catch (e) {
      console.error("[v0] Failed to load holidays:", e)
      setHolidays([])
    } finally {
      setHolidaysLoading(false)
    }
  }, [])

  // Load HR Executives for forwarding selector
  const loadHrExecutives = useCallback(async () => {
    try {
      setLoadingHrExecutives(true)
      const res = await fetch("/api/leave/hr-executives", { cache: "no-store" })
      const json = await res.json()
      console.log("[v0] HR Executives API response:", { status: res.status, data: json })
      if (!res.ok) {
        console.error("[v0] HR Executives API error:", json.error)
        setHrExecutives([])
        return
      }
      setHrExecutives(Array.isArray(json.executives) ? json.executives : [])
    } catch (e) {
      console.error("[v0] Failed to load HR executives:", e)
      setHrExecutives([])
    } finally {
      setLoadingHrExecutives(false)
    }
  }, [])

  const fetchOutstandingLeaveForStaff = useCallback(async (userId: string, leaveTypeKey: string, leaveYearPeriod: string) => {
    // Only fetch outstanding leave for annual leave type
    if (leaveTypeKey !== "annual") return null
    
    try {
      const res = await fetch(`/api/leave/hr-admin/outstanding?userId=${userId}&leaveYearPeriod=${leaveYearPeriod}`, {
        cache: "no-store",
      })
      if (!res.ok) return null
      const json = await res.json()
      const records = Array.isArray(json.data) ? json.data : []
      // Return the carryover_to_next_year from outstanding leave balance (if exists)
      if (records.length > 0) {
        return String(Math.max(0, records[0].carryover_to_next_year || 0))
      }
    } catch (e) {
      console.error("[v0] Failed to fetch outstanding leave:", e)
    }
    return null
  }, [])

  const loadHrSignatureRegistry = useCallback(async () => {
    if (!isHrApprover && !isAdmin) return

    setHrSignatureRegistryLoading(true)
    try {
      const res = await fetch("/api/workflow/registry?domains=leave", { cache: "no-store" })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed to load saved HR signature")

      const savedSignature = pickSavedLeaveSignature(
        Array.isArray(json.signatures) ? (json.signatures as RegistrySignature[]) : [],
      )

      if (savedSignature) {
        setHrSigMode(savedSignature.signature_mode)
        setHrSigTyped(savedSignature.signature_text || "")
        setHrSigDataUrl(savedSignature.signature_data_url || null)
      }
    } catch (e) {
      toast({
        title: "Saved signature unavailable",
        description: e instanceof Error ? e.message : "Failed to load saved HR signature",
        variant: "destructive",
      })
    } finally {
      setHrSignatureRegistryLoading(false)
    }
  }, [isAdmin, isHrApprover, toast])

  const saveHrSignatureRegistry = useCallback(async () => {
    const trimmedSignature = hrSigTyped.trim()
    const hasSignature = hrSigMode === "typed" ? trimmedSignature.length > 0 : Boolean(hrSigDataUrl)

    if (!hasSignature) {
      toast({
        title: "Signature required",
        description: "Enter, draw, or upload a signature before saving it for future leave approvals.",
        variant: "destructive",
      })
      return
    }

    setHrSignatureRegistrySaving(true)
    try {
      const res = await fetch("/api/workflow/registry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_signature",
          workflow_domain: "leave",
          approval_stage: "hr_approver",
          signature_mode: hrSigMode,
          signature_text: hrSigMode === "typed" ? trimmedSignature : null,
          signature_data_url: hrSigMode !== "typed" ? hrSigDataUrl : null,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed to save HR signature")

      toast({
        title: "Signature saved",
        description: "Your leave approval signature will keep applying until you replace it.",
      })
      await loadHrSignatureRegistry()
    } catch (e) {
      toast({
        title: "Signature save failed",
        description: e instanceof Error ? e.message : "Failed to save HR signature",
        variant: "destructive",
      })
    } finally {
      setHrSignatureRegistrySaving(false)
    }
  }, [hrSigDataUrl, hrSigMode, hrSigTyped, loadHrSignatureRegistry, toast])

  const clearHrSignatureSelection = useCallback(() => {
    setHrSigMode("typed")
    setHrSigTyped("")
    setHrSigDataUrl(null)
  }, [])

  const saveLeaveTypePolicy = useCallback(async (payload: {
    leaveTypeKey: string
    leaveTypeLabel: string
    entitlementDays: number
    sortOrder: number
    isEnabled?: boolean
  }) => {
    setLeaveTypeSavingKey(payload.leaveTypeKey)
    try {
      const res = await fetch("/api/leave/policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_leave_type",
          leaveYearPeriod: policyActivePeriod,
          leaveTypeKey: payload.leaveTypeKey,
          leaveTypeLabel: payload.leaveTypeLabel,
          entitlementDays: payload.entitlementDays,
          isEnabled: payload.isEnabled ?? true,
          sortOrder: payload.sortOrder,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed to save leave type")

      toast({ title: "Leave type saved", description: `${payload.leaveTypeLabel} updated for ${policyActivePeriod}.` })
      await loadPolicy()
    } catch (e) {
      toast({
        title: "Leave type save failed",
        description: e instanceof Error ? e.message : "Failed to save leave type",
        variant: "destructive",
      })
    } finally {
      setLeaveTypeSavingKey(null)
    }
  }, [loadPolicy, policyActivePeriod, toast])

  const saveExistingLeaveType = useCallback(async (leaveTypeKey: string) => {
    const draft = leaveTypeDrafts[leaveTypeKey]
    if (!draft) return

    const label = String(draft.leaveTypeLabel || "").trim()
    const entitlementDays = Number(draft.entitlementDays)
    if (!label || Number.isNaN(entitlementDays) || entitlementDays < 0) {
      toast({
        title: "Invalid leave type",
        description: "Provide a valid leave type label and a non-negative entitlement days value.",
        variant: "destructive",
      })
      return
    }

    const index = leaveTypes.findIndex((item) => item.leaveTypeKey === leaveTypeKey)
    await saveLeaveTypePolicy({
      leaveTypeKey,
      leaveTypeLabel: label,
      entitlementDays,
      sortOrder: index >= 0 ? index + 1 : 100,
      isEnabled: draft.isActive !== false,
    })
  }, [leaveTypeDrafts, leaveTypes, saveLeaveTypePolicy, toast])

  const addNewLeaveType = useCallback(async () => {
    const normalizedKey = normalizeLeaveTypeKey(newLeaveTypeKey || newLeaveTypeLabel)
    const label = String(newLeaveTypeLabel || "").trim()
    const entitlementDays = Number(newLeaveTypeDays)

    if (!normalizedKey || !label || Number.isNaN(entitlementDays) || entitlementDays < 0) {
      toast({
        title: "Invalid leave type",
        description: "Provide a key/label and a non-negative entitlement days value before adding.",
        variant: "destructive",
      })
      return
    }

    if (leaveTypes.some((type) => String(type.leaveTypeKey || "") === normalizedKey)) {
      toast({
        title: "Leave type exists",
        description: "A leave type with that key already exists in the active period.",
        variant: "destructive",
      })
      return
    }

    await saveLeaveTypePolicy({
      leaveTypeKey: normalizedKey,
      leaveTypeLabel: label,
      entitlementDays,
      sortOrder: leaveTypes.length + 1,
    })

    setNewLeaveTypeKey("")
    setNewLeaveTypeLabel("")
    setNewLeaveTypeDays("")
  }, [leaveTypes, newLeaveTypeDays, newLeaveTypeKey, newLeaveTypeLabel, saveLeaveTypePolicy, toast])

  // ���── Holiday CRUD Functions ───────����────���────────������───────────��───────
  const [holidayDrafts, setHolidayDrafts] = useState<Record<string, { date: string; name: string }>>({})
  const [newHolidayDate, setNewHolidayDate] = useState("")
  const [newHolidayName, setNewHolidayName] = useState("")
  const [holidaySavingId, setHolidaySavingId] = useState<string | null>(null)
  const [holidayError, setHolidayError] = useState<string | null>(null)
  const [holidaySuccess, setHolidaySuccess] = useState<string | null>(null)

  const saveHoliday = useCallback(async (oldDate: string | null, newDate: string, newName: string) => {
    if (!newDate || !newName.trim()) {
      setHolidayError("Please provide both date and holiday name")
      setTimeout(() => setHolidayError(null), 3000)
      return
    }

    const holidayId = oldDate || newDate
    setHolidaySavingId(holidayId)
    try {
      const res = await fetch("/api/leave/holidays", {
        method: oldDate ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(oldDate ? { old_date: oldDate, holiday_date: newDate, holiday_name: newName } : { holiday_date: newDate, holiday_name: newName }),
      })

      if (!res.ok) {
        const json = await res.json()
        throw new Error(json.error || "Failed to save holiday")
      }

      setHolidaySuccess(`Holiday ${oldDate ? "updated" : "added"} successfully`)
      setTimeout(() => setHolidaySuccess(null), 3000)
      
      // Update holidays list
      if (oldDate) {
        setHolidays((prev) => prev.filter((h) => h.holiday_date !== oldDate).concat({ holiday_date: newDate, holiday_name: newName }).sort((a, b) => a.holiday_date.localeCompare(b.holiday_date)))
      } else {
        setHolidays((prev) => [...prev, { holiday_date: newDate, holiday_name: newName }].sort((a, b) => a.holiday_date.localeCompare(b.holiday_date)))
      }
      
      setHolidayDrafts((prev) => {
        const updated = { ...prev }
        delete updated[holidayId]
        return updated
      })
      
      if (!oldDate) {
        setNewHolidayDate("")
        setNewHolidayName("")
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save holiday"
      setHolidayError(msg)
      setTimeout(() => setHolidayError(null), 3000)
    } finally {
      setHolidaySavingId(null)
    }
  }, [])

  const deleteHoliday = useCallback(async (date: string) => {
    setHolidaySavingId(date)
    try {
      const res = await fetch(`/api/leave/holidays?date=${date}`, { method: "DELETE" })
      if (!res.ok) {
        const json = await res.json()
        throw new Error(json.error || "Failed to delete holiday")
      }

      setHolidaySuccess("Holiday deleted successfully")
      setTimeout(() => setHolidaySuccess(null), 3000)
      setHolidays((prev) => prev.filter((h) => h.holiday_date !== date))
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to delete holiday"
      setHolidayError(msg)
      setTimeout(() => setHolidayError(null), 3000)
    } finally {
      setHolidaySavingId(null)
    }
  }, [])

  useEffect(() => {
    // Staff requests should default to typed signature using their profile name.
    if (canSelfApply) {
      setSignatureMode("typed")
      if (!typedSignature.trim()) {
        setTypedSignature(defaultStaffSignature)
      }
    }
  }, [canSelfApply, defaultStaffSignature, typedSignature])

  useEffect(() => {
    // New requests use a single selected date and HR Leave Office finalizes adjusted range later.
    if (!editingId) {
      setEndDate(startDate || "")
    }
  }, [editingId, startDate])

  useEffect(() => {
  void loadData()
  void loadPolicy()
  void loadMyAnnualEntitlement()
  void loadTemplateOptions()
    void loadHolidays()
    // Load HR executives only for HR Leave Office users
    if (isHrOffice) {
      void loadHrExecutives()
      void loadHodReview() // Load HR executive HOD review requests
    }
    // Load HR approver data for HR approvers
    if (isHrApprover) {
      void loadHrApproverData()
      void loadHrExecDeferRecallData()
    }
    // Backfill for assigned reviewers only; do not scan all pending requests on every admin portal open.
    if (isHod || isHrApprover) {
      fetch("/api/leave/planning/backfill-reviewers", { method: "POST" })
        .then((r) => r.json())
        .then((result) => {
          if ((result.backfilled || 0) > 0) {
            void loadData()
          }
        })
        .catch(() => {/* non-fatal */})
    }
  }, [loadData, loadPolicy, loadTemplateOptions, isHrOffice, loadHrExecutives, isHod, isHrApprover, loadHodReview, loadHrApproverData, loadHrExecDeferRecallData])

  useEffect(() => {
    if (!isHrApprover && !isAdmin) return
    void loadHrSignatureRegistry()
  }, [isAdmin, isHrApprover, loadHrSignatureRegistry])

  useEffect(() => {
    setLeaveTypeDrafts((prev) => {
      const next: Record<string, { leaveTypeLabel: string; entitlementDays: string; isActive: boolean }> = {}
      for (const leaveTypeOption of leaveTypes) {
        const existing = prev[leaveTypeOption.leaveTypeKey]
        next[leaveTypeOption.leaveTypeKey] = {
          leaveTypeLabel: existing?.leaveTypeLabel ?? leaveTypeOption.leaveTypeLabel,
          entitlementDays: existing?.entitlementDays ?? String(leaveTypeOption.entitlementDays ?? 0),
          isActive: existing?.isActive ?? (leaveTypeOption.is_active !== false),
        }
      }
      return next
    })
  }, [leaveTypes])

  useEffect(() => {
    setHrOfficePage(1)
  }, [hrOfficePageSize, hrOfficeShowArchived, hrOfficeSearch, hrOfficeStatusFilter, hrOfficeAnnualMonthFilter, hrOfficeLocationFilter, hrOfficeRankFilter, hrOfficeDeptFilter, hrOfficeSortBy])

  useEffect(() => {
    if (activeTab !== "hr-office" || !hrOfficeAutoRefresh) return
    const timer = setInterval(() => {
      void loadData()
    }, 30000)
    return () => clearInterval(timer)
  }, [activeTab, hrOfficeAutoRefresh, loadData])

  useEffect(() => {
    if (!canViewLeaveAnalytics) return
    if (activeTab !== "hr-office") return
    if (hrOfficeTab !== "analytics") return

    let cancelled = false
    const loadAnalytics = async () => {
      setAnalyticsLoading(true)
      try {
        const params = new URLSearchParams({
          start: analyticsRange.start,
          end: analyticsRange.end,
        })
        const res = await fetch(`/api/leave/analytics?${params.toString()}`, { cache: "no-store" })
        const json = await res.json()
        if (!res.ok) throw new Error(json.error || "Failed to load leave analytics")
        if (!cancelled) setAnalyticsData(json)
      } catch (e) {
        if (!cancelled) {
          toast({
            title: "Analytics load failed",
            description: e instanceof Error ? e.message : "Failed to load leave analytics",
            variant: "destructive",
          })
        }
      } finally {
        if (!cancelled) setAnalyticsLoading(false)
      }
    }

    void loadAnalytics()
    return () => {
      cancelled = true
    }
  }, [activeTab, analyticsRange.end, analyticsRange.start, canViewLeaveAnalytics, hrOfficeTab, toast])

  // ─����� Derived lists ──���─────────────────────────────────────────────────
  const myRequests: any[] = useMemo(() => {
    if (!data) return []
    // For loan_office role, the backend now returns mode:"loan_office" with myRequests populated
    // with the user's own requests. Fall back to data.requests for backwards compatibility.
    return (data.myRequests || data.requests || []).filter((request: any) => request?.is_archived !== true)
  }, [data])

  const hodAssignedReviews: any[] = useMemo(() => {
    if (!data) return []
    return data.reviews || []
  }, [data])

  const reviewFilterRequests: any[] = useMemo(() => {
    const requests = [
      ...allRequestsSource,
      ...hodAssignedReviews.map((review: any) => review?.leave_plan_request).filter(Boolean),
    ]
    return Array.from(new Map(requests.map((request: any) => [String(request.id || ""), request])).values())
  }, [allRequestsSource, hodAssignedReviews])

  const staffHistoryByUser: Record<string, any[]> = useMemo(() => {
    if (!data) return {}
    return data.staffHistoryByUser || {}
  }, [data])

  const hodPendingReviews: any[] = useMemo(() => {
    if (!data) return []
    if (!Array.isArray(data.reviews)) return []
    return (data.reviews || []).filter((r: any) => {
      const request = r?.leave_plan_request
      const status = String(request?.status || "")
      const stageDecision = String(request?.hod_decision || "").toLowerCase()
      const workflowStage = String(request?.workflow_stage || "").toLowerCase()
      const stageAlreadyActed = ["approved", "rejected", "changes_requested"].includes(stageDecision)
      const reviewerDecision = String(r?.decision || "pending").toLowerCase()
      const isRegionalManagerStage = isRegionalManager
        && String(request?.workflow_route || "").toLowerCase() === "regional"
        && workflowStage === "pending_regional_manager_approval"
      return request && !stageAlreadyActed && ((HOD_PENDING_STATUSES as string[]).includes(status) || isRegionalManagerStage) && reviewerDecision === "pending"
    })
  }, [data, isRegionalManager])

  const regionalManagerReadyReviews: any[] = useMemo(() =>
    isRegionalManager ? hodPendingReviews.filter(isRegionalAnnualReadyForApproval) : [],
    [hodPendingReviews, isRegionalManager],
  )

  const regionalManagerMissingReferenceReviews: any[] = useMemo(() => isRegionalManager
    ? hodAssignedReviews.filter((review: any) =>
        isRegionalAnnualMissingReferenceReview(review) || isRegionalAnnualAwaitingHrReference(review),
      )
    : [],
    [hodAssignedReviews, isRegionalManager],
  )

  const regionalManagerMissingReferenceReviewsFiltered: any[] = useMemo(() => {
    const search = regionalManagerAnnualSearch.trim().toLowerCase()
    return regionalManagerMissingReferenceReviews.filter((review: any) => {
      const request = review.leave_plan_request
      const user = request?.user || review?.user
      const startDate = String(request?.adjusted_start_date || request?.preferred_start_date || "")
      const location = String(user?.geofence_locations?.name || user?.location_name || "")
      const department = String(user?.departments?.name || user?.department_name || "")
      const searchValues = [fmtName(user), user?.employee_id, request?.leave_type_key]
      if (regionalManagerAnnualMonthFilter !== "all" && startDate.slice(5, 7) !== regionalManagerAnnualMonthFilter) return false
      if (hodLocationFilter !== "all" && location !== hodLocationFilter) return false
      if (hodDeptFilter !== "all" && department !== hodDeptFilter) return false
      if (search && !searchValues.some((value) => String(value || "").toLowerCase().includes(search))) return false
      return true
    }).sort((left: any, right: any) => {
      const leftStart = String(left.leave_plan_request?.adjusted_start_date || left.leave_plan_request?.preferred_start_date || "")
      const rightStart = String(right.leave_plan_request?.adjusted_start_date || right.leave_plan_request?.preferred_start_date || "")
      return leftStart.localeCompare(rightStart)
    })
  }, [regionalManagerMissingReferenceReviews, regionalManagerAnnualMonthFilter, regionalManagerAnnualSearch, hodLocationFilter, hodDeptFilter])

  const regionalManagerMissingReferencePageSize = 20
  const regionalManagerMissingReferencePageCount = Math.max(1, Math.ceil(regionalManagerMissingReferenceReviewsFiltered.length / regionalManagerMissingReferencePageSize))
  const safeRegionalManagerMissingReferencePage = Math.min(regionalManagerMissingReferencePage, regionalManagerMissingReferencePageCount)
  const visibleRegionalManagerMissingReferenceReviews = regionalManagerMissingReferenceReviewsFiltered.slice(
    (safeRegionalManagerMissingReferencePage - 1) * regionalManagerMissingReferencePageSize,
    safeRegionalManagerMissingReferencePage * regionalManagerMissingReferencePageSize,
  )

  const regionalManagerReadyReviewsFiltered: any[] = useMemo(() => {
    const search = regionalManagerAnnualSearch.trim().toLowerCase()
    return regionalManagerReadyReviews.filter((review: any) => {
      const request = review.leave_plan_request
      const user = request?.user || review?.user
      const startDate = String(request?.adjusted_start_date || request?.preferred_start_date || "")
      const location = String(user?.geofence_locations?.name || user?.location_name || "")
      const department = String(user?.departments?.name || user?.department_name || "")
      const employeeId = String(user?.employee_id || "")
      const fullName = fmtName(user)
      if (regionalManagerAnnualMonthFilter !== "all" && startDate.slice(5, 7) !== regionalManagerAnnualMonthFilter) return false
      if (hodLocationFilter !== "all" && location !== hodLocationFilter) return false
      if (hodDeptFilter !== "all" && department !== hodDeptFilter) return false
      if (search && ![fullName, employeeId, request?.leave_type_key].some((value) => String(value || "").toLowerCase().includes(search))) return false
      return true
    }).sort((left: any, right: any) => {
      const leftStart = String(left.leave_plan_request?.adjusted_start_date || left.leave_plan_request?.preferred_start_date || "")
      const rightStart = String(right.leave_plan_request?.adjusted_start_date || right.leave_plan_request?.preferred_start_date || "")
      return leftStart.localeCompare(rightStart)
    })
  }, [regionalManagerReadyReviews, regionalManagerAnnualMonthFilter, regionalManagerAnnualSearch, hodLocationFilter, hodDeptFilter])

  const regionalManagerReadyPageSize = 20
  const regionalManagerReadyPageCount = Math.max(1, Math.ceil(regionalManagerReadyReviewsFiltered.length / regionalManagerReadyPageSize))
  const safeRegionalManagerReadyPage = Math.min(regionalManagerReadyPage, regionalManagerReadyPageCount)
  const visibleRegionalManagerReadyReviews = regionalManagerReadyReviewsFiltered.slice(
    (safeRegionalManagerReadyPage - 1) * regionalManagerReadyPageSize,
    safeRegionalManagerReadyPage * regionalManagerReadyPageSize,
  )

  const regionalManagerApprovedReviews: any[] = useMemo(() => isRegionalManager
    ? hodAssignedReviews.filter(isRegionalAnnualApprovedReview)
    : [],
    [hodAssignedReviews, isRegionalManager],
  )

  const regionalManagerApprovedReviewsFiltered: any[] = useMemo(() => {
    const search = regionalManagerAnnualSearch.trim().toLowerCase()
    return regionalManagerApprovedReviews.filter((review: any) => {
      const request = review.leave_plan_request
      const user = request?.user || review?.user
      const startDate = String(request?.adjusted_start_date || request?.preferred_start_date || "")
      const location = String(user?.geofence_locations?.name || user?.location_name || "")
      const department = String(user?.departments?.name || user?.department_name || "")
      const searchValues = [fmtName(user), user?.employee_id, request?.leave_type_key, request?.memo_reference]
      if (regionalManagerAnnualMonthFilter !== "all" && startDate.slice(5, 7) !== regionalManagerAnnualMonthFilter) return false
      if (hodLocationFilter !== "all" && location !== hodLocationFilter) return false
      if (hodDeptFilter !== "all" && department !== hodDeptFilter) return false
      if (search && !searchValues.some((value) => String(value || "").toLowerCase().includes(search))) return false
      return true
    }).sort((left: any, right: any) => {
      const leftStart = String(left.leave_plan_request?.adjusted_start_date || left.leave_plan_request?.preferred_start_date || "")
      const rightStart = String(right.leave_plan_request?.adjusted_start_date || right.leave_plan_request?.preferred_start_date || "")
      return leftStart.localeCompare(rightStart)
    })
  }, [regionalManagerApprovedReviews, regionalManagerAnnualMonthFilter, regionalManagerAnnualSearch, hodLocationFilter, hodDeptFilter])

  const regionalManagerApprovedPageSize = 20
  const regionalManagerApprovedPageCount = Math.max(1, Math.ceil(regionalManagerApprovedReviewsFiltered.length / regionalManagerApprovedPageSize))
  const safeRegionalManagerApprovedPage = Math.min(regionalManagerApprovedPage, regionalManagerApprovedPageCount)
  const visibleRegionalManagerApprovedReviews = regionalManagerApprovedReviewsFiltered.slice(
    (safeRegionalManagerApprovedPage - 1) * regionalManagerApprovedPageSize,
    safeRegionalManagerApprovedPage * regionalManagerApprovedPageSize,
  )

  const hodPendingOtherReviews: any[] = useMemo(() => isRegionalManager
    ? hodPendingReviews.filter((review: any) => !isRegionalAnnualManagerStageReview(review))
    : hodPendingReviews,
    [hodPendingReviews, isRegionalManager],
  )

  const hodWorkedOnReviews: any[] = useMemo(() => {
    return hodAssignedReviews.filter((r: any) => {
      const request = r?.leave_plan_request
      const status = String(request?.status || "")
      if (isRegionalManager && String(request?.workflow_route || "").toLowerCase() === "regional" && !isRegionalManagerForwardedRequest(request)) return false
      const stageDecision = String(request?.hod_decision || "").toLowerCase()
      const stageAlreadyActioned = ["approved", "rejected", "changes_requested"].includes(stageDecision)
      return String(r.decision || "pending").toLowerCase() !== "pending" || stageAlreadyActioned || !(HOD_PENDING_STATUSES as string[]).includes(status)
    })
  }, [hodAssignedReviews, isRegionalManager])

  const hodPendingReviewsFiltered: any[] = useMemo(() => {
    let rows = [...hodPendingOtherReviews]
    if (hodLocationFilter !== "all") {
      rows = rows.filter((r: any) => {
        const u = r?.leave_plan_request?.user || r?.user
        const loc = String(u?.geofence_locations?.name || u?.location_name || "")
        return loc === hodLocationFilter
      })
    }
    if (hodDeptFilter !== "all") {
      rows = rows.filter((r: any) => {
        const u = r?.leave_plan_request?.user || r?.user
        const dept = String(u?.departments?.name || u?.department_name || "")
        return dept === hodDeptFilter
      })
    }
    return rows
  }, [hodPendingOtherReviews, hodLocationFilter, hodDeptFilter])

  const hodAllReviewsFiltered: any[] = useMemo(() => {
    return hodAssignedReviews.filter((r: any) => {
      if (!r?.leave_plan_request) return false
      if (isRegionalManager && String(r.leave_plan_request.workflow_route || "").toLowerCase() === "regional" && !isRegionalManagerForwardedRequest(r)) return false
      if (isRegionalManager && isRegionalAnnualManagerStageReview(r)) return false
      const u = r.leave_plan_request.user || r.user
      const loc = String(u?.geofence_locations?.name || u?.location_name || "")
      const dept = String(u?.departments?.name || u?.department_name || "")
      return (hodLocationFilter === "all" || loc === hodLocationFilter) && (hodDeptFilter === "all" || dept === hodDeptFilter)
    })
  }, [hodAssignedReviews, hodLocationFilter, hodDeptFilter, isRegionalManager])

  const activeHodReviewRows = hodReviewView === "ready"
    ? visibleRegionalManagerReadyReviews
    : hodReviewView === "approved"
      ? visibleRegionalManagerApprovedReviews
      : hodReviewView === "missing-reference"
        ? visibleRegionalManagerMissingReferenceReviews
        : hodPendingReviewsFiltered
  const activeHodReviewTotal = hodReviewView === "ready"
    ? regionalManagerReadyReviewsFiltered.length
    : hodReviewView === "approved"
      ? regionalManagerApprovedReviewsFiltered.length
      : hodReviewView === "missing-reference"
        ? regionalManagerMissingReferenceReviewsFiltered.length
        : hodPendingOtherReviews.length
  const activeHodReviewExportRows = hodReviewView === "ready"
    ? regionalManagerReadyReviewsFiltered
    : hodReviewView === "approved"
      ? regionalManagerApprovedReviewsFiltered
      : hodReviewView === "missing-reference"
        ? regionalManagerMissingReferenceReviewsFiltered
        : hodAllReviewsFiltered

  const hrApproverQueue: any[] = useMemo(() => {
    // If the dedicated HR approver API returned data, use it — it includes all statuses
    // (pending, hr_approved, hr_rejected) so the sub-tabs can work correctly.
    const dedicatedQueue = hrApproverData?.requests || []
    if (dedicatedQueue.length > 0) return dedicatedQueue

    // Fallback: pull from the general data store for eligible pending statuses
    return (data?.requests || []).filter((r: any) =>
      ["hod_approved", "manager_confirmed", "hr_office_forwarded", "hr_approved", "hr_rejected"].includes(
        String(r?.status || ""),
      ),
    )
  }, [data, hrApproverData])

  const hrApproverQueueFiltered: any[] = useMemo(() => {
    let rows = [...hrApproverQueue]
    if (hrApproverLocationFilter !== "all") {
      rows = rows.filter((r: any) => {
        const loc = String(r?.user?.geofence_locations?.name || r?.user?.location_name || r?.location_name || "")
        return loc === hrApproverLocationFilter
      })
    }
    if (hrApproverDeptFilter !== "all") {
      rows = rows.filter((r: any) => {
        const dept = String(r?.user?.departments?.name || r?.user?.department_name || r?.department_name || "")
        return dept === hrApproverDeptFilter
      })
    }
    return rows
  }, [hrApproverQueue, hrApproverLocationFilter, hrApproverDeptFilter])

  const nonRegionalApprovalRows: any[] = useMemo(() => {
    const rows = Array.isArray(hrApproverData?.requests) ? hrApproverData.requests : []
    return rows.filter((request: any) => String(request?.workflow_route || "legacy").toLowerCase() !== "regional")
  }, [hrApproverData])
  const annualNonregionalApprovalRows: any[] = useMemo(
    () => nonRegionalApprovalRows.filter((request: any) => ["annual", "annual_leave"].includes(String(request?.leave_type_key || "").toLowerCase().replace(/[\s-]+/g, "_"))),
    [nonRegionalApprovalRows],
  )
  const hrApprovalQueueRows: any[] = hrApprovalQueueView === "all"
    ? nonRegionalApprovalRows
    : annualNonregionalApprovalRows

  // Unique location and department options derived from all loaded request data
  const allLeaveLocations: string[] = useMemo(() => {
    const set = new Set<string>()
    for (const r of reviewFilterRequests) {
      const loc = String(r?.user?.geofence_locations?.name || r?.user?.location_name || r?.location_name || "")
      if (loc) set.add(loc)
    }
    return Array.from(set).sort()
  }, [reviewFilterRequests])

  const allLeaveRanks: string[] = useMemo(() => {
  const set = new Set<string>()
  for (const r of reviewFilterRequests) {
    const rank = String(r?.user?.rank || r?.rank || "")
    if (rank) set.add(rank)
  }
  return Array.from(set).sort()
  }, [reviewFilterRequests])

  const allLeaveDepts: string[] = useMemo(() => {
  const set = new Set<string>()
    for (const r of reviewFilterRequests) {
      const dept = String(r?.user?.departments?.name || r?.user?.department_name || r?.department_name || "")
      if (dept) set.add(dept)
    }
    return Array.from(set).sort()
  }, [reviewFilterRequests])

  const isWaitingForRegionalManagerDecision = (request: any) => {
    const status = String(request?.status || "").toLowerCase().replace(/[\s-]+/g, "_")
    const stage = String(request?.workflow_stage || "").toLowerCase().replace(/[\s-]+/g, "_")
    const decision = String(request?.hod_decision || "").toLowerCase()
    return (status === "pending_regional_manager_approval" || stage === "pending_regional_manager_approval")
      && !["approved", "rejected", "changes_requested"].includes(decision)
  }

  const regionalForwardedPendingCount = useMemo(() => regionalForwardedRequests.filter((request: any) =>
    isWaitingForRegionalManagerDecision(request) && Boolean(getSavedRegionalReference(request)),
  ).length, [regionalForwardedRequests])

  const regionalForwardedMissingReferenceCount = useMemo(() => regionalForwardedRequests.filter((request: any) =>
    isWaitingForRegionalManagerDecision(request) && !getSavedRegionalReference(request),
  ).length, [regionalForwardedRequests])

  const regionalForwardedFiltered: any[] = useMemo(() => {
    const search = regionalForwardedSearch.trim().toLowerCase()
    return regionalForwardedRequests.filter((request: any) => {
      const startDate = String(request?.adjusted_start_date || request?.preferred_start_date || "")
      if (regionalForwardedMonthFilter !== "all" && startDate.slice(5, 7) !== regionalForwardedMonthFilter) return false
      if (!search) return true
      const user = request?.user || {}
      const haystack = [fmtName(user), user.employee_id, request.leave_type_key, request.memo_reference, getStatusLabel(String(request.status || ""))]
        .map((value) => String(value || "").toLowerCase())
      return haystack.some((value) => value.includes(search))
    }).sort((left: any, right: any) => {
      const leftDate = String(left?.adjusted_start_date || left?.preferred_start_date || "")
      const rightDate = String(right?.adjusted_start_date || right?.preferred_start_date || "")
      return leftDate.localeCompare(rightDate)
    })
  }, [regionalForwardedRequests, regionalForwardedMonthFilter, regionalForwardedSearch])
  const regionalForwardedPageSize = 25
  const regionalForwardedPageCount = Math.max(1, Math.ceil(regionalForwardedFiltered.length / regionalForwardedPageSize))
  const safeRegionalForwardedPage = Math.min(regionalForwardedPage, regionalForwardedPageCount)
  const visibleRegionalForwardedRequests = regionalForwardedFiltered.slice(
    (safeRegionalForwardedPage - 1) * regionalForwardedPageSize,
    safeRegionalForwardedPage * regionalForwardedPageSize,
  )

  const hrOfficeQueue: any[] = useMemo(() => {
    if (!data) return []
    const requests = (data.requests || []).filter((r: any) => {
      const status = String(r?.status || "")
      const leaveType = String(r?.leave_type_key || "").toLowerCase()
      const workflow = getLeaveWorkflowView({
        route: r?.workflow_route,
        workflowRoute: r?.workflow_route,
        status,
        workflowStage: r?.workflow_stage,
        leaveType: r?.leave_type_key,
        locationName: r?.location_name || r?.user?.location_name,
      })
      const isRegionalActionableStatus = status === "pending_regional_hr_office_review" || status === "pending_regional_hr_review"
      const isRegionalStaffSubmission = workflow.route === "regional" && ["pending_hod_review", "pending_hod", "submitted", "pending_review"].includes(status)
      const isForwardedToHrExecutive = status.toLowerCase() === "hr_office_forwarded"
      const isRegionalDateEditable = (REGIONAL_DATE_EDIT_STATUSES as string[]).includes(status)
      const isForwardedToRegionalManager = isRegionalManagerForwardedRequest(r, workflow.route)
      if (!((HR_OFFICE_PENDING_STATUSES as string[]).includes(status) || isForwardedToHrExecutive || (isRegionalHr && workflow.route === "regional" && (isRegionalActionableStatus || isRegionalStaffSubmission || isRegionalDateEditable)))) return false
      // Forwarded requests remain visible in the history tab, but never return to
      // the Regional HR action queue after the manager handoff.
      if (isRegionalHr && (workflow.route !== "regional" || isForwardedToRegionalManager || !(isRegionalActionableStatus || isRegionalStaffSubmission || isRegionalDateEditable))) return false
      return true
    })
    
  // Regional requests are routed through Regional HR before Regional Manager
  // review. Normalize legacy statuses for the Regional HR workspace display
  // while preserving the original status for API actions and audit history.
  const regionalRequests = isRegionalHr
  ? requests.map((r: any) => {
    // HR Records owns the reference. Keep the persisted reference on the same
    // row consumed by the Regional HR workspace so Memo Details is populated
    // automatically after HR Records saves it.
    const workflow = getLeaveWorkflowView({
      route: r?.workflow_route,
      workflowRoute: r?.workflow_route,
      status: r?.status,
      workflowStage: r?.workflow_stage,
      leaveType: r?.leave_type_key,
      locationName: r?.location_name || r?.user?.location_name,
    })
    const isUnroutedRegionalSubmission = workflow.route === "regional" && ["pending_hod_review", "pending_hod", "submitted", "pending_review"].includes(String(r.status || ""))
    const normalized = isUnroutedRegionalSubmission
      ? { ...r, workflow_status: r.status, workflow_route: "regional", workflow_stage: "pending_regional_hr_review", status: "pending_regional_hr_review" }
      : r
    return { ...normalized, memo_reference: normalized.memo_reference || normalized.reference_number || "" }
  })
  : requests

    // Enhance requests with outstanding leave data if available
    return regionalRequests.map((r: any) => {
      // For annual leave, try to get outstanding leave from the data
      if (String(r.leave_type_key || "").toLowerCase() === "annual") {
        const outstandingMap = data.outstandingLeaveMap || {}
        const outstanding = outstandingMap[String(r.user_id || "")]
        if (outstanding && outstanding > 0) {
          return { ...r, outstanding_leave_days: outstanding }
        }
      }
      return r
    })
  }, [data])

  const hrOfficeReturnedQueue = useMemo(
    () => hrOfficeQueue.filter(isHrExecutiveCorrectionReturn),
    [hrOfficeQueue],
  )

  useEffect(() => {
    if (!officeExpanded) return
    const request = hrOfficeQueue.find((row: any) => String(row.id) === String(officeExpanded))
    if (!request) return

    const requestId = String(request.id)
    const isAnnual = ["annual", "annual_leave"].includes(String(request.leave_type_key || "").toLowerCase())
    const start = String(officeAdjStart[requestId] || request.adjusted_start_date || request.preferred_start_date || "")
    const endOverride = String(officeAdjEnd[requestId] || "")
    const entitlement = Number(resolveEntitlementFromProfile(request.user || {}).annualLeaveDays || request.entitlement_days || request.annual_leave_days || request.requested_days || 0)
    const priorDays = Number(officePriorDays[requestId] || 0)
    const outstandingDays = Number(officeOutstandingDays[requestId] || 0)
    const travelDays = Number(officeTravelDays[requestId] || 0)
    const annualCalculation = isAnnual
      ? computeAnnualAdjustedEndDate(start, entitlement, priorDays, outstandingDays, travelDays, holidays.map((holiday) => holiday.holiday_date))
      : null
    const end = isAnnual
      ? endOverride || annualCalculation?.endDateIso || request.adjusted_end_date || request.preferred_end_date || ""
      : endOverride || request.adjusted_end_date || request.preferred_end_date || ""
    const holidayDates = holidays.map((holiday) => holiday.holiday_date)
    const days = isAnnual
      ? endOverride && start && end
        ? calculateWorkingDays(start, end, []).workingDays
        : Number(annualCalculation?.grantedDays || 0)
      : start && end
        ? calculateWorkingDays(start, end, holidayDates).workingDays
        : Number(request.adjusted_days || request.requested_days || 0)
    const current = { start, end: String(end), days }
    const previous = officeMemoDateSnapshots.current[requestId]
    const body = officeMemoBody[requestId]

    if (!previous) {
      officeMemoDateSnapshots.current[requestId] = current
      return
    }
    officeMemoDateSnapshots.current[requestId] = current
    if (!body || (previous.start === current.start && previous.end === current.end && previous.days === current.days)) return

    const synchronizedBody = syncMemoLeaveDates(body, previous, current)
    const nextMemoBody = isAnnual ? stripAnnualLeavePeriodSentence(synchronizedBody) : synchronizedBody
    if (nextMemoBody !== body) {
      setOfficeMemoBody((currentBodies) => ({ ...currentBodies, [requestId]: nextMemoBody }))
    }
  }, [officeExpanded, hrOfficeQueue, officeAdjStart, officeAdjEnd, officeHolidayDays, officePriorDays, officeOutstandingDays, officeTravelDays, holidays, officeMemoBody])

  const hrOfficeFilteredQueue: any[] = useMemo(() => {
    let rows = hrOfficeTab === "returned"
      ? [...hrOfficeReturnedQueue]
      : [...hrOfficeQueue]

    if (hrOfficeStatusFilter !== "all") {
      rows = rows.filter((r: any) => String(r?.status || "") === hrOfficeStatusFilter)
    }

    const search = hrOfficeSearch.trim().toLowerCase()
    if (search) {
      rows = rows.filter((r: any) => {
        const fullName = fmtName(r.user).toLowerCase()
        const employeeId = String(r?.user?.employee_id || "").toLowerCase()
        const leaveType = leaveTypeLabelShort(String(r?.leave_type_key || "")).toLowerCase()
        const status = getStatusLabel(String(r?.status || "")).toLowerCase()
        const rejectionNote = String(r?.hr_approval_note || "").toLowerCase()
        return (
          fullName.includes(search) ||
          employeeId.includes(search) ||
          leaveType.includes(search) ||
          status.includes(search) ||
          rejectionNote.includes(search)
        )
      })
    }

  if (hrOfficeTab !== "returned" && hrOfficeLocationFilter !== "all") {
  rows = rows.filter((r: any) => {
  const loc = String(r?.user?.geofence_locations?.name || r?.user?.location_name || r?.location_name || "")
  return loc === hrOfficeLocationFilter
  })
  }

  if (hrOfficeTab !== "returned" && hrOfficeRankFilter !== "all") {
  rows = rows.filter((r: any) => String(r?.user?.rank || r?.rank || "") === hrOfficeRankFilter)
  }

  if (hrOfficeAnnualMonthFilter !== "all") {
    rows = rows.filter((r: any) => {
      const leaveType = String(r?.leave_type_key || r?.leave_type || "").toLowerCase()
      const startDate = String(r?.adjusted_start_date || r?.preferred_start_date || r?.start_date || "")
      return leaveType.includes("annual") && startDate.slice(5, 7) === hrOfficeAnnualMonthFilter
    })
  }

  if (hrOfficeTab !== "returned" && hrOfficeDeptFilter !== "all") {
      rows = rows.filter((r: any) => {
        const dept = String(r?.user?.departments?.name || r?.user?.department_name || r?.department_name || "")
        return dept === hrOfficeDeptFilter
      })
    }

    const statusRank: Record<string, number> = {
      hod_approved: 0,
      manager_confirmed: 1,
    }

    rows.sort((a: any, b: any) => {
      if (hrOfficeSortBy === "oldest") {
        return new Date(String(a?.created_at || 0)).getTime() - new Date(String(b?.created_at || 0)).getTime()
      }
      if (hrOfficeSortBy === "longest") {
        return Number(b?.requested_days || 0) - Number(a?.requested_days || 0)
      }
      if (hrOfficeSortBy === "priority") {
        const left = statusRank[String(a?.status || "")] ?? 9
        const right = statusRank[String(b?.status || "")] ?? 9
        if (left !== right) return left - right
      }
      return new Date(String(b?.created_at || 0)).getTime() - new Date(String(a?.created_at || 0)).getTime()
    })

    return rows
  }, [hrOfficeQueue, hrOfficeReturnedQueue, hrOfficeTab, hrOfficeSearch, hrOfficeSortBy, hrOfficeStatusFilter, hrOfficeAnnualMonthFilter, hrOfficeLocationFilter, hrOfficeDeptFilter])

  const hrOfficeExportRows: any[] = useMemo(() => {
    if (!data) return []
    const search = hrOfficeSearch.trim().toLowerCase()
    const rows = ((isRegionalHr ? data.allRequests : data.requests) || []).filter((r: any) => {
      const loc = String(r?.user?.geofence_locations?.name || r?.user?.location_name || r?.location_name || "")
      const rank = String(r?.user?.rank || r?.rank || "")
      const dept = String(r?.user?.departments?.name || r?.user?.department_name || r?.department_name || "")
      if (hrOfficeLocationFilter !== "all" && loc !== hrOfficeLocationFilter) return false
      if (hrOfficeRankFilter !== "all" && rank !== hrOfficeRankFilter) return false
      if (hrOfficeDeptFilter !== "all" && dept !== hrOfficeDeptFilter) return false
  if (hrOfficeTab !== "returned" && hrOfficeAnnualMonthFilter !== "all") {
        const leaveType = String(r?.leave_type_key || r?.leave_type || "").toLowerCase()
        const startDate = String(r?.adjusted_start_date || r?.preferred_start_date || r?.start_date || "")
        if (!leaveType.includes("annual") || startDate.slice(5, 7) !== hrOfficeAnnualMonthFilter) return false
      }
      if (search) {
        const haystack = [fmtName(r.user), r?.user?.employee_id, leaveTypeLabelShort(String(r?.leave_type_key || "")), getStatusLabel(String(r?.status || ""))]
          .map((v) => String(v || "").toLowerCase())
        if (!haystack.some((v) => v.includes(search))) return false
      }
      return true
    })
    return rows.sort((a: any, b: any) => new Date(String(b?.created_at || 0)).getTime() - new Date(String(a?.created_at || 0)).getTime())
  }, [data, isRegionalHr, hrOfficeSearch, hrOfficeAnnualMonthFilter, hrOfficeLocationFilter, hrOfficeRankFilter, hrOfficeDeptFilter])

  const hrOfficeVisibleRows = useMemo(() => {
    const start = (hrOfficePage - 1) * hrOfficePageSize
    return hrOfficeFilteredQueue.slice(start, start + hrOfficePageSize)
  }, [hrOfficeFilteredQueue, hrOfficePage, hrOfficePageSize])

  const hrOfficeTotalPages = useMemo(() => {
    return Math.max(1, Math.ceil(hrOfficeFilteredQueue.length / hrOfficePageSize))
  }, [hrOfficeFilteredQueue.length, hrOfficePageSize])

  const allRequestsFiltered: any[] = useMemo(() => {
  if (isAdmin) return allRequestsSource
  if (!data) return []
  let rows = allRequestsSource.map((r: any) => {
  const rawStatus = String(r?.status || "")
  const isRegionalStaffSubmission = isRegionalHr && String(r?.workflow_route || "").toLowerCase() === "regional" && ["pending_hod_review", "pending_hod", "submitted", "pending_review"].includes(rawStatus)
  const normalized = isRegionalStaffSubmission
    ? { ...r, workflow_status: r.status, workflow_stage: "regional_hr_review", status: "pending_regional_hr_review" }
    : r
  return { ...normalized, memo_reference: normalized.memo_reference || normalized.reference_number || "" }
  })
  if (allRequestsStatusFilter !== "all") {
    rows = rows.filter((r: any) => String(r?.status || "") === allRequestsStatusFilter)
  }
    const search = allRequestsSearch.trim().toLowerCase()
    if (search) {
      rows = rows.filter((r: any) => {
        const name = [r?.user?.first_name, r?.user?.last_name].filter(Boolean).join(" ").toLowerCase()
        const empId = String(r?.user?.employee_id || "").toLowerCase()
        const lt = String(r?.leave_type_key || "").replace(/_/g, " ").toLowerCase()
        const st = String(r?.status || "").replace(/_/g, " ").toLowerCase()
        const reference = String(r?.memo_reference || r?.reference_number || "").toLowerCase()
        return name.includes(search) || empId.includes(search) || lt.includes(search) || st.includes(search) || reference.includes(search)
      })
    }
    if (allRequestsLocationFilter !== "all") {
      rows = rows.filter((r: any) => {
        const loc = String(r?.user?.geofence_locations?.name || r?.user?.location_name || r?.location_name || "")
        return loc === allRequestsLocationFilter
      })
    }
    if (allRequestsDeptFilter !== "all") {
      rows = rows.filter((r: any) => {
        const dept = String(r?.user?.departments?.name || r?.user?.department_name || r?.department_name || "")
        return dept === allRequestsDeptFilter
      })
    }
    if (allRequestsAnnualMonthFilter !== "all") {
      rows = rows.filter((r: any) => {
        const leaveType = String(r?.leave_type_key || r?.leave_type || "").toLowerCase()
        const startDate = String(r?.adjusted_start_date || r?.preferred_start_date || r?.start_date || "")
        return leaveType.includes("annual") && startDate.slice(5, 7) === allRequestsAnnualMonthFilter
      })
    }
    return rows.sort((a: any, b: any) => new Date(String(b?.created_at || 0)).getTime() - new Date(String(a?.created_at || 0)).getTime())
  }, [allRequestsSource, allRequestsSearch, allRequestsStatusFilter, allRequestsLocationFilter, allRequestsDeptFilter, allRequestsAnnualMonthFilter, isAdmin, data])
  
  const allRequestsTotalItems = isAdmin ? Number(adminAllRequestsData?.pagination?.totalCount || 0) : allRequestsFiltered.length
  const allRequestsTotalPages = isAdmin
    ? Math.max(1, Number(adminAllRequestsData?.pagination?.totalPages || 1))
    : Math.max(1, Math.ceil(allRequestsFiltered.length / allRequestsPageSize))
  const paginatedAllRequests = isAdmin
    ? allRequestsFiltered
    : allRequestsFiltered.slice((allRequestsPage - 1) * allRequestsPageSize, allRequestsPage * allRequestsPageSize)

  const hrOfficeAnalytics = useMemo(() => {
    if (analyticsData?.analytics) return analyticsData.analytics
    if (!data?.analytics) return EMPTY_HR_ANALYTICS
    return data.analytics
  }, [analyticsData, data])

  // ── Actions ─────────────────────────────────────────���────────���──────���

  const submitPlan = async () => {
    if (!leaveType) {
      toast({ title: "Missing leave type", description: "Please select a leave type.", variant: "destructive" })
      return
    }
    if (!startDate) {
      toast({ title: "Missing date", description: "Please select a start date.", variant: "destructive" })
      return
    }
    if (leaveType === "annual" && (startDate < annualPlanningYearStart || startDate > annualPlanningYearEnd)) {
      toast({ title: "Annual leave start date restricted", description: `Choose a start date between 1 January and 31 December ${annualPlanningYear}. The return date may fall in the following year.`, variant: "destructive" })
      return
    }
    if (!canBackdateLeaveApplication && startDate < todayIsoDate) {
      toast({ title: "Backdating restricted", description: "Staff cannot select past leave dates. Contact the HR Leave Office for backdated leave entry.", variant: "destructive" })
      return
    }
    if ((leaveType === "maternity" || leaveType === "paternity") && !maternityDeliveryDate) {
      toast({ title: "Missing delivery date", description: "Please provide the child delivery date.", variant: "destructive" })
      return
    }
    if ((leaveType === "maternity" || leaveType === "paternity") && !maternityMedicalReport && !maternityMedicalReportUrl) {
      toast({ title: "Proof required", description: leaveType === "paternity" ? "Please attach proof of the child delivery." : "Please attach the medical report.", variant: "destructive" })
      return
    }
    // End date is now auto-calculated, no manual validation needed
    // part_leave_days is auto-derived from computedDays, no manual input required
    // Staff signature is optional
    setSubmitting(true)
    setError(null)
    try {
      let reportUrl = maternityMedicalReportUrl
      if ((leaveType === "maternity" || leaveType === "paternity") && maternityMedicalReport) {
        setUploadingMaternityReport(true)
        const uploadBody = new FormData()
        uploadBody.append("file", maternityMedicalReport)
        uploadBody.append("folder", leaveType === "paternity" ? "paternity-delivery-proof" : "maternity-medical-reports")
        const uploadRes = await fetch("/api/upload", { method: "POST", body: uploadBody })
        const uploadJson = await uploadRes.json()
        if (!uploadRes.ok || !uploadJson.url) throw new Error(uploadJson.error || "Medical report upload failed")
        reportUrl = uploadJson.url
        setMaternityMedicalReportUrl(reportUrl)
        setUploadingMaternityReport(false)
      }
      if ((leaveType === "maternity" || leaveType === "paternity") && !reportUrl) {
        throw new Error(leaveType === "paternity" ? "Proof of child delivery is required before paternity leave can be saved." : "A medical report is required before maternity leave can be saved.")
      }
      const autoResumptionDate = computeReturnToWorkDate(endDate, holidays.map((holiday) => holiday.holiday_date), leaveType)
      const res = await fetch("/api/leave/planning", {
        method: editingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingId,
          leave_year_period: leaveYearPeriod,
          preferred_start_date: startDate,
          preferred_end_date: endDate || startDate,
          leave_type: leaveType,
          reason,
          resumption_date: autoResumptionDate,
          part_leave_days: leaveType === "part_leave" ? (computedDays || null) : null,
          maternity_delivery_type: leaveType === "maternity" ? maternityDeliveryType : null,
          delivery_date: (leaveType === "maternity" || leaveType === "paternity") ? maternityDeliveryDate : null,
          medical_report_url: (leaveType === "maternity" || leaveType === "paternity") ? reportUrl : null,
          user_signature_mode: signatureMode,
          user_signature_text: activeSig.text,
          user_signature_data_url: activeSig.dataUrl,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        if (json?.code === "LEAVE_DATE_OVERLAP" && json?.suggested_start_date && json?.suggested_end_date) {
          const useSuggestion = window.confirm(
            `${json.error}\n\nExisting request: ${json.conflict?.start_date || ""} to ${json.conflict?.end_date || ""}.\nSuggested next available dates: ${json.suggested_start_date} to ${json.suggested_end_date}.\n\nClick OK to use the suggested dates.`,
          )
          if (useSuggestion) {
            setStartDate(json.suggested_start_date)
            setEndDate(json.suggested_end_date)
          }
          throw new Error(json.error || "Selected dates overlap with an existing leave request")
        }
        if (json?.code === "SAME_MONTH_LEAVE_REQUEST") {
          throw new Error(json.error || "You already have a leave request of this type in the selected month.")
        }
        throw new Error(json.error || "Submission failed")
      }
      toast({
        title: editingId ? "Leave request updated" : "Leave request submitted",
        description: leaveType === "annual" ? `Return-to-work: ${computeReturnToWorkDate(endDate, holidays.map((holiday) => holiday.holiday_date), leaveType)}` : "Request submitted for HR approval",
      })
  setStartDate(""); setEndDate(""); setReason(""); setEditingId(null)
  setMaternityDeliveryType("normal"); setMaternityDeliveryDate(""); setMaternityMedicalReport(null); setMaternityMedicalReportUrl(null)
  setLeaveYearPeriod(getDefaultSelectedLeaveYearPeriod())
      setTypedSignature(""); setUploadedSigUrl(null); setDrawnSigUrl(null)
      setActiveTab("my-leaves")
      await loadData()
  } catch (e) {
  const message = e instanceof Error ? e.message : "Submission failed"
  setError(message.includes("findDuplicateLeaveRequestForYear is not defined")
    ? "You already have an active leave request for this leave year. Please review your existing request before submitting another one."
    : message)
    } finally {
      setSubmitting(false)
      setUploadingMaternityReport(false)
    }
  }

  const deletePlan = async (id: string) => {
    if (!confirm("Withdraw this leave request?")) return
    try {
      const res = await fetch("/api/leave/planning", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Delete failed")
      toast({ title: "Leave request withdrawn" })
      await loadData()
    } catch (e) {
      toast({ title: "Error", description: e instanceof Error ? e.message : "Delete failed", variant: "destructive" })
    }
  }

  const submitHodReview = async (reviewId: string, requestId: string) => {
    const action = hodAction[reviewId]
    if (!action) { toast({ title: "Select an action", variant: "destructive" }); return }
    if (action !== "approve" && !hodNote[reviewId]) {
      toast({ title: "Note required", description: "Please provide a note.", variant: "destructive" }); return
    }
    if ((action === "recommend_change" || action === "approve_adjusted") && (!hodAdjStart[reviewId] || !hodAdjEnd[reviewId])) {
      toast({ title: "Adjusted dates required", variant: "destructive" }); return
    }
    const requestForReview = (data?.requests || []).find((request: any) => request.id === requestId)
      || hodAssignedReviews.find((review: any) => String(review?.id || "") === reviewId)?.leave_plan_request
    const isRegionalAnnualRequest = String(requestForReview?.workflow_route || "").toLowerCase() === "regional"
      && ["annual", "annual_leave"].includes(String(requestForReview?.leave_type_key || "").toLowerCase())
    const persistedMemoReference = getSavedRegionalReference(requestForReview)
    const reviewMemoReference = isRegionalManager && isRegionalAnnualRequest
      ? persistedMemoReference
      : String(hodMemoReference[reviewId] || persistedMemoReference).trim()
    if (isRegionalManager && isRegionalAnnualRequest && (action === "approve" || action === "approve_adjusted") && !reviewMemoReference) {
      toast({ title: "Regional HR reference required", description: "Ask Regional HR to save the official reference before approving this annual leave.", variant: "destructive" })
      return
    }
    const approvalDateRequest = action === "approve_adjusted"
      ? { ...requestForReview, adjusted_start_date: hodAdjStart[reviewId] }
      : requestForReview
    if (isRegionalManager && isRegionalAnnualRequest && (action === "approve" || action === "approve_adjusted") && !isRegionalManagerApprovalWindowOpen(approvalDateRequest)) {
      const opensOn = getRegionalManagerApprovalOpensOn(approvalDateRequest)
      toast({ title: "Approval window not open", description: opensOn ? `Regional Manager actions open on ${fmtDate(opensOn)}.` : "Regional Manager actions open only within two months of the leave start date.", variant: "destructive" })
      return
    }

    // Mirror the server's leave-specific signature check for immediate feedback.
    // The review route remains authoritative if this pre-check cannot run.
    if ((action === "approve" || action === "approve_adjusted") && ["regional_manager", "regional_manager_officer"].includes(normalizedRole) && profile.id) {
      try {
        const signatureResponse = await fetch("/api/workflow/registry?domains=leave", { cache: "no-store" })
        const signatureState = await signatureResponse.json().catch(() => ({}))
        const savedSignature = signatureResponse.ok
          ? resolveRegionalManagerSignature(signatureState.profileSignature, signatureState.signatures || [])
          : null
        if (signatureResponse.ok && !savedSignature) {
          toast({ title: "Signature required", description: "Save a signature in Profile Settings or Leave Signature Settings before approving.", variant: "destructive" })
          return
        }
      } catch {
        // The review route performs the authoritative signature check.
      }
    }
    setHodSubmitting(reviewId)
    try {
      const res = await fetch("/api/leave/planning/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leave_plan_request_id: requestId,
          action,
          recommendation: hodNote[reviewId] || null,
          adjusted_preferred_start_date: hodAdjStart[reviewId] || null,
  adjusted_preferred_end_date: hodAdjEnd[reviewId] || null,
  memo_reference: reviewMemoReference || null,
  }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Review failed")
      if (json.warning) {
        toast({ title: "Review submitted — check entitlement", description: json.warning })
      } else {
        toast({ title: action === "approve_adjusted" ? "Adjusted dates approved" : "Review submitted" })
      }
      await loadData()
    } catch (e) {
      toast({ title: "Review error", description: e instanceof Error ? e.message : "Review failed", variant: "destructive" })
    } finally {
      setHodSubmitting(null)
    }
  }

  const submitRegionalManagerDisapproval = async () => {
    const request = regionalManagerDisapprovalReview?.leave_plan_request
    const reason = regionalManagerDisapprovalReason.trim()
    if (!request?.id) return
    if (reason.length < 10) {
      toast({ title: "Reason required", description: "Enter at least 10 characters explaining why approval is being reopened.", variant: "destructive" })
      return
    }

    setRegionalManagerDisapprovalSubmitting(true)
    try {
      const response = await fetch("/api/leave/planning/regional-manager-reopen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leavePlanRequestId: request.id, reason }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not reopen the approved leave request.")

      const returnedToRegionalHr = Boolean(result.returnedToRegionalHr)
      toast({
        title: returnedToRegionalHr ? "Returned to Regional HR" : "Approval reopened",
        description: returnedToRegionalHr
          ? "The official reference is missing. Regional HR must add it and forward the request before it can return to Ready for Approval."
          : "The request is back in Ready for Approval with its adjusted dates and HR reference preserved.",
      })
      setRegionalManagerDisapprovalReview(null)
      setRegionalManagerDisapprovalReason("")
      setHodReviewView(returnedToRegionalHr ? "approved" : "ready")
      setRegionalManagerReadyPage(1)
      await loadData()
    } catch (error) {
      toast({ title: "Could not reopen approval", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
    } finally {
      setRegionalManagerDisapprovalSubmitting(false)
    }
  }

  const returnMissingReferencesToRegionalHr = async () => {
    const reason = missingReferenceReturnReason.trim()
    const requestIds = Array.from(new Set(missingReferenceReturnIds.filter(Boolean)))
    if (requestIds.length === 0) return
    if (reason.length < 10) {
      toast({ title: "Reason required", description: "Enter at least 10 characters for the Regional HR return note.", variant: "destructive" })
      return
    }

    setMissingReferenceReturnSubmitting(true)
    try {
      const response = await fetch("/api/leave/planning/return-for-reference", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestIds, reason }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not return these requests to Regional HR.")
      toast({
        title: `${result.returnedCount || 0} request(s) returned to Regional HR`,
        description: result.conflictCount
          ? `${result.conflictCount} request(s) changed during processing and were left untouched. Refresh to review the remaining missing-reference items.`
          : "They will appear in the Regional Leave Office queue for the official reference to be added before forwarding again.",
      })
      setMissingReferenceReturnIds([])
      setMissingReferenceReturnReason("")
      setRegionalManagerMissingReferencePage(1)
      await loadData()
    } catch (error) {
      toast({ title: "Could not return requests", description: error instanceof Error ? error.message : "Please refresh and try again.", variant: "destructive" })
    } finally {
      setMissingReferenceReturnSubmitting(false)
    }
  }

  const openRegionalManagerMemoReview = (review: any) => {
    const request = review?.leave_plan_request
    if (!request) return
    const effectiveStart = String(request.adjusted_start_date || request.preferred_start_date || "")
    const effectiveEnd = String(request.adjusted_end_date || request.preferred_end_date || "")
    const priorDays = Math.max(0, Number(request.prior_leave_days_deducted ?? request.adjustment_breakdown?.prior_leave_days ?? 0))
    const holidayDates = holidays.map((holiday) => holiday.holiday_date)
    const explicitDeductions = request.prior_leave_days_deducted != null
      || request.adjustment_breakdown?.prior_leave_days != null
      ? priorDays
      : extractAlreadyEnjoyedDays(request.adjustment_reason || request.memo_draft_body)
    const daysAlreadyEnjoyed = Math.max(0, Number(explicitDeductions || 0))
    const outstandingDays = Math.max(0, Number(
      request.outstanding_leave_days_added
      ?? request.outstanding_leave_days
      ?? request.adjustment_breakdown?.outstanding_days
      ?? 0,
    ))
    const travellingDays = Math.max(0, Number(request.travelling_days_added ?? request.adjustment_breakdown?.travelling_days ?? 2))
    const entitlementProfile = resolveEntitlementFromProfile({
      ...(request.user || {}),
      staff_category: request.user?.staff_category || request.staff_category,
      position: request.user?.position || request.position,
    })
    const baseEntitlementDays = Math.max(0, Number(
      entitlementProfile?.annualLeaveDays
      || request.entitlement_days
      || request.leave_entitlement_days
      || request.requested_days
      || 0,
    ))
    const breakdown = calculateAnnualLeaveMemoBreakdown({
      baseEntitlementDays,
      daysAlreadyEnjoyed,
      outstandingDays,
      travellingDays,
    })
    const managerDateCalculation = calculateAnnualLeaveMemoDates({
      startDate: effectiveStart,
      entitlementDays: breakdown.baseEntitlementDays + breakdown.outstandingDays,
      grantedDays: breakdown.grantedDays,
      holidayDates,
    })
    const publicHolidayDaysAdded = managerDateCalculation.publicHolidayDays
    const entitledBase = breakdown.baseEntitlementDays + breakdown.daysAlreadyEnjoyed
    const defaultEntitledDays = entitledBase + breakdown.outstandingDays + breakdown.travellingDays + publicHolidayDaysAdded
    const defaultRemarks = [
      publicHolidayDaysAdded > 0 ? `${publicHolidayDaysAdded} public holiday day(s) added to the granted total` : "",
      priorDays > 0 ? `${priorDays} day(s) given/already enjoyed deducted` : "",
      breakdown.travellingDays > 0 ? `${breakdown.travellingDays} travelling day(s) added` : "",
      breakdown.outstandingDays > 0 ? `${breakdown.outstandingDays} outstanding day(s) added to entitlement` : "",
    ].filter(Boolean).join("; ") || "No day adjustment applied"
    const savedTable = request.adjustment_breakdown?.regional_manager_memo_table
    const savedThrough = normalizeMemoThrough(request.adjustment_breakdown?.memo_through)
    const savedTableEntitledDays = Number(savedTable?.entitled_days)
    const savedTableGrantedDays = Number(savedTable?.granted_days)
    const savedTableExpectedEnd = savedTable && isValidIsoDateValue(String(savedTable.start_date || ""))
      ? calculateAnnualLeaveMemoDates({
          startDate: String(savedTable.start_date),
          entitlementDays: savedTableEntitledDays,
          grantedDays: savedTableGrantedDays,
          holidayDates,
          grantedDaysIncludesPublicHolidays: true,
        }).endDate.toISOString().slice(0, 10)
      : ""
    const useSavedTable = Boolean(savedTable)
      && isRegionalManagerMemoTableSourceCurrent(request)
      && String(savedTable.start_date || "") === effectiveStart
      && Boolean(savedTable.end_date)
      && Number.isInteger(savedTableEntitledDays) && savedTableEntitledDays >= 0 && savedTableEntitledDays <= 365
      && Number.isInteger(savedTableGrantedDays) && savedTableGrantedDays >= 1 && savedTableGrantedDays <= 365
      && (savedTable.manual_granted_days_override === true
        || (savedTableGrantedDays === managerDateCalculation.grantedDays
          && String(savedTable.end_date || "").slice(0, 10) >= savedTableExpectedEnd))
    const tableEntitledDays = useSavedTable ? savedTableEntitledDays : defaultEntitledDays
    const tableGrantedDays = useSavedTable ? savedTableGrantedDays : managerDateCalculation.grantedDays
    const tableStartDate = String(useSavedTable ? savedTable.start_date || effectiveStart : effectiveStart)
    const tableDateCalculation = tableStartDate
      ? calculateAnnualLeaveMemoDates({
          startDate: tableStartDate,
          entitlementDays: tableEntitledDays,
          grantedDays: tableGrantedDays,
          daysAlreadyEnjoyed: 0,
          travellingDays: 0,
          holidayDates: holidays.map((holiday) => holiday.holiday_date),
          grantedDaysIncludesPublicHolidays: true,
        })
      : null
    const defaultPreviewEnd = tableDateCalculation?.endDate && !Number.isNaN(tableDateCalculation.endDate.getTime())
      ? tableDateCalculation.endDate.toISOString().slice(0, 10)
      : effectiveEnd
    const previewEnd = String(useSavedTable ? savedTable.end_date || defaultPreviewEnd : defaultPreviewEnd)
    const previewResume = isValidIsoDateValue(previewEnd)
      ? getNextWorkingDay(previewEnd, holidayDates).toISOString().slice(0, 10)
      : nextBusinessDateIso(previewEnd) || ""
    const entitledLabel = `${tableEntitledDays} day(s)`
    const remarks = String(useSavedTable ? savedTable.remarks || defaultRemarks : defaultRemarks)
    const previewRequest = {
      ...request,
      memo_preview_formula_days: managerDateCalculation.grantedDays,
      memo_preview_start_date: tableStartDate,
      memo_preview_end_date: previewEnd,
      memo_preview_days: tableGrantedDays,
      memo_preview_entitled_label: entitledLabel,
      memo_preview_remarks: remarks,
      memo_preview_return_date: previewResume,
      memo_preview_through: savedThrough,
    }
    const annualYear = String(tableStartDate).match(/^\d{4}/)?.[0] || String(new Date().getFullYear() + 1)
    const defaultMemo = {
      subject: `ANNUAL LEAVE ADVICE FOR ${annualYear}`,
      body: [
        `In accordance with COCOBOD's vacation leave policy, we wish to inform you that approval has been granted for you to proceed on your annual leave in respect of the year January to December ${annualYear}, with effect from ${fmtLongDate(tableStartDate)} to ${fmtLongDate(previewEnd)}.`,
        "Your leave details are shown below.",
      ].join("\n\n"),
      cc: permanentCcRecipients.join("\n"),
    }
    const savedSubject = String(request.memo_draft_subject || "").trim()
    const savedBody = String(request.memo_draft_body || "").trim()
    const isManagerDraft = ["regional_manager", "regional_manager_officer"].includes(
      String(request.memo_draft_last_edited_role || "").toLowerCase().trim().replace(/[\s-]+/g, "_"),
    )
    const containsInterimWorkflowText = /leave request received|workflow review|current stage\s*:/i.test(`${savedSubject}\n${savedBody}`)
    const useSavedDraft = isManagerDraft && !containsInterimWorkflowText
    const original = {
      subject: useSavedDraft && savedSubject
        ? savedSubject.replace(/(annual leave advice for\s+)\d{4}/i, `$1${annualYear}`)
        : defaultMemo.subject,
      body: useSavedDraft && savedBody ? savedBody : defaultMemo.body,
      cc: getAdditionalLeaveMemoCc(useSavedDraft ? request.memo_draft_cc || defaultMemo.cc : defaultMemo.cc, permanentCcRecipients),
    }
    const synchronizedBody = syncMemoLeaveDates(original.body, {
      start: effectiveStart,
      end: effectiveEnd,
      days: Number(request.adjusted_days ?? request.requested_days ?? 0),
    }, {
      start: tableStartDate,
      end: previewEnd,
      days: tableGrantedDays,
    })
    const annualYearBody = synchronizedBody.replace(/(respect of the year January to December\s+)\d{4}/i, `$1${annualYear}`)
    const completeMemoBody = stripAnnualLeavePeriodSentence(annualYearBody)

    setRegionalManagerMemoTable({
      entitledDays: String(tableEntitledDays),
      grantedDays: String(tableGrantedDays),
      startDate: tableStartDate,
      endDate: previewEnd,
      remarks,
    })
    setRegionalManagerMemoThrough(savedThrough)
    setRegionalManagerMemoReview({
      ...review,
      leave_plan_request: { ...previewRequest, memo_preview_has_saved_manager_draft: useSavedDraft },
    })
    setRegionalManagerMemoBase(original)
    setRegionalManagerMemoSubject(original.subject)
    setRegionalManagerMemoBody(completeMemoBody)
    setRegionalManagerMemoCc(original.cc)
  }
  const saveRegionalManagerMemoDraft = async (): Promise<boolean> => {
    const request = regionalManagerMemoReview?.leave_plan_request
    const memoSubject = regionalManagerMemoSubject.trim()
    const memoBody = regionalManagerMemoBody.trim()
    const memoCc = getAdditionalLeaveMemoCc(regionalManagerMemoCc, permanentCcRecipients)
    if (!request?.id) return false
    if (!memoSubject || !memoBody) {
      toast({ title: "Memo details required", description: "Enter a subject and memo body before saving the draft.", variant: "destructive" })
      return false
    }
    const entitledDays = Number(regionalManagerMemoTable.entitledDays)
    const grantedDays = Number(regionalManagerMemoTable.grantedDays)
    if (!Number.isInteger(entitledDays) || entitledDays < 0 || entitledDays > 365) {
      toast({ title: "Invalid entitlement figure", description: "Enter a whole number from 0 to 365 for entitled days.", variant: "destructive" })
      return false
    }
    if (!Number.isInteger(grantedDays) || grantedDays < 1 || grantedDays > 365) {
      toast({ title: "Invalid granted figure", description: "Enter a whole number from 1 to 365 for granted days.", variant: "destructive" })
      return false
    }
    if (regionalManagerMemoTable.remarks.length > 1000) {
      toast({ title: "Remarks too long", description: "Memo table remarks must be no more than 1,000 characters.", variant: "destructive" })
      return false
    }
    const memoThrough = validateMemoThrough(regionalManagerMemoThrough)
    if (!memoThrough) {
      toast({ title: "THRO details required", description: "Complete the title, organization, and office/region fields before saving.", variant: "destructive" })
      return false
    }

    setRegionalManagerMemoSaving(true)
    try {
      const response = await fetch("/api/leave/planning/memo-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leave_plan_request_id: request.id,
          memo_draft_subject: memoSubject,
          memo_draft_body: memoBody,
          memo_draft_cc: memoCc,
          memo_draft_through: memoThrough,
          memo_draft_table: {
            entitled_days: entitledDays,
            granted_days: grantedDays,
            remarks: regionalManagerMemoTable.remarks,
            manual_granted_days_override: grantedDays !== Number(request.memo_preview_formula_days ?? grantedDays),
          },
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not save the memo draft.")

      const savedMemo = { subject: memoSubject, body: memoBody, cc: getAdditionalLeaveMemoCc(memoCc, permanentCcRecipients) }
      const savedThrough = normalizeMemoThrough(result.memoThrough || memoThrough)
      const savedTable = result.memoTable || {
        entitled_days: entitledDays,
        granted_days: grantedDays,
        remarks: regionalManagerMemoTable.remarks,
        start_date: regionalManagerMemoTable.startDate,
        end_date: regionalManagerMemoTable.endDate,
        source_start_date: request.adjusted_start_date || request.preferred_start_date,
        source_end_date: request.adjusted_end_date || request.preferred_end_date,
      }
      setRegionalManagerMemoTable({
        entitledDays: String(savedTable.entitled_days),
        grantedDays: String(savedTable.granted_days),
        startDate: String(savedTable.start_date || regionalManagerMemoTable.startDate),
        endDate: String(savedTable.end_date || regionalManagerMemoTable.endDate),
        remarks: String(savedTable.remarks || ""),
      })
      setRegionalManagerMemoThrough(savedThrough)
      setRegionalManagerMemoBase(savedMemo)
      setRegionalManagerMemoSubject(savedMemo.subject)
      setRegionalManagerMemoBody(savedMemo.body)
      setRegionalManagerMemoCc(savedMemo.cc)
      setRegionalManagerMemoReview((current: any) => current?.leave_plan_request
        ? {
            ...current,
            leave_plan_request: {
              ...current.leave_plan_request,
              adjustment_breakdown: {
                ...(current.leave_plan_request.adjustment_breakdown || {}),
                regional_manager_memo_table: savedTable,
                memo_through: savedThrough,
              },
              memo_preview_through: savedThrough,
              memo_preview_start_date: String(savedTable.start_date || regionalManagerMemoTable.startDate),
              memo_preview_end_date: String(savedTable.end_date || regionalManagerMemoTable.endDate),
              memo_preview_days: Number(savedTable.granted_days),
              memo_preview_entitled_label: `${Number(savedTable.entitled_days)} day(s)`,
              memo_preview_remarks: String(savedTable.remarks || "No day adjustment applied"),
              memo_draft_subject: memoSubject,
              memo_draft_body: memoBody,
              memo_draft_cc: memoCc,
              memo_draft_last_edited_at: result.savedAt || new Date().toISOString(),
              memo_draft_last_edited_role: normalizedRole,
            },
          }
        : current)
      toast({ title: "Memo draft saved", description: "The draft is saved without approving or signing the leave." })
      await loadData()
      return true
    } catch (error) {
      toast({ title: "Could not save memo draft", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
      return false
    } finally {
      setRegionalManagerMemoSaving(false)
    }
  }

  const saveDistrictDates = async (requestId: string) => {
    const start = districtStart[requestId]
    const end = districtEnd[requestId]
    const reason = districtReason[requestId]?.trim()
    if (!start || !end) { toast({ title: "Dates required", description: "Enter both start and end dates.", variant: "destructive" }); return }
    if (!reason) { toast({ title: "Reason required", description: "Explain why the leave dates are being changed.", variant: "destructive" }); return }
    setDistrictSaving(requestId)
    try {
      const res = await fetch("/api/leave/planning/adjust-dates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ leave_plan_request_id: requestId, start_date: start, end_date: end, reason }) })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(payload.error || "Could not save adjusted dates")
      toast({ title: "Leave dates updated", description: "The staff member has been notified. Your dates stand and now show everywhere." })
      setDistrictDateEditing(null)
      await loadData()
    } catch (error) { toast({ title: "Date update failed", description: error instanceof Error ? error.message : "Could not save adjusted dates", variant: "destructive" }) }
    finally { setDistrictSaving(null) }
  }

  const saveOriginalLeaveDates = async (requestId: string, start: string, end: string) => {
    const reason = String(officeReason[requestId] || "").trim()
    if (!start || !end) {
      toast({ title: "Dates required", description: "Enter both the original start and end dates.", variant: "destructive" })
      return
    }
    if (reason.length < 5) {
      toast({ title: "Reason required", description: "Enter the reason for changing the dates in the adjustment reason field (at least 5 characters).", variant: "destructive" })
      return
    }
    setOfficeSubmitting(requestId)
    try {
      const res = await fetch("/api/leave/annual-dates", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leave_plan_request_id: requestId, adjusted_start_date: start, adjusted_end_date: end, reason }),
      })
    const payload = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(payload.error || "Could not update the original dates")
    const request = hrOfficeQueue.find((row: any) => String(row.id) === requestId)
    const previousMemoDates = officeMemoDateSnapshots.current[requestId] || {
      start: String(officeAdjStart[requestId] || request?.adjusted_start_date || request?.preferred_start_date || ""),
      end: String(officeAdjEnd[requestId] || request?.adjusted_end_date || request?.preferred_end_date || ""),
      days: Number(request?.adjusted_days || request?.requested_days || 0),
    }
    const newDays = Math.max(0, Math.floor((new Date(`${end}T00:00:00`).getTime() - new Date(`${start}T00:00:00`).getTime()) / 86400000) + 1)
    const nextMemoDates = { start, end, days: newDays }
    const memoRequest = request ? { ...request, adjusted_start_date: previousMemoDates.start, adjusted_end_date: previousMemoDates.end, adjusted_days: previousMemoDates.days, requested_days: previousMemoDates.days } : null
    const currentMemoBody = officeMemoBody[requestId] || (memoRequest ? buildMemoTemplate(memoRequest).body : "")
    const synchronizedBody = syncMemoLeaveDates(currentMemoBody, previousMemoDates, nextMemoDates)
    const completeMemoBody = ["annual", "annual_leave"].includes(String(request?.leave_type_key || "").toLowerCase())
      ? stripAnnualLeavePeriodSentence(synchronizedBody)
      : synchronizedBody
    setOfficeMemoBody((current) => ({ ...current, [requestId]: completeMemoBody }))
    setOfficeAdjStart((current) => ({ ...current, [requestId]: start }))
    setOfficeAdjEnd((current) => ({ ...current, [requestId]: end }))
    officeMemoDateSnapshots.current[requestId] = nextMemoDates
    toast({ title: "Original dates updated", description: "The staff member was notified, and the memo dates were refreshed." })
    await loadData()
    } catch (error) {
      toast({ title: "Date update failed", description: error instanceof Error ? error.message : "Could not update the original dates", variant: "destructive" })
    } finally {
      setOfficeSubmitting(null)
    }
  }

  const saveRegionalDatesForStaff = async (requestId: string) => {
    const request = hrOfficeQueue.find((row: any) => String(row.id) === requestId)
    if (!request || !isRegionalHr || !["pending_regional_hr_review", "pending_regional_hr_office_review"].includes(String(request.status || ""))) {
      toast({ title: "Request is not in the Regional HR stage", variant: "destructive" })
      return
    }
    const start = String(officeAdjStart[requestId] || request.adjusted_start_date || request.preferred_start_date || "")
    const leaveType = String(request.leave_type_key || "").toLowerCase()
    const isAnnual = ["annual", "annual_leave"].includes(leaveType)
    const annualEntitlement = Number(request.entitlement_days || request.annual_leave_days || request.requested_days || 0)
    const annualEnd = isAnnual
      ? computeAnnualAdjustedEndDate(
          start,
          annualEntitlement,
          Number(officePriorDays[requestId] || 0),
          Number(officeOutstandingDays[requestId] || 0),
          Number(officeTravelDays[requestId] || 0),
          holidays.map((holiday) => holiday.holiday_date),
        )?.endDateIso
      : ""
    const end = String(officeAdjEnd[requestId] || annualEnd || request.adjusted_end_date || request.preferred_end_date || "")
    const outstandingDays = Math.max(0, Number(officeOutstandingDays[requestId] || 0))
    const baseReason = String(officeReason[requestId] || "").trim()
    const reason = outstandingDays > 0
      ? `${baseReason || "Annual leave adjustment"} ${outstandingDays} outstanding day(s) added to entitlement.`
      : baseReason

    if (!start || !end || end < start) {
      toast({ title: "Valid adjusted dates required", variant: "destructive" })
      return
    }
    if (reason.length < 5) {
      toast({ title: "Reason required", description: "Enter at least 5 characters to explain the date change.", variant: "destructive" })
      return
    }

    setOfficeSubmitting(requestId)
    try {
      const response = await fetch("/api/leave/planning/adjust-dates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leave_plan_request_id: requestId, start_date: start, end_date: end, reason }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not save the adjusted dates.")
      toast({
        title: "Staff dates updated",
        description: "The revised dates are now on the staff request. It remains in Regional HR; forward it only when Regional Manager final approval and signing are needed.",
      })
      setOfficeExpanded(null)
      await loadData()
    } catch (error) {
      toast({ title: "Date update failed", description: error instanceof Error ? error.message : "Could not save the adjusted dates.", variant: "destructive" })
    } finally {
      setOfficeSubmitting(null)
    }
  }

  const saveForwardedRegionalReference = async (requestId: string) => {
    const request = regionalForwardedRequests.find((row: any) => String(row.id) === requestId)
      || allRequestsSource.find((row: any) => String(row.id) === requestId)
    const memoReference = getSavedRegionalReference({ memo_reference: regionalReferenceValue })
    const reason = regionalReferenceReason.trim()
    if (!isRegionalHr || !request || !isRegionalManagerForwardedRequest(request) || isRegionalManagerApprovalFinalized(request)) {
      toast({ title: "This request is no longer awaiting Regional Manager approval.", variant: "destructive" })
      return
    }
    if (!memoReference) {
      toast({ title: "Official reference required", description: "Enter a valid Regional HR memo reference.", variant: "destructive" })
      return
    }
    if (reason.length < 5) {
      toast({ title: "Correction reason required", description: "Explain the reference correction in at least 5 characters.", variant: "destructive" })
      return
    }

    setOfficeSubmitting(requestId)
    try {
      const response = await fetch("/api/leave/regional-reference", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leave_plan_request_id: requestId, memo_reference: memoReference, reason }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not correct the official memo reference.")
      toast({
        title: result.changed === false ? "Reference unchanged" : "Official memo reference corrected",
        description: result.changed === false
          ? "The saved reference is already current."
          : "The updated reference is now shared by Regional HR, manager review, and the memo download.",
      })
      setRegionalReferenceEditingId(null)
      setRegionalReferenceReason("")
      await loadData()
    } catch (error) {
      toast({ title: "Reference correction failed", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
    } finally {
      setOfficeSubmitting(null)
    }
  }

  const saveForwardedRegionalThrough = async (requestId: string) => {
    const request = regionalForwardedRequests.find((row: any) => String(row.id) === requestId)
      || allRequestsSource.find((row: any) => String(row.id) === requestId)
    const leaveType = String(request?.leave_type_key || "").toLowerCase().replace(/_/g, " ")
    const isAnnualRegionalMemo = ["annual", "annual leave"].includes(leaveType)
    const memoThrough = validateMemoThrough(officeMemoThrough[requestId] || normalizeMemoThrough(request?.adjustment_breakdown?.memo_through))
    const reason = regionalThroughReason.trim()
    if (!isRegionalHr || !request || !isAnnualRegionalMemo || !isRegionalManagerForwardedRequest(request) || String(request.status || "").toLowerCase().includes("reject")) {
      toast({ title: "This request is no longer available for Through correction.", variant: "destructive" })
      return
    }
    if (!memoThrough) {
      toast({ title: "THRO details required", description: "Complete the title, organization, and office/region fields.", variant: "destructive" })
      return
    }
    if (reason.length < 5) {
      toast({ title: "Correction reason required", description: "Explain the Through correction in at least 5 characters.", variant: "destructive" })
      return
    }

    setOfficeSubmitting(requestId)
    try {
      const response = await fetch("/api/leave/regional-memo-through", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leave_plan_request_id: requestId, memo_through: memoThrough, reason }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not correct the memo Through section.")
      if (result.memo_through) {
        setOfficeMemoThrough((current) => ({ ...current, [requestId]: normalizeMemoThrough(result.memo_through) }))
      }
      setRegionalThroughEditingId(null)
      setRegionalThroughReason("")
      toast({
        title: result.changed === false ? "Through section unchanged" : "Through section corrected",
        description: result.changed === false ? "The saved routing lines are already current." : "The memo copy now uses the corrected Through section. The approval status was not changed.",
      })
      await loadData()
    } catch (error) {
      toast({ title: "Through correction failed", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
    } finally {
      setOfficeSubmitting(null)
    }
  }

  const saveForwardedRegionalChanges = async (requestId: string) => {
    const request = regionalForwardedRequests.find((row: any) => String(row.id) === requestId)
      || allRequestsSource.find((row: any) => String(row.id) === requestId)
    if (!isRegionalHr || !request || !isRegionalManagerForwardedRequest(request) || isRegionalManagerApprovalFinalized(request)) {
      toast({ title: "This request is no longer awaiting Regional Manager approval.", variant: "destructive" })
      return
    }
    const start = String(officeAdjStart[requestId] || request.adjusted_start_date || request.preferred_start_date || "")
    const end = String(officeAdjEnd[requestId] || request.adjusted_end_date || request.preferred_end_date || "")
    const reason = String(officeReason[requestId] || "").trim()
    const reference = getSavedRegionalReference({
      memo_reference: officeRefNumber[requestId] || request.memo_reference,
      reference_number: request.reference_number,
    })
    if (!start || !end || end < start) {
      toast({ title: "Valid adjusted dates required", variant: "destructive" })
      return
    }
    if (!reference) {
      toast({ title: "Regional HR reference required", description: "Save a valid official reference before updating this forwarded request.", variant: "destructive" })
      return
    }
    if (reason.length < 5) {
      toast({ title: "Reason required", description: "Explain the date or reference correction (at least 5 characters).", variant: "destructive" })
      return
    }

    setOfficeSubmitting(requestId)
    try {
      const response = await fetch("/api/leave/annual-dates", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leave_plan_request_id: requestId,
          adjusted_start_date: start,
          adjusted_end_date: end,
          memo_reference: reference,
          reason,
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not update this forwarded leave.")
      toast({ title: "Forwarded request updated", description: "Regional HR changes and the saved reference are now available to the Regional Manager." })
      setRegionalForwardedEditingId(null)
      await loadData()
    } catch (error) {
      toast({ title: "Could not update forwarded request", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
    } finally {
      setOfficeSubmitting(null)
    }
  }

  const saveAndForwardRegionalAnnualFromAllRequests = async (requestId: string) => {
    const request = allRequestsSource.find((row: any) => String(row.id) === requestId)
    const leaveType = String(request?.leave_type_key || "").toLowerCase()
    const start = String(officeAdjStart[requestId] || request?.adjusted_start_date || request?.preferred_start_date || "")
    const end = String(officeAdjEnd[requestId] || request?.adjusted_end_date || request?.preferred_end_date || "")
    const reason = String(officeReason[requestId] || "").trim()
    const reference = getSavedRegionalReference({
      memo_reference: officeRefNumber[requestId] || request?.memo_reference,
      reference_number: request?.reference_number,
    })
    const status = String(request?.status || "").toLowerCase().replace(/[\s-]+/g, "_")
    const workflowStage = String(request?.workflow_stage || "").toLowerCase().replace(/[\s-]+/g, "_")
    const isRegionalAnnual = String(request?.workflow_route || "").toLowerCase() === "regional"
      && ["annual", "annual_leave"].includes(leaveType)
    const regionalHrActionableStatuses = ["pending_regional_hr_review", "pending_regional_hr_office_review", "regional_changes_requested", "pending_hod_review", "pending_hod", "submitted", "pending_review"]
    const isRegionalHrStage = regionalHrActionableStatuses.includes(status)
      || ["pending_regional_hr_review", "pending_regional_hr_office_review", "regional_hr_review"].includes(workflowStage)

    if (!request || !isRegionalHr || !isRegionalAnnual || isRegionalManagerApprovalFinalized(request)) {
      toast({ title: "This annual leave is no longer editable by Regional HR.", variant: "destructive" })
      return
    }
    if (!start || !end || end < start) {
      toast({ title: "Valid adjusted dates required", variant: "destructive" })
      return
    }
    if (!reference) {
      toast({ title: "Regional HR reference required", description: "Enter the official reference before sending this request to the Regional Manager.", variant: "destructive" })
      return
    }
    if (reason.length < 5) {
      toast({ title: "Adjustment reason required", description: "Enter at least 5 characters to explain the date or reference update.", variant: "destructive" })
      return
    }

    if (isRegionalManagerForwardedRequest(request)) {
      await saveForwardedRegionalChanges(requestId)
      return
    }
    if (!isRegionalHrStage) {
      toast({ title: "Request is not awaiting Regional HR review", description: "Only Regional HR-stage requests can be forwarded from this view.", variant: "destructive" })
      return
    }

    setOfficeSubmitting(requestId)
    try {
      const response = await fetch("/api/leave/planning/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leave_plan_request_id: requestId,
          action: "forward_to_regional_manager",
          recommendation: reason,
          adjusted_preferred_start_date: start,
          adjusted_preferred_end_date: end,
          memo_reference: reference,
          adjustment_breakdown: request.adjustment_breakdown || {},
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not forward this leave to the Regional Manager.")
      toast({
        title: result.warning ? "Forwarded — check entitlement" : "Forwarded to Regional Manager",
        description: result.warning || "Dates and the Regional HR reference are saved for final approval.",
      })
      setRegionalForwardedEditingId(null)
      await loadData()
    } catch (error) {
      toast({ title: "Could not forward annual leave", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
    } finally {
      setOfficeSubmitting(null)
    }
  }

  const saveHrOfficeMemoDraft = async (requestId: string, draftOverride?: { subject: string; body: string; table?: OfficeMemoTableDraft }): Promise<boolean> => {
    const request = hrOfficeQueue.find((row: any) => String(row.id) === String(requestId))
    if (!request) return false

    const leaveType = String(request.leave_type_key || "").toLowerCase()
    const isAnnualLeave = leaveType === "annual" || leaveType === "annual_leave"
    const tableOverride = isAnnualLeave ? draftOverride?.table : undefined
    if (tableOverride && (
      !tableOverride.entitled_label.trim() || tableOverride.entitled_label.length > 160
      || !Number.isInteger(tableOverride.granted_days) || tableOverride.granted_days < 1 || tableOverride.granted_days > 365
      || !isValidIsoDateValue(tableOverride.start_date) || !isValidIsoDateValue(tableOverride.end_date)
      || tableOverride.end_date < tableOverride.start_date || tableOverride.remarks.length > 1000
    )) {
      toast({ title: "Memo table fields are invalid", description: "Check the entitlement label, granted days, date range, and remarks before saving.", variant: "destructive" })
      return false
    }
    const startDate = String(tableOverride?.start_date || officeAdjStart[requestId] || request.adjusted_start_date || request.preferred_start_date || "")
    const legacyHolidayDays = Math.max(0, Number(officeHolidayDays[requestId] || 0))
    const priorDays = Math.max(0, Number(officePriorDays[requestId] || 0))
    const outstandingDays = Math.max(0, Number(officeOutstandingDays[requestId] || 0))
    const travellingDays = Math.max(0, Number(officeTravelDays[requestId] || 0))
    const entitlementDays = Number(
      resolveEntitlementFromProfile(request.user || {}).annualLeaveDays
      || request.entitlement_days
      || request.annual_leave_days
      || request.requested_days
      || 0,
    )
    const holidayDates = holidays.map((holiday) => holiday.holiday_date)
    const annualCalculation = isAnnualLeave
      ? computeAnnualAdjustedEndDate(startDate, entitlementDays, priorDays, outstandingDays, travellingDays, holidayDates)
      : null
    const endOverride = String(tableOverride?.end_date || officeAdjEnd[requestId] || "")
    const endDate = isAnnualLeave
      ? endOverride || annualCalculation?.endDateIso || request.adjusted_end_date || request.preferred_end_date || ""
      : endOverride || request.adjusted_end_date || request.preferred_end_date || ""
    const publicHolidayDaysAdded = isAnnualLeave
      ? countPublicHolidayDaysInRange(startDate, endDate, holidayDates)
      : 0
    if (!startDate || !endDate) {
      toast({ title: "Adjusted dates required", description: "Enter the adjusted start and end dates before saving the memo draft.", variant: "destructive" })
      return false
    }

    const savedTableCandidate = officeMemoTableDrafts[requestId] || request.adjustment_breakdown?.office_memo_table
    const calculatedDays = isAnnualLeave
      ? (endOverride && startDate && endDate
          ? calculateWorkingDays(startDate, endDate, []).workingDays
          : Number(annualCalculation?.grantedDays || 0))
      : Math.max(0, calculateWorkingDays(startDate, endDate, holidayDates).workingDays - legacyHolidayDays - priorDays + travellingDays)
    const savedTableIsCurrent = isAnnualLeave && isOfficeMemoTableCurrent(request, savedTableCandidate, startDate, endDate, {
      holiday: isAnnualLeave ? 0 : legacyHolidayDays,
      prior: priorDays,
      outstanding: outstandingDays,
      travel: travellingDays,
      calculatedGrantedDays: calculatedDays,
    })
    const finalDays = tableOverride?.granted_days ?? (savedTableIsCurrent ? Number(savedTableCandidate.granted_days) : calculatedDays)
    const previousDates = officeMemoDateSnapshots.current[requestId] || {
      start: String(request.adjusted_start_date || request.preferred_start_date || ""),
      end: String(request.adjusted_end_date || request.preferred_end_date || ""),
      days: Number(request.adjusted_days || request.requested_days || 0),
    }
    const currentDates = { start: startDate, end: endDate, days: finalDays }
    const previewRequest = {
      ...request,
      adjusted_start_date: startDate,
      adjusted_end_date: endDate,
      adjusted_days: finalDays,
      requested_days: finalDays,
      adjustment_reason: officeReason[requestId] || request.adjustment_reason || "",
      outstanding_leave_days_added: outstandingDays,
      holiday_days_deducted: isAnnualLeave ? 0 : legacyHolidayDays,
      travelling_days_added: travellingDays,
      prior_leave_days_deducted: priorDays,
      adjustment_breakdown: {
        ...(request.adjustment_breakdown || {}),
        public_holiday_days: isAnnualLeave ? 0 : legacyHolidayDays,
        public_holiday_days_added: publicHolidayDaysAdded,
      },
    }
    const defaultMemo = buildMemoTemplate(previewRequest)
    const year = isAnnualLeave
      ? resolveAnnualLeaveAdviceYear(startDate, request.leave_year_period)
      : ""
    const savedSubject = draftOverride?.subject
      || officeMemoSubject[requestId]
      || request.memo_draft_subject
      || request.memo_subject
      || defaultMemo.subject
    const savedBody = draftOverride?.body
      || officeMemoBody[requestId]
      || request.memo_draft_body
      || request.memo_body
      || defaultMemo.body
    const safeSubject = pickFinalMemoField(savedSubject, defaultMemo.subject, savedSubject, savedBody)
    const safeBody = pickFinalMemoField(savedBody, defaultMemo.body, savedSubject, savedBody)
    const annualContent = isAnnualLeave ? normalizeAnnualLeaveMemoContent(year, safeSubject, safeBody) : null
    const memoSubject = annualContent?.subject || safeSubject
    const rawMemoBody = annualContent?.body || safeBody
    const synchronizedMemoBody = syncMemoLeaveDates(rawMemoBody, previousDates, currentDates)
    const memoBody = isAnnualLeave ? stripAnnualLeavePeriodSentence(synchronizedMemoBody) : synchronizedMemoBody
    const memoThrough = validateMemoThrough(resolveOfficeMemoThrough(request, officeMemoThrough[requestId] || request.adjustment_breakdown?.memo_through))
    if (!memoThrough) {
      toast({ title: "THRO details required", description: "Complete the title, organization, and office/region fields before saving.", variant: "destructive" })
      return false
    }

    const memoTablePayload: OfficeMemoTableDraft | null | undefined = tableOverride
      ? { ...tableOverride, start_date: startDate, end_date: endDate, granted_days: finalDays }
      : savedTableIsCurrent
        ? { ...savedTableCandidate, start_date: startDate, end_date: endDate, granted_days: finalDays } as OfficeMemoTableDraft
        : savedTableCandidate
          ? null
          : undefined

    setOfficeMemoSaving(requestId)
    try {
      const response = await fetch("/api/leave/planning/hr-office/memo-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leave_plan_request_id: requestId,
          adjusted_start_date: startDate,
          adjusted_end_date: endDate,
          adjusted_days: finalDays,
          adjustment_reason: officeReason[requestId] || request.adjustment_reason || "",
          outstanding_leave_days_added: outstandingDays,
          holiday_days_deducted: isAnnualLeave ? 0 : legacyHolidayDays,
          public_holiday_days_added: publicHolidayDaysAdded,
          travelling_days_added: travellingDays,
          prior_leave_days_deducted: priorDays,
          memo_draft_subject: memoSubject,
          memo_draft_body: memoBody,
          memo_draft_cc: getAdditionalLeaveMemoCc(officeMemoCc[requestId], permanentCcRecipients),
          memo_through: memoThrough,
          memo_draft_table: memoTablePayload,
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not save memo draft.")
      setOfficeMemoSubject((current) => ({ ...current, [requestId]: String(result.memoSubject || memoSubject) }))
      setOfficeMemoBody((current) => ({ ...current, [requestId]: String(result.memoBody || memoBody) }))
      setOfficeMemoCc((current) => ({ ...current, [requestId]: getAdditionalLeaveMemoCc(result.memoCc || officeMemoCc[requestId], permanentCcRecipients) }))
      setOfficeMemoThrough((current) => ({ ...current, [requestId]: normalizeMemoThrough(result.memoThrough || memoThrough) }))
      if (memoTablePayload) {
        const savedTable = result.memoTable || memoTablePayload
        setOfficeMemoTableDrafts((current) => ({ ...current, [requestId]: savedTable }))
        setOfficeAdjStart((current) => ({ ...current, [requestId]: startDate }))
        setOfficeAdjEnd((current) => ({ ...current, [requestId]: endDate }))
      } else {
        setOfficeMemoTableDrafts((current) => {
          const next = { ...current }
          delete next[requestId]
          return next
        })
      }
      officeMemoDateSnapshots.current[requestId] = currentDates
      toast({ title: "Memo draft saved", description: "The draft and adjusted leave values are saved without forwarding to HR Executive." })
      await loadData()
      return true
    } catch (error) {
      toast({ title: "Could not save memo draft", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
      return false
    } finally {
      setOfficeMemoSaving(null)
    }
  }

  const submitHrOfficeReview = async (requestId: string, forwardToHrExecutiveId?: string) => {
    const request = hrOfficeQueue.find(r => r.id === requestId)
    const currentOfficeMemoTable = officeMemoTableDrafts[requestId] || request?.adjustment_breakdown?.office_memo_table
    const adjStart = officeAdjStart[requestId] || request?.adjusted_start_date || request?.preferred_start_date || ""
    const rsn = officeReason[requestId]
  const leaveType = String(request?.leave_type_key || "").toLowerCase()
  const isAnnualLeave = leaveType === "annual" || leaveType === "annual_leave"
  const outstandingDays = isAnnualLeave ? Math.max(0, Number(officeOutstandingDays[requestId] || 0)) : 0
    // Annual leave defaults to the shared entitlement calculation; an explicit HR Office
    // end-date exception is persisted and used by the preview and final PDF.
    const annualHolidayDeducted = isAnnualLeave ? 0 : Number(officeHolidayDays[requestId] || 0)
    const annualPriorDeducted = Number(officePriorDays[requestId] || 0)
    const annualTravelAdded = Number(officeTravelDays[requestId] || 0)
    const annualEntitlementDays = Number(resolveEntitlementFromProfile(request?.user || {}).annualLeaveDays || request?.entitlement_days || request?.annual_leave_days || request?.requested_days || 0)
    const annualHolidayDates = holidays.map((holiday) => holiday.holiday_date)
    const annualCalc = isAnnualLeave
      ? computeAnnualAdjustedEndDate(adjStart, annualEntitlementDays, annualPriorDeducted, outstandingDays, annualTravelAdded, annualHolidayDates)
      : null
    // HR Leave Office / Regional HR Office may type an end date directly to override the
    // auto-calculated one — e.g. an approved exception that legitimately exceeds entitlement.
    // The auto-calculated value is only the default; a manual edit always wins.
    const annualEndOverride = isAnnualLeave ? (officeAdjEnd[requestId] || "") : ""
    const adjEnd = isAnnualLeave ? (annualEndOverride || annualCalc?.endDateIso || "") : officeAdjEnd[requestId]
    const annualHolidayDaysAdded = isAnnualLeave && adjStart && adjEnd
      ? countPublicHolidayDaysInRange(adjStart, adjEnd, annualHolidayDates)
      : 0
    const tableGrantedDays = Number(currentOfficeMemoTable?.granted_days)
    const tableMatchesForwardDates = isAnnualLeave && isOfficeMemoTableCurrent(request, currentOfficeMemoTable, adjStart, adjEnd, {
      holiday: annualHolidayDeducted,
      prior: annualPriorDeducted,
      outstanding: outstandingDays,
      travel: annualTravelAdded,
      calculatedGrantedDays: Number(annualCalc?.grantedDays || 0),
    })
    const annualAdjustmentRemark = isAnnualLeave
      ? [
          String(rsn || "").trim(),
          outstandingDays > 0 ? `${outstandingDays} outstanding day(s) added to entitlement.` : "",
          annualHolidayDaysAdded > 0 ? `${annualHolidayDaysAdded} public holiday day(s) added to the granted total.` : "",
        ].filter(Boolean).join(" ")
      : String(rsn || "").trim()
    const regionalMemoReference = String(
      officeRefNumber[requestId] || request?.memo_reference || request?.reference_number || "",
    ).trim()
    const memoThrough = validateMemoThrough(resolveOfficeMemoThrough(request, officeMemoThrough[requestId] || request?.adjustment_breakdown?.memo_through))
    if (!memoThrough) {
      toast({ title: "THRO details required", description: "Complete the title, organization, and office/region fields before forwarding.", variant: "destructive" })
      return
    }

    if (!adjStart || !adjEnd) { toast({ title: "Adjusted dates required", variant: "destructive" }); return }
    if (isRegionalHr && !getSavedRegionalReference({ memo_reference: regionalMemoReference })) {
      toast({ title: "Regional HR reference required", description: "Enter the official Regional HR reference number before forwarding to the Regional Manager.", variant: "destructive" })
      return
    }
    
    // Reason for adjustment is mandatory only for annual leave
    if (isAnnualLeave && (!rsn || String(rsn).trim().length < 5)) {
      toast({ title: "Reason required", description: "Provide a detailed reason for the adjustment — it will appear in the memo.", variant: "destructive" })
      return
    }
    
    // For non-annual leave, warn if no reason is provided but still allow submission
    if (!isAnnualLeave && (!rsn || String(rsn).trim().length < 5)) {
      const continueWithoutReason = window.confirm(
        isRegionalHr
          ? "No adjustment note provided. Continue forwarding this non-annual request to the Regional Manager?"
          : "No reason for adjustment provided. Continue forwarding to HR Approvers without a reason?"
      )
      if (!continueWithoutReason) return
    }

  if (isRegionalHr) {
    // The Regional HR reference is recorded before the manager handoff so the final approval and memo share the same reference.
    setOfficeSubmitting(requestId)
      try {
        const res = await fetch("/api/leave/planning/review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            leave_plan_request_id: requestId,
            action: "forward_to_regional_manager",
            recommendation: annualAdjustmentRemark || "Regional HR adjustment completed before final Regional Manager approval.",
            adjusted_preferred_start_date: adjStart,
            adjusted_preferred_end_date: adjEnd,
            memo_reference: regionalMemoReference,
            adjustment_breakdown: {
              ...(request?.adjustment_breakdown && typeof request.adjustment_breakdown === "object" ? request.adjustment_breakdown : {}),
              outstanding_days: Number(officeOutstandingDays[requestId] || 0),
              public_holiday_days: isAnnualLeave ? 0 : annualHolidayDeducted,
              public_holiday_days_added: annualHolidayDaysAdded,
              prior_leave_days: Number(officePriorDays[requestId] || 0),
              travelling_days: Number(officeTravelDays[requestId] || 0),
              memo_through: memoThrough,
            },
          }),
        })
        const raw = await res.text()
        let json: any = {}
        try {
          json = raw ? JSON.parse(raw) : {}
        } catch {
          throw new Error(raw.trim() || `Could not forward request (${res.status})`)
        }
        if (!res.ok) throw new Error(json.error || json.message || "Could not forward request")
        if (json.warning) {
          toast({ title: "Forwarded — entitlement exceeded", description: json.warning, variant: "destructive" })
        } else {
          toast({ title: "Request forwarded to Regional Manager", description: "The adjusted request is ready for final approval." })
        }
        setOfficeExpanded(null)
        await loadData()
      } catch (e) {
        toast({ title: "Regional forwarding failed", description: e instanceof Error ? e.message : "Review failed", variant: "destructive" })
      } finally {
        setOfficeSubmitting(null)
      }
      return
    }

    const holidayDeducted = annualHolidayDeducted
    const priorDeducted = annualPriorDeducted
    const travelAdded = annualTravelAdded
    const outstandingAdded = outstandingDays
    // Annual leave grant stays entitlement-based; public holidays extend the calendar period.
    const holidayDatesForCalc = holidays.map((h) => h.holiday_date)
    const baseDays = isAnnualLeave
      ? annualEntitlementDays
      : (adjStart && adjEnd ? calculateWorkingDays(adjStart, adjEnd, holidayDatesForCalc).workingDays : 0)
    // Annual leave uses the shared breakdown directly so the grant remains consistent with adjEnd.
    const finalDays = tableMatchesForwardDates
      ? tableGrantedDays
      : isAnnualLeave
        ? (annualEndOverride && adjStart && adjEnd
            ? calculateWorkingDays(adjStart, adjEnd, []).workingDays
            : (annualCalc?.grantedDays ?? 0))
        : Math.max(0, baseDays - holidayDeducted - priorDeducted + travelAdded)

    // Get selected HR executive name for confirmation
    const selectedExec = hrExecutives.find(e => e.id === forwardToHrExecutiveId)
    const execName = selectedExec ? `${selectedExec.name} (${selectedExec.role_label})` : "HR Approvers"

    const refNum = String(
      (data?.requests || []).find((request: any) => request.id === requestId)?.memo_reference ||
      (data?.requests || []).find((request: any) => request.id === requestId)?.reference_number ||
      officeRefNumber[requestId] ||
      "",
    ).trim()
    const confirmForward = window.confirm(
      `Please confirm the adjusted leave values before forwarding:\n\n` +
      `Reference No: ${refNum || "Assigned after approval by HR Records"}\n` +
      `Adjusted Dates: ${adjStart} to ${adjEnd}\n` +
      `${isAnnualLeave ? "Entitlement" : "Base Days"}: ${baseDays}\n` +
      `${outstandingAdded > 0 ? `+ Outstanding Days: ${outstandingAdded}\n` : ""}` +
      `${isAnnualLeave ? `+ Public Holidays added to leave period: ${annualHolidayDaysAdded}\n` : `- Public Holidays: ${holidayDeducted}\n`}` +
      `- Prior Leave Enjoyed: ${priorDeducted}\n` +
      `+ Travelling Days: ${travelAdded}\n` +
      `Final Days to Approvers: ${finalDays}\n\n` +
      `Reason: ${rsn ? String(rsn).trim() : "(No reason provided)"}\n\n` +
      `Forward To: ${execName}\n\n` +
      `Click OK to confirm accuracy and forward to HR Approvers.`,
    )

    if (!confirmForward) return

    const currentMemoDates = { start: String(adjStart || ""), end: String(adjEnd || ""), days: Number(finalDays || 0) }
    const previousMemoDates = officeMemoDateSnapshots.current[requestId] || {
      start: String(request?.adjusted_start_date || request?.preferred_start_date || ""),
      end: String(request?.adjusted_end_date || request?.preferred_end_date || ""),
      days: Number(request?.adjusted_days || request?.requested_days || 0),
    }
    const memoRequest = request ? {
      ...request,
      adjusted_start_date: currentMemoDates.start,
      adjusted_end_date: currentMemoDates.end,
      adjusted_days: currentMemoDates.days,
      requested_days: currentMemoDates.days,
    } : null
    const fallbackMemo = memoRequest ? buildMemoTemplate(memoRequest) : { subject: "", body: "", cc: "", templateKey: "" }
    const rawMemoSubject = officeMemoSubject[requestId] || request?.memo_draft_subject || request?.memo_subject || fallbackMemo.subject
    const rawMemoBody = officeMemoBody[requestId] || request?.memo_draft_body || request?.memo_body || fallbackMemo.body
    const safeMemoSubject = pickFinalMemoField(rawMemoSubject, fallbackMemo.subject, rawMemoSubject, rawMemoBody)
    const safeMemoBody = pickFinalMemoField(rawMemoBody, fallbackMemo.body, rawMemoSubject, rawMemoBody)
    const annualMemoContent = isAnnualLeave
      ? normalizeAnnualLeaveMemoContent(resolveAnnualLeaveAdviceYear(currentMemoDates.start, request?.leave_year_period), safeMemoSubject, safeMemoBody)
      : null
    const memoSubjectForSave = annualMemoContent?.subject || safeMemoSubject
    const currentMemoBody = annualMemoContent?.body || safeMemoBody
    const synchronizedMemoBody = syncMemoLeaveDates(currentMemoBody, previousMemoDates, currentMemoDates)
    const memoDraftBodyForSave = isAnnualLeave ? stripAnnualLeavePeriodSentence(synchronizedMemoBody) : synchronizedMemoBody
    setOfficeMemoSubject((current) => ({ ...current, [requestId]: memoSubjectForSave }))
    setOfficeMemoBody((current) => ({ ...current, [requestId]: memoDraftBodyForSave }))
    officeMemoDateSnapshots.current[requestId] = currentMemoDates

    setOfficeSubmitting(requestId)
    try {
      const res = await fetch("/api/leave/planning/hr-office", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leave_plan_request_id: requestId,
          adjusted_start_date: adjStart,
          adjusted_end_date: adjEnd,
          adjustment_reason: rsn,
          outstanding_leave_days_added: Number(officeOutstandingDays[requestId] || 0),
          holiday_days_deducted: isAnnualLeave ? 0 : annualHolidayDeducted,
          public_holiday_days_added: annualHolidayDaysAdded,
          travelling_days_added: Number(officeTravelDays[requestId] || 0),
          prior_leave_days_deducted: Number(officePriorDays[requestId] || 0),
          adjusted_days: finalDays,
          memo_reference: refNum,
          memo_draft_subject: memoSubjectForSave || null,
          memo_draft_body: memoDraftBodyForSave || null,
          memo_draft_cc: getAdditionalLeaveMemoCc(officeMemoCc[requestId], permanentCcRecipients),
          memo_through: memoThrough,
          memo_draft_table: tableMatchesForwardDates ? {
            entitled_label: String(currentOfficeMemoTable?.entitled_label || "").trim(),
            granted_days: finalDays,
            start_date: String(adjStart || "").slice(0, 10),
            end_date: String(adjEnd || "").slice(0, 10),
            remarks: String(currentOfficeMemoTable?.remarks || "").trim(),
            manual_granted_days_override: currentOfficeMemoTable?.manual_granted_days_override === true,
          } : currentOfficeMemoTable ? null : undefined,
          forwarded_to_hr_approver_id: forwardToHrExecutiveId || null,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        // Special handling for missing memo_reference column — show SQL instructions
        if (res.status === 503 && json.sql) {
          toast({
            title: "Database Setup Required",
            description: `A new column needs to be added. Please run this SQL in Supabase SQL Editor, then retry:\n${json.sql}`,
            variant: "destructive",
          })
          return
        }
        throw new Error(json.error || "HR office review failed")
      }
      toast({ title: "Request forwarded to HR Approvers", description: `Adjusted to ${json.adjusted_days} day(s)` })
      setOfficeExpanded(null)
      await loadData()
    } catch (e) {
      toast({ title: "Error", description: e instanceof Error ? e.message : "Review failed", variant: "destructive" })
    } finally {
      setOfficeSubmitting(null)
    }
  }

  const submitHrApproval = async (requestId: string, action: "approve" | "reject") => {
    setHrSubmitting(requestId)
    try {
      const res = await fetch("/api/leave/planning/hr-approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leave_plan_request_id: requestId,
          action,
          note: hrNote[requestId] || null,
          memo_draft_subject: hrMemoSubject[requestId] || null,
          memo_draft_body: hrMemoBody[requestId] || null,
          memo_draft_cc: getAdditionalLeaveMemoCc(hrMemoCc[requestId], permanentCcRecipients),
          hr_signature_mode: hrSigMode,
          hr_signature_text: hrSigMode === "typed" ? hrSigTyped : null,
          hr_signature_data_url: hrSigMode !== "typed" ? hrSigDataUrl : null,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Approval failed")
      toast({
        title: action === "approve" ? "Leave approved — memo ready" : "Memo returned for correction",
        description: action === "approve"
          ? "Staff can now download their leave memo."
          : "The request is back in the HR Leave Office queue for corrections.",
      })
      setHrExpandedId(null)
      await loadData()
      if (isHrApprover) {
        await loadHrApproverData()
      }
    } catch (e) {
      toast({ title: "Error", description: e instanceof Error ? e.message : "Approval failed", variant: "destructive" })
    } finally {
      setHrSubmitting(null)
    }
  }

  const openMemo = (requestId: string, token: string) => {
    const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : ""
    window.open(`/api/leave/planning/memo/${requestId}${tokenQuery}`, "_blank")
  }

  const handleArchiveRequest = async (requestId: string, archive: boolean) => {
    const reason = archive ? (window.prompt("Optional archive reason for records:") || "") : ""
    try {
      const res = await fetch("/api/leave/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leaveRequestId: requestId,
          action: archive ? "archive" : "unarchive",
          reason: reason || null,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "Failed to update archive state")
      toast({
        title: archive ? "Request archived" : "Request restored",
        description: archive
          ? "Director HR and Manager HR views are now cleared for this request."
          : "Request moved back to active HR Office queue.",
      })
      await loadData()
    } catch (e) {
      toast({
        title: "Archive action failed",
        description: e instanceof Error ? e.message : "Unable to archive request",
        variant: "destructive",
      })
    }
  }

  // ── Tab config ───────────���────────────────────────────────────────────
  const savePermanentCcRecipients = async (recipients: string[]) => {
    const response = await fetch("/api/leave/memo-cc-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ permanentCc: recipients }),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.error || "Unable to update the permanent CC list.")
    await mutatePermanentCcSettings(result, { revalidate: false })
  }

  const tabs = useMemo(() => {
    const t: { value: string; label: string; Icon: any; count?: number }[] = []
    if (canSelfApply) t.push({ value: "my-leaves", label: "Request", Icon: CalendarDays, count: myRequests.length })
    if (canSelfApply) t.push({ value: "apply", label: editingId ? "Edit Request" : "Apply", Icon: Plus })
    if (isHod || isAdmin) t.push({ value: "hod-review", label: ["regional_manager", "regional_manager_officer"].includes(normalizedRole) ? "Regional Manager Review" : "HOD Review", Icon: UserCheck, count: hodPendingReviews.length })
    // HR Executive HOD Review tab: for HR managers (manager_hr, director_hr) who are NOT also HODs
  if (isHrOffice && !isRegionalHr && !isHod && !isAdmin) t.push({ value: "hr-exec-hod-review", label: "HOD Review", Icon: UserCheck, count: hodReviewRequests.length })
  if (isHrOffice || isAdmin) t.push({ value: "hr-office", label: isRegionalHr ? "Regional Leave Office" : "HR Leave Office", Icon: ClipboardList, count: hrOfficeQueue.length })
  if (isRegionalHr) t.push({ value: "all-requests", label: "All Requests", Icon: LayoutList, count: (data?.allRequests || []).length })
  if (isDistrictOfficer) t.push({ value: "all-requests", label: "District Leave Review", Icon: LayoutList, count: (data?.allRequests || []).length })
  if (isHrApprover || isAdmin) {
      const deferRecallPending = [...hrExecDeferRecallData.deferments, ...hrExecDeferRecallData.recalls]
        .filter((r: any) => !r.hr_office_decision && !r.hr_decision).length
      t.push({ value: "hr-approve", label: "HR Approvals", Icon: ShieldCheck, count: hrApproverQueue.length + deferRecallPending })
    }
    if (isHrApprover || isAdmin) t.push({ value: "hr-approval-queue", label: "Approval Queue", Icon: ClipboardList, count: (hrApproverData?.requests || []).length })
    if (canSeeAllRequests && !isRegionalHr) t.push({ value: "all-requests", label: "All Requests", Icon: LayoutList, count: isAdmin ? allRequestsTotalItems : allRequestsSource.length })
    return t
  }, [canSelfApply, isHod, isHrOffice, isHrApprover, isAdmin, isDistrictOfficer, canSeeAllRequests, editingId, myRequests.length, hodPendingReviews.length, hodReviewRequests.length, hrOfficeQueue.length, hrApproverQueue.length, allRequestsSource, allRequestsTotalItems, normalizedRole])

  // ── Render ────��──────��─────────────────���─────���────────────────������──��──
  return (
    <div className="mx-auto max-w-5xl px-3 py-5 sm:px-4 sm:py-6 space-y-6">
      {/* ─��� Header Banner ──────�������──────────��──────��─────────��───────── */}
      <div className="rounded-2xl bg-gradient-to-br from-green-800 via-green-700 to-emerald-600 text-white p-6 shadow-lg">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Leave Administration</h1>
            <p className="text-green-200 text-sm mt-1">{activeLeaveYearPeriod} Leave Year · Quality Control Company Limited</p>
          </div>
          <Button
            variant="outline" size="sm"
            onClick={loadData} disabled={loading}
            className="border-white/30 text-white hover:bg-white/10 bg-transparent"
          >
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          {(isLoanOffice
            ? [{ label: "Apply for Leave", step: 1 }, { label: "HR Approves", step: 2 }]
            : [
                { label: "Staff Applies", step: 1 },
                { label: "HOD Reviews", step: 2 },
                { label: "HR Leave Office Adjusts", step: 3 },
                { label: "HR Executive Approves", step: 4 },
                { label: "HR Records Adds Reference & Unlocks Memo", step: 5 },
              ]
          ).map((s, idx, arr) => (
            <div key={s.step} className="flex items-center gap-1.5 bg-white/10 rounded-full px-3 py-1 text-xs font-medium">
              <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center text-[10px] font-bold">{s.step}</span>
              {s.label}
              {idx < arr.length - 1 && <ChevronRight className="w-3 h-3 opacity-60" />}
            </div>
          ))}
        </div>
      </div>

      {isAdmin && <AnnualLeaveWindowAdminControl />}

  <Dialog open={Boolean(error)} onOpenChange={(open) => { if (!open) setError(null) }}>
  <DialogContent className="max-w-md overflow-hidden rounded-2xl border border-red-100 bg-white p-0 shadow-2xl">
  <div className="h-2 bg-gradient-to-r from-red-600 via-rose-500 to-orange-400" />
  <div className="space-y-5 p-6">
  <DialogHeader className="space-y-3 text-left">
  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-50 ring-8 ring-red-50/60">
  <AlertCircle className="h-6 w-6 text-red-600" aria-hidden="true" />
  </div>
  <DialogTitle className="text-xl font-bold text-slate-900">{error?.toLowerCase().includes("already have an active") ? "Leave request already submitted" : "Leave request cannot be submitted"}</DialogTitle>
  <DialogDescription className="text-sm leading-6 text-slate-600">
  {error?.toLowerCase().includes("already have an active") ? "An active leave request already exists for this leave year. Please review it before submitting another request." : error}
  </DialogDescription>
  </DialogHeader>
  <DialogFooter>
  <Button type="button" onClick={() => setError(null)} className="w-full rounded-xl bg-slate-900 text-white hover:bg-slate-800">
  Understood
  </Button>
  </DialogFooter>
  </div>
  </DialogContent>
  </Dialog>

      {loading && !data && (
        <div className="text-center text-slate-500 py-12">
          <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-green-700" />
          Loading leave data…
        </div>
      )}

      {data && (
        <div>
          {/* Custom tab bar - replaces broken Radix UI Tabs */}
          <div className="mb-2 flex h-auto w-full flex-nowrap gap-1.5 overflow-x-auto rounded-xl border border-blue-100 bg-blue-50/60 p-1.5">
            {tabs.map(({ value, label, Icon, count }) => (
              <button
                key={value}
                type="button"
                onClick={() => setActiveTab(value)}
                className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-sm transition-colors cursor-pointer ${
                  activeTab === value
                    ? "border-emerald-600 bg-emerald-600 text-white font-semibold"
                    : "border-blue-200 bg-white text-blue-800 hover:bg-blue-50"
                }`}
              >
                <Icon className="w-4 h-4" />
                {label}
                {count != null && count > 0 && (
                  <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold min-w-[18px] text-center ${
                    activeTab === value ? "bg-white/20 text-white" : "bg-blue-700 text-white"
                  }`}>
                    {count}
                  </span>
                )}
              </button>
            ))}
          </div>

          {/* My Leaves */}
          {activeTab === "my-leaves" && <div>
            {myRequests.length === 0 ? (
              <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                <CalendarDays className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                <p className="font-medium">No leave requests yet</p>
                <p className="text-sm mt-1">Use "Apply" to submit your first request.</p>
              </div>
            ) : (
              <div className="grid gap-3">
                {myRequests.map((req: any) => (
                  <LeaveRequestCard key={req.id} req={req}
                    canEdit={(STAFF_EDITABLE_STATUSES as string[]).includes(req.status)}
                    onEdit={() => {
                      setEditingId(req.id)
  setStartDate(req.leave_type_key === "maternity" ? (req.delivery_date || req.preferred_start_date || "") : (req.preferred_start_date || ""))
  setEndDate(req.preferred_end_date || "")
  setLeaveType(req.leave_type_key || "annual")
  setLeaveYearPeriod(req.leave_year_period || activeLeaveYearPeriod)
  setReason(req.reason || "")
  setMaternityDeliveryType(req.maternity_delivery_type || "normal")
  setMaternityDeliveryDate(req.delivery_date || "")
  setMaternityMedicalReport(null)
  setMaternityMedicalReportUrl(req.medical_report_url || null)
  setActiveTab("apply")
  }}
                    onDelete={() => deletePlan(req.id)}
                    onViewMemo={() => openMemo(req.id, req.memo_token || "")}
                  />
                ))}
              </div>
            )}
          </div>}

          {/* Apply for Leave */}
          {activeTab === "apply" && <div>
            <Card className="border-0 shadow-md">
              <CardHeader className="bg-gradient-to-r from-slate-50 to-white border-b pb-4">
                <CardTitle className="text-base text-green-800">
                  {editingId ? "Edit Leave Request" : "New Leave Application"}
                </CardTitle>
                <p className="text-xs text-slate-500 hidden">Leave Year: {leaveYearPeriod}</p>
              </CardHeader>
  <CardContent className="p-5 space-y-5">
  {myRequests.length > 0 && !editingId && (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p className="font-semibold">Check your existing leave requests before applying</p>
      <p className="mt-1">You have {myRequests.length} leave request(s) on record. Review My Leaves first to avoid repeating a request that is already pending, approved, or recently decided.</p>
    </div>
  )}
  {/* How to Request Leave Guide */}

                <div className="border-2 border-blue-300 bg-gradient-to-r from-blue-50 to-cyan-50 rounded-lg px-4 py-3.5">
                  <div className="flex gap-3">
                    <div className="flex-shrink-0 mt-0.5">
                      <AlertCircle className="h-5 w-5 text-blue-600 font-bold" />
                    </div>
                    <div className="flex-1">
                      <h4 className="text-sm font-bold text-blue-900 mb-2">
                        How to Request Leave
                      </h4>
                      <div className="space-y-1.5 text-sm text-blue-800">
                        <div className="flex gap-2">
                          <span className="flex-shrink-0 inline-flex items-center justify-center h-5 w-5 rounded-full bg-blue-600 text-white text-xs font-bold">1</span>
                          <span>Select leave type and dates</span>
                        </div>
                        <div className="flex gap-2">
                          <span className="flex-shrink-0 inline-flex items-center justify-center h-5 w-5 rounded-full bg-blue-600 text-white text-xs font-bold">2</span>
                          <span>Add reason (optional)</span>
                        </div>
                        <div className="flex gap-2">
                          <span className="flex-shrink-0 inline-flex items-center justify-center h-5 w-5 rounded-full bg-blue-600 text-white text-xs font-bold">3</span>
                          <span>Submit for HOD review and approval</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Show user's active/approved leaves to avoid overlaps */}
                {myRequests.some((r: any) => ["approved", "active"].includes(r.status)) && (
                  <div className="border-2 border-amber-200 bg-gradient-to-r from-amber-50 to-yellow-50 rounded-lg px-4 py-3.5">
                    <div className="flex gap-3">
                      <div className="flex-shrink-0 mt-0.5">
                        <AlertCircle className="h-5 w-5 text-amber-600 font-bold" />
                      </div>
                      <div className="flex-1">
                        <h4 className="text-sm font-bold text-amber-900 mb-2">
                          Your Active Leave Periods
                        </h4>
                        <div className="space-y-1.5 text-sm text-amber-800">
                          {myRequests
                            .filter((r: any) => ["approved", "active"].includes(r.status))
                            .map((leave: any) => (
                              <div key={leave.id} className="flex gap-2 items-start">
                                <span className="flex-shrink-0 inline-flex items-center justify-center h-5 w-5 rounded-full bg-amber-600 text-white text-xs font-bold">•</span>
                                <span>
                                  <strong>{leave.leave_type_key?.replace(/_/g, " ").toUpperCase()}</strong>: {leave.preferred_start_date} to {leave.preferred_end_date} ({leave.status})
                                </span>
                              </div>
                            ))}
                        </div>
                        <p className="text-xs text-amber-700 mt-2 italic">Avoid selecting dates that overlap with these periods.</p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Leave Year Period</Label>
                    <Select value={leaveYearPeriod} onValueChange={setLeaveYearPeriod}>
                      <SelectTrigger className="h-10">
                        <SelectValue placeholder="Select leave year period" />
                      </SelectTrigger>
                      <SelectContent>
                        {leaveYearPeriodOptions.map((period) => (
                          <SelectItem key={period} value={period}>{period}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Leave Type</Label>
                  <Select value={leaveType} onValueChange={setLeaveType}>
                    <SelectTrigger className="h-10">
                      <SelectValue placeholder="Select leave type" />
                    </SelectTrigger>
                    <SelectContent>
                      {activeLeaveTypes.map((t) => (
                        <SelectItem key={t.leaveTypeKey} value={t.leaveTypeKey}>
                          {t.leaveTypeLabel}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
  {selectedLeaveType && (
  <p className="text-xs text-slate-500">
  Entitlement: <strong>{leaveType === "maternity" ? getMaternityEntitlementWeeks(maternityDeliveryType) : selectedLeaveType.entitlementDays} {leaveType === "maternity" ? "week(s)" : "day(s)"}</strong>
  {(leaveType === "annual" || leaveType === "annual_leave") && myAnnualEntitlement && (
  <span> ({myAnnualEntitlement.tierLabel} — {myAnnualEntitlement.annualLeaveDays} + {myAnnualEntitlement.travelDays} travel)</span>
  )}
  </p>
  )}
                  </div>
                </div>

                {(leaveType === "maternity" || leaveType === "paternity") && (
                  <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-lg border p-4 ${leaveType === "paternity" ? "border-blue-200 bg-blue-50" : "border-pink-200 bg-pink-50"}`}>
                    <div className="space-y-2">
                      {leaveType === "maternity" ? <Label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Delivery Type</Label> : <div className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Child Delivery Details</div>}
                      {leaveType === "maternity" ? (
                        <Select value={maternityDeliveryType} onValueChange={setMaternityDeliveryType}>
                          <SelectTrigger className="h-10 bg-background">
                            <SelectValue placeholder="Select delivery type" />
                          </SelectTrigger>
                          <SelectContent>
<SelectItem value="normal">Normal delivery — 12 weeks</SelectItem>
<SelectItem value="cs">Caesarean section — 14 weeks</SelectItem>
<SelectItem value="twins">Twins delivery — 14 weeks</SelectItem>
                          </SelectContent>
                        </Select>
                      ) : (
                        <p className="text-sm text-blue-800">Enter the child&apos;s delivery date and attach proof below.</p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Date of Delivery</Label>
                      <Input type="date" value={maternityDeliveryDate} onChange={(e) => { const value = e.target.value; setMaternityDeliveryDate(value); setStartDate(value); setEndDate(""); setCalculationResult(null) }} className="h-10 bg-background" required />
                    </div>
                    <div className="sm:col-span-2 space-y-2">
                      <Label htmlFor="leave-delivery-proof" className="text-xs font-semibold text-slate-700 uppercase tracking-wide">{leaveType === "paternity" ? "Proof of Child Delivery (required)" : "Medical Report (required)"}</Label>
                      <Input id="leave-delivery-proof" type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setMaternityMedicalReport(e.target.files?.[0] || null)} className="h-10 bg-background" required={!maternityMedicalReportUrl} />
                      {maternityMedicalReportUrl && <p className="text-xs text-green-700">Supporting document already attached.</p>}
                      <p className={leaveType === "paternity" ? "text-xs text-blue-800" : "text-xs text-pink-800"}>Delivery date becomes the leave start date. Attach proof before submitting.</p>
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <Label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Start Date (Date of Delivery)</Label>
                  <Input type="date" value={startDate} min={leaveType === "annual" ? annualPlanningYearStart : (canBackdateLeaveApplication ? undefined : todayIsoDate)} max={leaveType === "annual" ? annualPlanningYearEnd : undefined} onChange={(e) => { const value = e.target.value; if (leaveType === "annual" && (value < annualPlanningYearStart || value > annualPlanningYearEnd)) return; setStartDate(value) }} className="h-10" readOnly={leaveType === "maternity" || leaveType === "paternity"} disabled={leaveType === "maternity" || leaveType === "paternity"} />
                  {calculatingEndDate && (
                    <p className="text-xs text-blue-600">Calculating leave duration...</p>
                  )}
                </div>

                {sameMonthConflict && (
                  <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-red-700">
                    <div className="text-sm">
                      <p className="font-semibold">Duplicate leave request detected</p>
                      <p className="mt-0.5">You already have an active <strong>{leaveTypeLabelShort(sameMonthConflict.leave_type_key)}</strong> request for this month ({sameMonthConflict.preferred_start_date} to {sameMonthConflict.preferred_end_date}, status: <strong>{sameMonthConflict.status}</strong>). Only one request per leave type per month is allowed. Please choose a different month or leave type.</p>
                    </div>
                  </div>
                )}

                <DepartmentDateConflictNotice
                  startDate={startDate}
                  endDate={endDate}
                  leaveType={leaveType}
                  onUseSuggestedStart={(date) => { setStartDate(date); setEndDate(""); setCalculationResult(null) }}
                />

                {startDate && endDate && !calculatingEndDate && calculationResult && (
                  <div className="space-y-3">
                    {/* Top summary chips */}
                    <div className="flex flex-wrap gap-3">
                      <div className="bg-green-50 border border-green-200 rounded-lg px-4 py-2 text-center min-w-[110px]">
  <p className="text-xs text-green-700 font-medium">{leaveType === "maternity" || leaveType === "paternity" ? "Calendar Days" : "Working Days"}</p>
  <p className="text-2xl font-bold text-green-800">{leaveType === "maternity" || leaveType === "paternity" ? calculationResult.totalCalendarDays : calculationResult.daysCount}</p>
                      </div>
                      <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-2 text-center min-w-[140px]">
                        <p className="text-xs text-slate-600 font-medium">Period</p>
                        <p className="text-sm font-semibold text-slate-800">
                          {new Date(startDate).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                          {" - "}
                          {new Date(calculationResult.endDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                        </p>
                      </div>
                      <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-2 text-center min-w-[140px]">
                        <p className="text-xs text-blue-600 font-medium">Return to Work</p>
                        <p className="text-sm font-semibold text-blue-800">
                          {new Date(calculationResult.estimatedReturn).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
                        </p>
                      </div>
                    </div>

                    {/* Full breakdown using API values */}
                    <div className="border border-slate-200 rounded-lg bg-slate-50 p-4 space-y-3">
                      <h4 className="font-semibold text-sm text-slate-700">Leave Period Breakdown</h4>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                        <div className="bg-white rounded px-2 py-2 border border-slate-200">
                          <p className="text-xs text-slate-600">Total Calendar Days</p>
                          <p className="text-lg font-bold text-slate-800">{calculationResult.totalCalendarDays}</p>
                        </div>
                        <div className="bg-blue-50 rounded px-2 py-2 border border-blue-200">
                          <p className="text-xs text-blue-600">Weekends</p>
                          <p className="text-lg font-bold text-blue-800">{calculationResult.weekendDays}</p>
                        </div>
                        <div className="bg-red-50 rounded px-2 py-2 border border-red-200">
                          <p className="text-xs text-red-600">{["annual", "annual_leave"].includes(String(leaveType).toLowerCase()) ? "Public Holidays Added" : "Public Holidays"}</p>
                          <p className="text-lg font-bold text-red-800">{calculationResult.holidayDays}</p>
                        </div>
                        <div className="bg-green-50 rounded px-2 py-2 border border-green-200">
  <p className="text-xs text-green-600">{leaveType === "maternity" || leaveType === "paternity" ? "Calendar Days" : ["annual", "annual_leave"].includes(String(leaveType).toLowerCase()) ? "Leave + Holiday Days" : "Working Days"}</p>
  <p className="text-lg font-bold text-green-800">{leaveType === "maternity" || leaveType === "paternity" ? calculationResult.totalCalendarDays : ["annual", "annual_leave"].includes(String(leaveType).toLowerCase()) ? calculationResult.daysCount : calculationResult.businessDays}</p>
                        </div>
                      </div>

                      {/* Named public holidays in the period */}
                      {calculationResult.holidaysInPeriod && calculationResult.holidaysInPeriod.length > 0 && (
                        <div className="text-xs space-y-1 mt-2 pt-2 border-t border-slate-200">
                          <p className="font-medium text-slate-700">Public holidays within this period:</p>
                          <div className="flex flex-wrap gap-1">
                            {calculationResult.holidaysInPeriod.map((h, idx) => (
                              <span
                                key={idx}
                                className="inline-block px-2 py-1 rounded text-xs bg-red-100 text-red-700"
                              >
                                {h.name} ({new Date(h.date).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })})
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <Label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Reason / Purpose</Label>
                  <Textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Brief reason for leave (optional)"
                    rows={3} className="resize-none"
                  />
                </div>

                <div className="space-y-2">
                  <Label className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                    Staff Signature
                  </Label>
                  <Input
                    value={typedSignature || defaultStaffSignature}
                    onChange={(e) => setTypedSignature(e.target.value)}
                    className="italic font-serif text-base h-12"
                    readOnly
                  />
                  <p className="text-xs text-slate-500">Signature is auto-populated from your staff profile name.</p>
                </div>

                <div className="flex gap-3 pt-2">
                  <Button onClick={submitPlan} disabled={submitting || uploadingMaternityReport}
                    className="bg-green-700 hover:bg-green-800 text-white">
                    {submitting ? (uploadingMaternityReport ? "Uploading report…" : "Submitting…") : editingId ? "Update Request" : "Submit Application"}
                  </Button>
                  {editingId && (
                    <Button variant="outline" onClick={() => {
  setEditingId(null); setStartDate(""); setEndDate(""); setReason("")
  setMaternityDeliveryType("normal"); setMaternityDeliveryDate("")
  }}>Cancel</Button>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>}

          {/* HOD Review ���──────────────────────────────────────────��─���── */}
          {activeTab === "hod-review" && <div>
            <div className="mb-4 inline-flex rounded-lg border border-slate-200 bg-white p-1" role="tablist" aria-label="Review views">
              <Button
                size="sm"
                role="tab"
                aria-selected={hodReviewView === "requests"}
                variant={hodReviewView === "requests" ? "default" : "ghost"}
                onClick={() => setHodReviewView("requests")}
              >
                {isRegionalManager ? "Other Assigned Reviews" : "Assigned Reviews"}
              </Button>
              {isRegionalManager && (
                <Button
                  size="sm"
                  role="tab"
                  aria-selected={hodReviewView === "ready"}
                  variant={hodReviewView === "ready" ? "default" : "ghost"}
                  onClick={() => { setHodReviewView("ready"); setRegionalManagerReadyPage(1) }}
                >
                  Ready for Approval ({regionalManagerReadyReviews.length})
                </Button>
              )}
              {isRegionalManager && (
                <Button
                  size="sm"
                  role="tab"
                  aria-selected={hodReviewView === "missing-reference"}
                  variant={hodReviewView === "missing-reference" ? "default" : "ghost"}
                  onClick={() => { setHodReviewView("missing-reference"); setRegionalManagerMissingReferencePage(1) }}
                >
                  Needs HR Reference ({regionalManagerMissingReferenceReviews.length})
                </Button>
              )}
              {isRegionalManager && (
                <Button
                  size="sm"
                  role="tab"
                  aria-selected={hodReviewView === "approved"}
                  variant={hodReviewView === "approved" ? "default" : "ghost"}
                  onClick={() => { setHodReviewView("approved"); setRegionalManagerApprovedPage(1) }}
                >
                  Approved ({regionalManagerApprovedReviews.length})
                </Button>
              )}
              <Button
                size="sm"
                role="tab"
                aria-selected={hodReviewView === "yet-to-apply"}
                variant={hodReviewView === "yet-to-apply" ? "default" : "ghost"}
                onClick={() => setHodReviewView("yet-to-apply")}
              >
                Yet to Apply
              </Button>
            </div>
            {hodReviewView === "yet-to-apply" ? (
              <YetToApplyList
                scope="hod"
                  title="Staff yet to apply for annual leave"
                  description="Staff linked to you who have not submitted an annual leave request for the upcoming leave year."
                />
              ) : hodReviewView === "approved" ? (
                <div className="space-y-4">
                  <Card className="border border-emerald-200 bg-emerald-50/40">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base text-emerald-950">Approved Regional Annual Leave</CardTitle>
                      <p className="text-sm text-emerald-900/80">Review approved annual leave by start month. Disapproving reopens the manager approval stage and disables the existing leave memo until approval is restored.</p>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-white p-3">
                        <Select value={regionalManagerAnnualMonthFilter} onValueChange={(value) => { setRegionalManagerAnnualMonthFilter(value); setRegionalManagerApprovedPage(1) }}>
                          <SelectTrigger aria-label="Filter approved annual leave by start month" className="h-8 w-44"><SelectValue placeholder="All annual months" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All annual months</SelectItem>
                            {ANNUAL_START_MONTH_OPTIONS.map((month) => <SelectItem key={month.value} value={month.value}>{month.label}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        <Select value={hodLocationFilter} onValueChange={(value) => { setHodLocationFilter(value); setRegionalManagerApprovedPage(1) }}>
                          <SelectTrigger aria-label="Filter approved annual leave by location" className="h-8 w-44"><SelectValue placeholder="All locations" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All locations</SelectItem>
                            {allLeaveLocations.map((location) => <SelectItem key={location} value={location}>{location}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        <Select value={hodDeptFilter} onValueChange={(value) => { setHodDeptFilter(value); setRegionalManagerApprovedPage(1) }}>
                          <SelectTrigger aria-label="Filter approved annual leave by department" className="h-8 w-44"><SelectValue placeholder="All departments" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All departments</SelectItem>
                            {allLeaveDepts.map((department) => <SelectItem key={department} value={department}>{department}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        <Input
                          aria-label="Search approved annual leave requests"
                          value={regionalManagerAnnualSearch}
                          onChange={(event) => { setRegionalManagerAnnualSearch(event.target.value); setRegionalManagerApprovedPage(1) }}
                          placeholder="Search staff or employee ID"
                          className="h-8 w-52"
                        />
                        <Button size="sm" variant="outline" onClick={() => downloadLeaveRequestsExcel(
                          regionalManagerApprovedReviewsFiltered,
                          `regional-manager-annual-approved-${new Date().toISOString().slice(0, 10)}.xlsx`,
                          "Approved Regional Annual Leave",
                        )}>
                          <Download className="mr-1 h-3 w-3" /> Export ({regionalManagerApprovedReviewsFiltered.length})
                        </Button>
                      </div>
                      {visibleRegionalManagerApprovedReviews.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-emerald-200 bg-white p-8 text-center text-sm text-muted-foreground">
                          No approved annual leave matches these filters.
                        </div>
                      ) : visibleRegionalManagerApprovedReviews.map((review: any) => {
                        const request = review.leave_plan_request
                        const user = request?.user || review?.user
                        const startDate = request?.adjusted_start_date || request?.preferred_start_date
                        const endDate = request?.adjusted_end_date || request?.preferred_end_date
                        return (
                          <Card key={review.id} className="border-border shadow-none">
                            <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <p className="font-semibold text-foreground">{fmtName(user)}</p>
                                  <Badge variant="secondary">{getStatusLabel(String(request.status || "approved"))}</Badge>
                                </div>
                                <p className="text-xs text-muted-foreground">{user?.employee_id || "No employee ID"} · {user?.geofence_locations?.name || user?.location_name || "Location not set"}</p>
                                <p className="mt-2 text-sm text-muted-foreground">Annual leave · {fmtDate(startDate)} to {fmtDate(endDate)} · {Number(request.adjusted_days ?? request.requested_days ?? 0)} day(s)</p>
                                <p className="mt-1 text-xs text-muted-foreground">Memo reference: {getSavedRegionalReference(request) || "Not recorded"} · Approved {fmtDate(request.regional_manager_approved_at || review.reviewed_at || request.updated_at)}</p>
                              </div>
                              <Button
                                variant="destructive"
                                size="sm"
                                onClick={() => { setRegionalManagerDisapprovalReview(review); setRegionalManagerDisapprovalReason("") }}
                              >
                                Disapprove & Reopen
                              </Button>
                            </CardContent>
                          </Card>
                        )
                      })}
                      {regionalManagerApprovedPageCount > 1 && (
                        <div className="flex items-center justify-center gap-3 pt-2">
                          <Button size="sm" variant="outline" disabled={safeRegionalManagerApprovedPage <= 1} onClick={() => setRegionalManagerApprovedPage((page) => Math.max(1, page - 1))}>Previous</Button>
                          <span className="text-sm text-muted-foreground">Page {safeRegionalManagerApprovedPage} of {regionalManagerApprovedPageCount}</span>
                          <Button size="sm" variant="outline" disabled={safeRegionalManagerApprovedPage >= regionalManagerApprovedPageCount} onClick={() => setRegionalManagerApprovedPage((page) => Math.min(regionalManagerApprovedPageCount, page + 1))}>Next</Button>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  <Dialog
                    open={Boolean(regionalManagerDisapprovalReview)}
                    onOpenChange={(open) => {
                      if (!open && !regionalManagerDisapprovalSubmitting) {
                        setRegionalManagerDisapprovalReview(null)
                        setRegionalManagerDisapprovalReason("")
                      }
                    }}
                  >
                    <DialogContent className="sm:max-w-lg">
                      <DialogHeader>
                        <DialogTitle>Disapprove and reopen this annual leave?</DialogTitle>
                        <DialogDescription>
                          The current approval and memo access will be revoked. If the HR reference exists, the request returns to Ready for Approval; if it is missing, it returns to Regional HR for correction before forwarding again. Reopening is blocked after the payment advice has been sent to Accounts.
                        </DialogDescription>
                      </DialogHeader>
                      <div className="space-y-2">
                        <Label htmlFor="regional-manager-reopen-reason">Reason for reopening</Label>
                        <Textarea
                          id="regional-manager-reopen-reason"
                          value={regionalManagerDisapprovalReason}
                          onChange={(event) => setRegionalManagerDisapprovalReason(event.target.value)}
                          placeholder="Describe the error that needs correction"
                          rows={4}
                        />
                      </div>
                      <DialogFooter>
                        <Button variant="outline" disabled={regionalManagerDisapprovalSubmitting} onClick={() => setRegionalManagerDisapprovalReview(null)}>Cancel</Button>
                        <Button variant="destructive" disabled={regionalManagerDisapprovalSubmitting || regionalManagerDisapprovalReason.trim().length < 10} onClick={submitRegionalManagerDisapproval}>
                          {regionalManagerDisapprovalSubmitting ? "Reopening…" : "Disapprove & Return to Ready"}
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </div>
              ) : <>
                {/* HOD review notice */}
            <div className="mb-4 px-4 py-3 bg-slate-50 border border-slate-200 rounded-lg flex items-start gap-3">
              <Info className="h-4 w-4 text-slate-500 mt-0.5 shrink-0" />
              <p className="text-xs text-slate-600 leading-relaxed">
                {hodReviewView === "ready"
                  ? "These annual leave plans have been adjusted and forwarded by Regional HR. Review the intended start month and approve or return the request here."
                  : "Staff leave requests assigned to you require your timely review. Please action each request promptly — delays in approval affect staff planning and payroll processing. Ensure all pending requests are reviewed before the close of each working day."}
              </p>
            </div>
            {hodReviewView === "missing-reference" && (
              <Card className="mb-4 border-amber-200 bg-amber-50/50 shadow-none">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm text-amber-950">Reference required before approval</CardTitle>
                  <p className="max-w-3xl text-xs leading-relaxed text-amber-900">
                    Requests still with Regional HR are shown here for location visibility but cannot be approved. Regional HR must enter the official memo reference and forward them. Select a forwarded request below to return it to Regional HR for reference correction.
                  </p>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-end sm:justify-between">
                  {missingReferenceReturnIds.length > 0 && (
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <Label htmlFor="regional-reference-return-reason" className="text-xs font-medium text-amber-950">Return note (at least 10 characters)</Label>
                      <Textarea
                        id="regional-reference-return-reason"
                        value={missingReferenceReturnReason}
                        onChange={(event) => setMissingReferenceReturnReason(event.target.value)}
                        rows={2}
                        maxLength={1000}
                        placeholder="Explain what Regional HR needs to correct."
                        className="max-w-2xl bg-white"
                      />
                    </div>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={missingReferenceReturnSubmitting || missingReferenceReturnIds.length === 0 || missingReferenceReturnReason.trim().length < 10}
                    onClick={() => void returnMissingReferencesToRegionalHr()}
                    className="shrink-0 border-amber-300 text-amber-950 hover:bg-amber-100"
                  >
                    {missingReferenceReturnSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowUpDown className="mr-2 h-4 w-4" />}
                    Return selected to Regional HR ({missingReferenceReturnIds.length})
                  </Button>
                </CardContent>
              </Card>
            )}
            {activeHodReviewRows.length === 0 ? (
              <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                <UserCheck className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                <p className="font-medium">
                  {hodReviewView === "ready"
                    ? "No annual leave is ready for approval"
                    : hodReviewView === "missing-reference"
                      ? "No regional annual leave is waiting for an HR reference"
                      : "No assigned reviews"}
                </p>
                <p className="text-sm mt-1">
                  {hodReviewView === "ready"
                    ? "Forwarded annual leave requests will appear here when Regional HR has completed its review and recorded the reference."
                    : hodReviewView === "missing-reference"
                      ? "Requests awaiting Regional HR review or a missing official reference will appear here for your location."
                      : "No other leave requests are currently assigned to you."}
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-white p-3">
                  <Select value={hodLocationFilter} onValueChange={(value) => { setHodLocationFilter(value); setRegionalManagerReadyPage(1); setRegionalManagerApprovedPage(1) }}>
                    <SelectTrigger className="h-8 w-44"><SelectValue placeholder="All locations" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All locations</SelectItem>
                      {allLeaveLocations.map((loc) => <SelectItem key={loc} value={loc}>{loc}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={hodDeptFilter} onValueChange={(value) => { setHodDeptFilter(value); setRegionalManagerReadyPage(1); setRegionalManagerApprovedPage(1) }}>
                    <SelectTrigger className="h-8 w-44"><SelectValue placeholder="All departments" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All departments</SelectItem>
                      {allLeaveDepts.map((dept) => <SelectItem key={dept} value={dept}>{dept}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {isRegionalManager && hodReviewView === "ready" && (
                    <>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="regional-manager-annual-month" className="sr-only">Annual leave start month</Label>
                        <Select value={regionalManagerAnnualMonthFilter} onValueChange={(value) => { setRegionalManagerAnnualMonthFilter(value); setRegionalManagerReadyPage(1); setRegionalManagerApprovedPage(1) }}>
                          <SelectTrigger id="regional-manager-annual-month" className="h-8 w-44"><SelectValue placeholder="All annual months" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All annual months</SelectItem>
                            {ANNUAL_START_MONTH_OPTIONS.map((month) => <SelectItem key={month.value} value={month.value}>{month.label}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                      <Input
                      aria-label="Search ready annual leave requests"
                      value={regionalManagerAnnualSearch}
                        onChange={(event) => { setRegionalManagerAnnualSearch(event.target.value); setRegionalManagerReadyPage(1); setRegionalManagerApprovedPage(1) }}
                        placeholder="Search staff or employee ID"
                        className="h-8 w-52"
                      />
                    </>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => downloadLeaveRequestsExcel(
                      activeHodReviewExportRows,
                      `${isRegionalManager && hodReviewView === "ready" ? "regional-manager-annual-ready" : normalizedRole === "regional_manager" ? "regional-manager-reviews" : "hod-reviews"}-${new Date().toISOString().slice(0, 10)}.xlsx`,
                      isRegionalManager && hodReviewView === "ready" ? "Regional Annual Leave Ready for Approval" : isRegionalManager ? "Regional Manager Reviews" : "HOD Reviews",
                    )}
                  >
                    <Download className="w-3 h-3 mr-1" /> Export Excel ({activeHodReviewExportRows.length})
                  </Button>
                  <span className="w-full text-xs text-slate-500 sm:ml-auto sm:w-auto">{activeHodReviewRows.length} of {activeHodReviewTotal} shown</span>
                </div>
                {activeHodReviewRows.length > 0 && activeHodReviewRows.map((review: any) => {
                  const req = review.leave_plan_request
                  if (!req) return null
                  const rId = review.id
                  const action = hodAction[rId]
                  const effectiveStart = req.adjusted_start_date || req.preferred_start_date
                  const effectiveEnd = req.adjusted_end_date || req.preferred_end_date
                  const effectiveDays = req.adjusted_days ?? req.requested_days
                  const isRegionalRoute = String(req.workflow_route || "").toLowerCase() === "regional"
                  const isManagerStage = isRegionalManager && isRegionalRoute && (String(req.status || "") === "pending_regional_manager_approval" || String(req.workflow_stage || "").toLowerCase() === "pending_regional_manager_approval")
                  const isRegionalAnnualManagerRequest = isManagerStage && ["annual", "annual_leave"].includes(String(req.leave_type_key || "").toLowerCase())
                  const regionalApprovalWindowOpen = !isRegionalAnnualManagerRequest || isRegionalManagerApprovalWindowOpen(req)
                  const regionalApprovalOpensOn = isRegionalAnnualManagerRequest ? getRegionalManagerApprovalOpensOn(req) : null
                  const hasSavedManagerMemoTable = Boolean(req.adjustment_breakdown?.regional_manager_memo_table)
                  const staleManagerMemoTable = isRegionalAnnualManagerRequest && hasSavedManagerMemoTable && !isRegionalManagerMemoTableSourceCurrent(req)
                  const awaitingRegionalHrReference = isRegionalManager && isRegionalAnnualAwaitingHrReference(req)
                  const forwardedMissingRegionalReference = isRegionalManager && isRegionalAnnualMissingReferenceReview(review)
                  const hasOfficialRegionalReference = Boolean(getSavedRegionalReference(req))
                  const managerActionOptions = isRegionalAnnualManagerRequest
                    ? ["approve", "approve_adjusted", "recommend_change", "reject"] as const
                    : ["approve", "recommend_change", "reject"] as const
                  const displayStatus = isManagerStage ? "pending_regional_manager_approval" : req.status
                  const canAct = !awaitingRegionalHrReference
                    && (!isRegionalAnnualManagerRequest || hasOfficialRegionalReference)
                    && (!isRegionalRoute || ["regional_manager", "regional_manager_officer"].includes(normalizedRole))
                    && regionalApprovalWindowOpen
                    && !staleManagerMemoTable
                  return (
                    <Card key={rId} className="border shadow-sm">
                      <CardContent className="p-5">
                        {hodReviewView === "missing-reference" && forwardedMissingRegionalReference && (
                          <label className="mb-3 flex w-fit cursor-pointer items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-950">
                            <Checkbox
                              checked={missingReferenceReturnIds.includes(String(req.id))}
                              onCheckedChange={(checked) => setMissingReferenceReturnIds((current) => checked === true
                                ? Array.from(new Set([...current, String(req.id)]))
                                : current.filter((id) => id !== String(req.id)))}
                              aria-label={`Select ${fmtName(req.user)} to return to Regional HR for a reference`}
                            />
                            Select to return to Regional HR
                          </label>
                        )}
                        <div className="flex items-start justify-between mb-4">
                          <div>
                            <p className="font-semibold text-slate-800">{fmtName(req.user)}</p>
                            <p className="text-xs text-slate-500">
                              {String(req.user?.departments?.name || "—")} · {String(req.user?.employee_id || "")}
                            </p>
                          </div>
                          <Badge className={`text-xs border ${getStatusColor(displayStatus)}`}>
                            {getStatusLabel(displayStatus)}
                          </Badge>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
                          <InfoPill label="Leave Type" value={leaveTypeLabelShort(req.leave_type_key)} />
                          <InfoPill label={req.adjusted_start_date ? "Adjusted Start" : "Start"} value={fmtDate(effectiveStart)} />
                          <InfoPill label={req.adjusted_end_date ? "Adjusted End" : "End"} value={fmtDate(effectiveEnd)} />
                          <InfoPill label="Days" value={String(effectiveDays)} highlight />
                        </div>
                        {(req.adjusted_start_date || req.adjusted_end_date) && (
                          <p className="mb-4 text-xs text-slate-600">
                            Staff submitted {fmtDate(req.preferred_start_date)}–{fmtDate(req.preferred_end_date)}; Regional HR adjusted the approved period above.
                          </p>
                        )}
                        {req.reason && (
                          <p className="text-xs text-slate-600 bg-slate-50 p-2 rounded border border-slate-200 mb-4">
                            <strong>Reason:</strong> {req.reason}
                          </p>
                        )}
                        {["regional_manager", "regional_manager_officer"].includes(normalizedRole) && String(req.workflow_route || "").toLowerCase() === "regional" && (
                          <div className="mb-4 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                            <Label className="text-xs font-semibold text-amber-900">Official leave memo reference</Label>
                            <Input
                              value={getSavedRegionalReference(req)}
                              readOnly
                              placeholder="Awaiting Regional HR reference"
                              className="h-9 bg-white font-mono text-sm read-only:bg-muted/60"
                            />
                            <p className="text-[10px] text-amber-800">Regional HR can correct this in Leave Office → Forwarded to Manager. Saving updates the shared reference used by review and memo views; managers cannot change it.</p>
                          </div>
                        )}
                        {isRegionalAnnualManagerRequest && getSavedRegionalReference(req) && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="mb-4 border-blue-300 text-blue-800 hover:bg-blue-50"
                            onClick={() => openRegionalManagerMemoReview(review)}
                          >
                            <FileText className="mr-1.5 h-4 w-4" /> Preview / edit memo
                            {req.memo_draft_last_edited_at && <span className="ml-1 text-[10px] text-emerald-700">Draft saved</span>}
                          </Button>
                        )}
                        <StaffHistoryPanel
                          history={staffHistoryByUser[String(req.user?.id || "")] || []}
                          currentRequestId={req.id}
                        />
                        {canAct ? (
                        <div className="space-y-3">
                          <div className="flex gap-2 flex-wrap">
                            {managerActionOptions.map((act) => (
                              <Button key={act} size="sm"
                                variant={action === act ? "default" : "outline"}
                                onClick={() => {
                                  setHodAction((p) => ({ ...p, [rId]: act }))
                                  if (act === "approve_adjusted" || act === "recommend_change") {
                                    setHodAdjStart((p) => ({ ...p, [rId]: p[rId] || String(req.adjusted_start_date || req.preferred_start_date || "") }))
                                    setHodAdjEnd((p) => ({ ...p, [rId]: p[rId] || String(req.adjusted_end_date || req.preferred_end_date || "") }))
                                  }
                                }}
                                className={action === act
                                  ? act === "approve" || act === "approve_adjusted" ? "bg-emerald-600 hover:bg-emerald-700"
                                  : act === "reject" ? "bg-red-600 hover:bg-red-700"
                                  : "bg-blue-600 hover:bg-blue-700"
                                  : ""
                                }>
                                {act === "approve" ? "Approve" : act === "approve_adjusted" ? "Adjust & Approve" : act === "reject" ? "Reject" : "Request Changes"}
                              </Button>
                            ))}
                          </div>
                          {action && action !== "approve" && (
                            <Textarea
                              placeholder={action === "reject" ? "Reason for rejection (required)" : action === "approve_adjusted" ? "Reason for final date adjustment (required)" : "Recommendation / changes needed"}
                              value={hodNote[rId] || ""}
                              onChange={(e) => setHodNote((p) => ({ ...p, [rId]: e.target.value }))}
                              rows={2} className="resize-none text-sm"
                            />
                          )}
                          {(action === "recommend_change" || action === "approve_adjusted") && (
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <Label className="text-xs">{action === "approve_adjusted" ? "Final Start Date" : "Suggested Start Date"}</Label>
                                <Input type="date" value={hodAdjStart[rId] || ""}
                                  onChange={(e) => setHodAdjStart((p) => ({ ...p, [rId]: e.target.value }))} className="h-9" />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs">{action === "approve_adjusted" ? "Final End Date" : "Suggested End Date"}</Label>
                                <Input type="date" value={hodAdjEnd[rId] || ""}
                                  onChange={(e) => setHodAdjEnd((p) => ({ ...p, [rId]: e.target.value }))} className="h-9" />
                              </div>
                            </div>
                          )}
                          {action && (
                            <Button size="sm"
                              onClick={() => submitHodReview(rId, req.id)}
                              disabled={hodSubmitting === rId}
                              className="bg-green-700 hover:bg-green-800">
                              {hodSubmitting === rId ? "Submitting…" : action === "approve_adjusted" ? "Approve With Adjusted Dates" : "Submit Review"}
                            </Button>
                          )}
                        </div>
                        ) : (
                          <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                            {awaitingRegionalHrReference
                              ? "Regional HR has not entered the official reference or forwarded this request yet. It is visible here for tracking, but cannot be approved until HR completes that step."
                              : isRegionalAnnualManagerRequest && !hasOfficialRegionalReference
                                ? "The official Regional HR reference is missing. Approval is blocked until Regional HR records it and forwards the request."
                                : staleManagerMemoTable
                                  ? "Regional HR changed the dates after this memo was saved. Reopen Preview / Edit Memo and save the refreshed table before taking approval action."
                                  : isRegionalAnnualManagerRequest && !regionalApprovalWindowOpen
                                    ? `This annual leave remains visible, but Regional Manager actions unlock ${regionalApprovalOpensOn ? `on ${fmtDate(regionalApprovalOpensOn)}` : "within two months of its start date"}. The official reference is already on file.`
                                    : "Read-only view: only the assigned Regional Manager may approve, reject, return, or modify this regional request."}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  )
                })}

                {hodReviewView === "ready" && regionalManagerReadyPageCount > 1 && (
                  <div className="flex items-center justify-center gap-3">
                    <Button size="sm" variant="outline" disabled={regionalManagerReadyPage <= 1} onClick={() => setRegionalManagerReadyPage((page) => Math.max(1, page - 1))}>Previous</Button>
                    <span className="text-sm text-muted-foreground">Page {safeRegionalManagerReadyPage} of {regionalManagerReadyPageCount}</span>
                    <Button size="sm" variant="outline" disabled={regionalManagerReadyPage >= regionalManagerReadyPageCount} onClick={() => setRegionalManagerReadyPage((page) => Math.min(regionalManagerReadyPageCount, page + 1))}>Next</Button>
                  </div>
                )}

                {hodReviewView !== "ready" && hodWorkedOnReviews.length > 0 && (
                  <Card className="border border-blue-200 bg-blue-50/40">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm text-blue-900">Worked On Requests</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      {hodWorkedOnReviews.map((review: any) => {
                        const req = review.leave_plan_request
                        if (!req) return null
                        return (
                          <div key={review.id} className="rounded-lg border border-blue-100 bg-white p-3">
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-sm font-semibold text-slate-800">{fmtName(req.user)}</p>
                                <p className="text-xs text-slate-500">{leaveTypeLabelShort(req.leave_type_key)} · {fmtDate(req.preferred_start_date)} to {fmtDate(req.preferred_end_date)}</p>
                              </div>
                              <Badge className={`text-xs border ${getStatusColor(req.status)}`}>{getStatusLabel(req.status)}</Badge>
                            </div>
                            {review.decision === "pending" && ["approved", "rejected", "changes_requested"].includes(String(req.hod_decision || "").toLowerCase()) ? (
                              <p className="mt-2 text-xs text-muted-foreground">This request was actioned by another linked reviewer. No further action is available at this stage.</p>
                            ) : review.recommendation ? (
                              <p className="mt-2 text-xs text-slate-600"><strong>Your note:</strong> {review.recommendation}</p>
                            ) : null}
                          </div>
                        )
                      })}
                    </CardContent>
                  </Card>
                )}

              </div>
            )}

            {isHod && (
              <Card className="border border-orange-200 bg-orange-50/30 mt-4">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm text-orange-900 flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-orange-500 inline-block" />
                    Staff Resumption Confirmations
                  </CardTitle>
                  <p className="text-xs text-orange-700 mt-1">
                    Confirm that staff have resumed work after their approved leave. Search by name or employee ID.
                  </p>
                </CardHeader>
                <CardContent>
                  <HODResumptionConfirmations viewerRole={normalizedRole} />
                </CardContent>
              </Card>
            )}
            </>}
            <Dialog
              open={Boolean(regionalManagerMemoReview)}
              onOpenChange={(open) => {
                if (!open && !regionalManagerMemoSaving) setRegionalManagerMemoReview(null)
              }}
            >
              <DialogContent className="flex h-[92vh] max-h-[92vh] !w-[96vw] !max-w-[96vw] sm:!max-w-[96vw] flex-col overflow-hidden p-0">
                <DialogHeader className="shrink-0 border-b border-border px-5 py-4">
                  <DialogTitle className="flex items-center gap-2">
                    <FileText className="h-5 w-5 text-primary" /> Regional annual leave memo
                  </DialogTitle>
                  <DialogDescription>
                    Preview and edit the manager memo, then save its draft before signing. Saving does not approve the leave.
                  </DialogDescription>
                </DialogHeader>
                {regionalManagerMemoReview?.leave_plan_request && (() => {
                  const memoRequest = regionalManagerMemoReview.leave_plan_request
                  const startDate = String(regionalManagerMemoTable.startDate || memoRequest.memo_preview_start_date || memoRequest.adjusted_start_date || memoRequest.preferred_start_date || "")
                  const endDate = String(regionalManagerMemoTable.endDate || memoRequest.memo_preview_end_date || memoRequest.adjusted_end_date || memoRequest.preferred_end_date || "")
                  const approvedDays = Number(regionalManagerMemoTable.grantedDays || memoRequest.memo_preview_days || memoRequest.adjusted_days || memoRequest.requested_days || 0)
                  const entitledDays = Number(regionalManagerMemoTable.entitledDays || memoRequest.entitlement_days || memoRequest.annual_leave_days || approvedDays)
                  const entitledLabel = `${entitledDays} day(s)`
                  const memoRemarks = regionalManagerMemoTable.remarks.trim() || "No day adjustment applied"
                  const reference = getSavedRegionalReference(memoRequest)
                  const approvalOpensOn = getRegionalManagerApprovalOpensOn(memoRequest)
                  const approvalWindowOpen = isRegionalManagerApprovalWindowOpen(memoRequest)
                  const ccList = buildLeaveMemoCc(regionalManagerMemoCc, permanentCcRecipients).split(/\r?\n/).filter(Boolean)
                  const regionalHolidayDates = holidays.map((holiday) => holiday.holiday_date)
                  const memoTableDates = startDate ? calculateAnnualLeaveMemoDates({ startDate, entitlementDays: entitledDays, grantedDays: approvedDays, daysAlreadyEnjoyed: 0, travellingDays: 0, holidayDates: regionalHolidayDates, grantedDaysIncludesPublicHolidays: true }) : null
                  const resumeDate = String(isValidIsoDateValue(endDate) ? getNextWorkingDay(endDate, regionalHolidayDates).toISOString().slice(0, 10) : memoTableDates?.resumptionDate?.toISOString().slice(0, 10) || memoRequest.memo_preview_return_date || nextBusinessDateIso(endDate) || "")
                  return (
                    <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 lg:grid-cols-2">
                      <div className="min-h-0 overflow-y-auto rounded-xl border border-border bg-muted/40 p-3 sm:p-5">
                        <article className="mx-auto max-w-2xl space-y-4 border border-border bg-background p-6 shadow-sm sm:p-8">
                          <header className="border-b border-border pb-4 text-center font-serif">
                            <p className="text-base font-bold tracking-wide text-primary">QUALITY CONTROL COMPANY LTD.</p>
                            <p className="text-sm font-semibold text-primary">(COCOBOD)</p>
                            <p className="mt-1 text-xs text-muted-foreground">P.O. Box M54 · Accra, Ghana</p>
                          </header>
                          <div className="flex justify-between gap-4 text-xs">
                            <div>
                              <p><strong>Our Ref No:</strong> {reference}</p>
                              <p><strong>Your Ref No:</strong> —</p>
                            </div>
                            <p className="text-right">Date: {fmtFormalDate(new Date().toISOString())}</p>
                          </div>
                          <div className="space-y-1 text-sm">
                            <p className="font-bold uppercase">{fmtName(memoRequest.user)} · {memoRequest.user?.employee_id || "No employee ID"}</p>
                            <p className="uppercase text-muted-foreground">{memoRequest.user?.position || ""}</p>
                            <p className="uppercase text-muted-foreground">{memoRequest.user?.departments?.name || ""}</p>
                          </div>
                          <div className="grid grid-cols-[auto_1fr] gap-x-4 text-sm leading-6">
                            <p className="font-medium">THRO:</p>
                            <div className="font-serif">
                              <p>{regionalManagerMemoThrough.title.toUpperCase()}</p>
                              <p>{regionalManagerMemoThrough.organization.toUpperCase()}</p>
                              <p>{regionalManagerMemoThrough.office.toUpperCase()}</p>
                            </div>
                          </div>
                          <h2 className="border-y border-border py-3 text-center text-sm font-bold uppercase underline">
                            {regionalManagerMemoSubject || `ANNUAL LEAVE ADVICE FOR ${String(regionalManagerMemoTable.startDate || '').match(/^(\d{4})/)?.[1] || new Date().getFullYear() + 1}`}
                          </h2>
                          <div className="min-h-28 whitespace-pre-wrap text-sm leading-6 text-foreground">
                            {regionalManagerMemoBody || "The memo body is empty. Add leave details in the editor before saving."}
                          </div>
                          <div className="overflow-x-auto rounded border border-border">
                            <table className="w-full border-collapse text-xs">
                              <caption className="sr-only">Final annual leave dates and days</caption>
                              <thead className="bg-muted/60">
                                <tr>
                                  <th scope="col" className="border border-border px-2 py-2 text-left">Entitled</th>
                                  <th scope="col" className="border border-border px-2 py-2 text-left">Granted</th>
                                  <th scope="col" className="border border-border px-2 py-2 text-left">From</th>
                                  <th scope="col" className="border border-border px-2 py-2 text-left">To</th>
                                  <th scope="col" className="border border-border px-2 py-2 text-left">Remarks</th>
                                </tr>
                              </thead>
                              <tbody>
                                <tr>
                                  <td className="border border-border px-2 py-2">{entitledLabel}</td>
                                  <td className="border border-border px-2 py-2 font-semibold">{approvedDays}</td>
                                  <td className="border border-border px-2 py-2">{fmtFormalDate(startDate)}</td>
                                  <td className="border border-border px-2 py-2">{fmtFormalDate(endDate)}</td>
                                  <td className="border border-border px-2 py-2">{memoRemarks}</td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                          <section aria-label="Leave review and approval trail" className="space-y-1 rounded border border-border bg-muted/30 p-3 text-xs">
                            <p className="font-semibold text-foreground">Review and approval trail</p>
                            <p className="text-muted-foreground">Regional route: Regional HR Office → Regional Manager</p>
                            {memoRequest.hod_reviewer_name ? (
                              <p>HOD endorsement: {memoRequest.hod_reviewer_name} · {String(memoRequest.hod_decision || "pending").replace(/_/g, " ")}{memoRequest.hod_reviewed_at ? ` · ${fmtDate(memoRequest.hod_reviewed_at)}` : ""}</p>
                            ) : (
                              <p className="text-muted-foreground">HOD endorsement: Not required for this regional route</p>
                            )}
                            <p>Regional HR Office: {memoRequest.hr_office_reviewer_name || "Review completed"}{memoRequest.hr_office_reviewed_at ? ` · ${fmtDate(memoRequest.hr_office_reviewed_at)}` : ""}</p>
                            <p>Regional Manager: {memoRequest.regional_manager_approved_at ? `${memoRequest.regional_manager_name || "Approved"} · ${fmtDate(memoRequest.regional_manager_approved_at)}` : "Pending approval; signature is applied after approval."}</p>
                          </section>
                          {resumeDate && <p className="text-sm">You are to resume duty on <strong>{fmtFormalDate(resumeDate)}</strong>.</p>}
                          {!regionalManagerMemoBody.toLowerCase().includes("pleasant and relaxing vacation") && (
                            <p className="text-sm">We wish you a pleasant and relaxing vacation.</p>
                          )}
                          <div className="border-t border-border pt-5 font-serif text-sm">
                            <p className="font-semibold">Regional Manager signature</p>
                            <p className="text-xs italic text-muted-foreground">Signature is applied after approval.</p>
                          </div>
                          <div className="border-t border-border pt-3 text-xs">
                            <p className="font-bold">cc:</p>
                            {ccList.map((recipient) => <p key={recipient}>{recipient}</p>)}
                          </div>
                        </article>
                      </div>
                      <div className="min-h-0 overflow-y-auto space-y-3">
                        {!approvalWindowOpen && (
                          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                            You can prepare and save this memo now. Approval actions unlock {approvalOpensOn ? `on ${fmtDate(approvalOpensOn)}` : "within two months of the leave start date"}.
                          </div>
                        )}
                        <section aria-labelledby="regional-manager-memo-through-title" className="space-y-3 rounded-lg border border-border bg-background p-4">
                          <div>
                            <h3 id="regional-manager-memo-through-title" className="text-sm font-semibold">THRO / Through routing</h3>
                            <p className="mt-1 text-xs text-muted-foreground">These lines appear above the memo subject. Saved values carry into the approved PDF.</p>
                          </div>
                          <div className="grid gap-3 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label htmlFor="regional-memo-through-title">Through title</Label>
                              <Input id="regional-memo-through-title" maxLength={120} value={regionalManagerMemoThrough.title} onChange={(event) => setRegionalManagerMemoThrough((current) => ({ ...current, title: event.target.value }))} placeholder="HR OFFICER" />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor="regional-memo-through-office">Office / region</Label>
                              <Input id="regional-memo-through-office" maxLength={120} value={regionalManagerMemoThrough.office} onChange={(event) => setRegionalManagerMemoThrough((current) => ({ ...current, office: event.target.value }))} placeholder="HR" />
                            </div>
                            <div className="space-y-1 sm:col-span-2">
                              <Label htmlFor="regional-memo-through-organization">Organization</Label>
                              <Input id="regional-memo-through-organization" maxLength={160} value={regionalManagerMemoThrough.organization} onChange={(event) => setRegionalManagerMemoThrough((current) => ({ ...current, organization: event.target.value }))} placeholder="QUALITY CONTROL COMPANY LIMITED" />
                            </div>
                          </div>
                        </section>
                        <section aria-labelledby="regional-manager-memo-table-title" className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/60 p-4">
                          <div>
                            <h3 id="regional-manager-memo-table-title" className="text-sm font-semibold text-blue-950">Annual leave table figures</h3>
                            <p className="mt-1 text-xs leading-relaxed text-blue-900">Edit entitled and granted days and the table remarks. The start date follows Regional HR&apos;s saved date; the end and return dates recalculate from granted working days. Use Adjust &amp; Approve on the request card to change dates directly.</p>
                          </div>
                          <div className="grid gap-3 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label htmlFor="regional-memo-entitled-days">Entitled days (total)</Label>
                              <Input id="regional-memo-entitled-days" type="number" min="0" max="365" step="1" value={regionalManagerMemoTable.entitledDays} onChange={(event) => setRegionalManagerMemoTable((current) => ({ ...current, entitledDays: event.target.value }))} />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor="regional-memo-granted-days">Granted working days</Label>
                              <Input
                                id="regional-memo-granted-days"
                                type="number"
                                min="1"
                                max="365"
                                step="1"
                                value={regionalManagerMemoTable.grantedDays}
                                onChange={(event) => {
                                  const value = event.target.value
                                  const days = Number(value)
                                  const currentTable = regionalManagerMemoTable
                                  const start = currentTable.startDate || startDate
                                  const previousEnd = currentTable.endDate || endDate
                                  const previousDays = Number(currentTable.grantedDays || approvedDays)
                                  if (!Number.isInteger(days) || days < 1 || days > 365 || !start) {
                                    setRegionalManagerMemoTable((current) => ({ ...current, grantedDays: value }))
                                    return
                                  }
                                  const dateCalculation = calculateAnnualLeaveMemoDates({
                                    startDate: start,
                                    entitlementDays: Number(currentTable.entitledDays || entitledDays),
                                    grantedDays: days,
                                    daysAlreadyEnjoyed: 0,
                                    travellingDays: 0,
                                    holidayDates: holidays.map((holiday) => holiday.holiday_date),
                                    grantedDaysIncludesPublicHolidays: true,
                                  })
                                  const nextEnd = dateCalculation.endDate.toISOString().slice(0, 10)
                                  setRegionalManagerMemoTable((current) => ({ ...current, grantedDays: value, endDate: nextEnd }))
                                  setRegionalManagerMemoBody((body) => stripAnnualLeavePeriodSentence(
                                    syncMemoLeaveDates(body, { start, end: previousEnd, days: previousDays }, { start, end: nextEnd, days }),
                                  ))
                                }}
                              />
                            </div>
                            <div className="space-y-1 sm:col-span-2">
                              <Label htmlFor="regional-memo-table-remarks">Table remarks</Label>
                              <Textarea id="regional-memo-table-remarks" rows={2} maxLength={1000} value={regionalManagerMemoTable.remarks} onChange={(event) => setRegionalManagerMemoTable((current) => ({ ...current, remarks: event.target.value }))} placeholder="Explain the leave day adjustments" />
                            </div>
                          </div>
                        </section>
                        <TrackedMemoEditor
                          title="Annual leave memo draft"
                          originalLabel={memoRequest.memo_preview_has_saved_manager_draft ? "Previously saved manager draft" : "Official annual leave template"}
                          currentLabel="Regional Manager draft"
                          originalSubject={regionalManagerMemoBase.subject}
                          originalBody={regionalManagerMemoBase.body}
                          originalCc={regionalManagerMemoBase.cc}
                          subject={regionalManagerMemoSubject}
                          body={regionalManagerMemoBody}
                          cc={regionalManagerMemoCc}
                          onSubjectChange={setRegionalManagerMemoSubject}
                          onBodyChange={setRegionalManagerMemoBody}
                          onCcChange={setRegionalManagerMemoCc}
                          showCc
                          fixedCcRecipients={permanentCcRecipients}
                          bodyRows={18}
                          bodyPlaceholder="Review and edit the memo wording before approval. Leave dates and days remain grounded in the request and official table."
                        />
                      </div>
                    </div>
                  )
                })()}
                <DialogFooter className="shrink-0 border-t border-border px-5 py-3">
                  <div className="flex w-full flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">Save Draft stores the memo only; approval and signing remain separate actions on the request.</p>
                    <div className="flex gap-2">
                      <Button type="button" variant="outline" disabled={regionalManagerMemoSaving} onClick={() => setRegionalManagerMemoReview(null)}>Close</Button>
                      <Button type="button" disabled={regionalManagerMemoSaving || !regionalManagerMemoSubject.trim() || !regionalManagerMemoBody.trim()} onClick={() => void saveRegionalManagerMemoDraft()}>
                        {regionalManagerMemoSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                        {regionalManagerMemoSaving ? "Saving draft…" : "Save Draft"}
                      </Button>
                    </div>
                  </div>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>}

          {/* HR Executive HOD Review ─────────────────────────���────────── */}
          {activeTab === "hr-exec-hod-review" && <div>
            <div className="mb-4 p-4 bg-blue-50 border border-blue-200 rounded-lg">
              <p className="text-sm font-semibold text-blue-900 flex items-center gap-2">
                <span className="text-lg">📋</span> HOD Review for Your Linked Staff
              </p>
              <p className="text-xs text-blue-800 mt-2">Review and approve leave requests from all your department&apos;s staff members.</p>
            </div>
            {hodReviewLoading ? (
              <div className="text-center py-8 text-slate-500"><span className="animate-spin inline-block">⏳</span> Loading...</div>
            ) : hodReviewRequests.length === 0 ? (
              <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                <UserCheck className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                <p className="font-medium">No pending reviews</p>
                <p className="text-sm mt-1">All leave requests from your staff have been reviewed.</p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-white p-3">
                  <Select value={hrExecHodLocationFilter} onValueChange={setHrExecHodLocationFilter}>
                    <SelectTrigger className="h-8 w-44"><SelectValue placeholder="All locations" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All locations</SelectItem>
                      {allLeaveLocations.map((loc) => <SelectItem key={loc} value={loc}>{loc}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={hrExecHodDeptFilter} onValueChange={setHrExecHodDeptFilter}>
                    <SelectTrigger className="h-8 w-44"><SelectValue placeholder="All departments" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All departments</SelectItem>
                      {allLeaveDepts.map((dept) => <SelectItem key={dept} value={dept}>{dept}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => downloadLeaveRequestsExcel(
                      hodReviewRequests.filter((r: any) => {
                        const loc = hrExecHodLocationFilter === "all" ? true : String(r.user?.location?.name || "") === hrExecHodLocationFilter
                        const dept = hrExecHodDeptFilter === "all" ? true : String(r.user?.departments?.name || "") === hrExecHodDeptFilter
                        return loc && dept
                      }),
                      `hod-review-requests-${new Date().toISOString().slice(0, 10)}.xlsx`,
                      "HOD Reviews",
                    )}
                  >
                    <Download className="w-3 h-3 mr-1" /> Export Excel
                  </Button>
                  <span className="w-full text-xs text-slate-500 sm:ml-auto sm:w-auto">{hodReviewRequests.filter((r: any) => {
                    const loc = hrExecHodLocationFilter === "all" ? true : String(r.user?.location?.name || "") === hrExecHodLocationFilter
                    const dept = hrExecHodDeptFilter === "all" ? true : String(r.user?.departments?.name || "") === hrExecHodDeptFilter
                    return loc && dept
                  }).length} of {hodReviewRequests.length} shown</span>
                </div>
                {hodReviewRequests.filter((r: any) => {
                  const loc = hrExecHodLocationFilter === "all" ? true : String(r.user?.location?.name || "") === hrExecHodLocationFilter
                  const dept = hrExecHodDeptFilter === "all" ? true : String(r.user?.departments?.name || "") === hrExecHodDeptFilter
                  return loc && dept
                }).map((req: any) => (
                  <Card key={req.id} className="border shadow-sm">
                    <CardContent className="p-5">
                      <div className="flex items-start justify-between mb-4">
                        <div>
                          <p className="font-semibold text-slate-800">{fmtName(req.user)}</p>
                          <p className="text-xs text-slate-500">
                            {String(req.user?.departments?.name || "—")} · {String(req.user?.employee_id || "")}
                          </p>
                        </div>
                        <Badge className={`text-xs border ${getStatusColor(req.status)}`}>
                          {getStatusLabel(req.status)}
                        </Badge>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
                        <InfoPill label="Leave Type" value={leaveTypeLabelShort(req.leave_type_key)} />
                        <InfoPill label="Start" value={fmtDate(req.preferred_start_date)} />
                        <InfoPill label="End" value={fmtDate(req.preferred_end_date)} />
                        <InfoPill label="Days" value={String(req.requested_days)} highlight />
                      </div>
                      <p className="text-sm text-slate-600 mb-4">{req.reason || "—"}</p>
                      <div className="text-xs text-slate-500 mb-4">
                        <p>
                          <span className="font-medium">Submitted:</span>{" "}
                          {req.submitted_at || req.created_at ? fmtDate(req.submitted_at || req.created_at) : "—"}
                        </p>
                        {Array.isArray(req.hod_reviewers) && req.hod_reviewers.length > 0 && (
                          <p className="mt-1">
                            <span className="font-medium">Assigned HOD{req.hod_reviewers.length > 1 ? "s" : ""}:</span>{" "}
                            {req.hod_reviewers.join(", ")}
                          </p>
                        )}
                      </div>
                      <Button className="w-full" onClick={() => {/* Open review modal to approve/reject */}}>
                        Review Request
                      </Button>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>}

          {/* HR Leave Office ───────────────────────────────────────── */}
          {activeTab === "hr-office" && <div>
            <AnnualDateEditNote variant={isRegionalHr ? "regional" : "hr-office"} />
            {/* Tabs moved to top for easy access */}
            <Tabs value={hrOfficeTab} onValueChange={(value) => {
              setHrOfficeTab(value)
              setHrOfficePage(1)
              if (value === "returned") {
                setHrOfficeSearch("")
                setHrOfficeStatusFilter("all")
                setHrOfficeAnnualMonthFilter("all")
                setHrOfficeLocationFilter("all")
                setHrOfficeRankFilter("all")
                setHrOfficeDeptFilter("all")
              }
            }} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <TabsList className="flex h-auto flex-wrap justify-start gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1.5">
                  <TabsTrigger value="operations" className="rounded-lg data-[state=active]:bg-emerald-600 data-[state=active]:text-white data-[state=active]:shadow-sm text-xs sm:text-sm px-3 sm:px-4 py-1.5">Operations</TabsTrigger>
                  {!isRegionalHr && (
                    <TabsTrigger value="returned" className="rounded-lg data-[state=active]:bg-amber-600 data-[state=active]:text-white data-[state=active]:shadow-sm text-xs sm:text-sm px-3 sm:px-4 py-1.5">
                      Rejected Memos <Badge variant="secondary" className="ml-1">{hrOfficeReturnedQueue.length}</Badge>
                    </TabsTrigger>
                  )}
                  {isRegionalHr && (
                    <TabsTrigger value="forwarded" className="rounded-lg data-[state=active]:bg-blue-700 data-[state=active]:text-white data-[state=active]:shadow-sm text-xs sm:text-sm px-3 sm:px-4 py-1.5">
                      Forwarded to Manager <Badge variant="secondary" className="ml-1">{regionalForwardedRequests.length}</Badge>
                    </TabsTrigger>
                  )}
                  {canManageLeaveTypePolicy && !isRegionalHr && (
                    <TabsTrigger value="leave-policy" className="rounded-lg data-[state=active]:bg-blue-600 data-[state=active]:text-white data-[state=active]:shadow-sm text-xs sm:text-sm px-3 sm:px-4 py-1.5">Leave Policy</TabsTrigger>
                  )}
                  {canManageLeaveTypePolicy && !isRegionalHr && (
                    <TabsTrigger value="holidays" className="rounded-lg data-[state=active]:bg-amber-600 data-[state=active]:text-white data-[state=active]:shadow-sm text-xs sm:text-sm px-3 sm:px-4 py-1.5">Holidays</TabsTrigger>
                  )}
                  {canViewLeaveAnalytics && !isRegionalHr && (
                    <TabsTrigger value="analytics" className="rounded-lg data-[state=active]:bg-purple-600 data-[state=active]:text-white data-[state=active]:shadow-sm text-xs sm:text-sm px-3 sm:px-4 py-1.5">Analytics</TabsTrigger>
                  )}
                </TabsList>
                
                {/* Collapsible toggle for queue controls - only show in Operations tab */}
                {hrOfficeTab === "operations" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setHrOfficeControlsExpanded(!hrOfficeControlsExpanded)}
                    className="gap-2 text-slate-600 hover:text-slate-800"
                  >
                    {hrOfficeControlsExpanded ? (
                      <>
                        <ChevronUp className="h-4 w-4" />
                        Hide Queue Controls
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-4 w-4" />
                        Show Queue Controls ({hrOfficeQueue.length} in queue)
                      </>
                    )}
                  </Button>
                )}
              </div>

              {/* Collapsible queue controls - only show in Operations tab */}
              {hrOfficeTab === "operations" && hrOfficeControlsExpanded && (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4 animate-in slide-in-from-top-2 duration-200">
                  <Alert className="border-blue-200 bg-blue-50">
                    <ClipboardList className="h-4 w-4 text-blue-600" />
                    <AlertDescription className="text-xs text-blue-800 ml-1">
                      {isRegionalHr
                        ? "Review requests still awaiting Regional HR, adjust dates and days, then forward them to the Regional Manager. Forwarded requests leave this action queue and remain visible in the Forwarded to Manager tab."
                        : "Review HOD-approved requests in Operations. Use Rejected Memos to correct returns from HR Executive and forward them again for approval."}
                    </AlertDescription>
                  </Alert>

                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wide text-emerald-700">Queue Size</p>
                      <p className="text-xl font-bold text-emerald-900">{hrOfficeQueue.length}</p>
                    </div>
                    <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wide text-blue-700">HOD Approved</p>
                      <p className="text-xl font-bold text-blue-900">
                        {hrOfficeQueue.filter((row: any) => String(row?.status || "") === "hod_approved").length}
                      </p>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wide text-amber-700">Manager Confirmed</p>
                      <p className="text-xl font-bold text-amber-900">
                        {hrOfficeQueue.filter((row: any) => String(row?.status || "") === "manager_confirmed").length}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wide text-slate-600">Showing</p>
                      <p className="text-xl font-bold text-slate-900">{hrOfficeFilteredQueue.length}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-3">
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant={hrOfficeShowArchived ? "outline" : "default"}
                        className={!hrOfficeShowArchived ? "bg-emerald-600 hover:bg-emerald-700" : ""}
                        onClick={() => setHrOfficeShowArchived(false)}
                      >
                        Active Queue
                      </Button>
                      <Button
                        size="sm"
                        variant={hrOfficeShowArchived ? "default" : "outline"}
                        className={hrOfficeShowArchived ? "bg-blue-700 hover:bg-blue-800" : ""}
                        onClick={() => setHrOfficeShowArchived(true)}
                      >
                        Archived Queue
                      </Button>
                      {!hrOfficeShowArchived && hrOfficeQueue.length > 0 && (isAdmin || isHrOffice) && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isArchivingAllLeaves}
                          className="border-violet-300 text-violet-700 hover:bg-violet-50 gap-1"
                          onClick={async () => {
                            if (!window.confirm(`Archive all ${hrOfficeQueue.length} leave request${hrOfficeQueue.length !== 1 ? "s" : ""} in the active queue? They will move to the Archived Queue.`)) return
                            setIsArchivingAllLeaves(true)
                            try {
                              const res = await fetch("/api/leave/bulk-archive", { method: "POST" })
                              const json = await res.json()
                              if (!res.ok) throw new Error(json.error || "Failed to archive")
                              toast({ title: "Leaves Archived", description: json.message })
                              await loadData()
                            } catch (e: any) {
                              toast({ title: "Archive Failed", description: e instanceof Error ? e.message : "Unable to archive", variant: "destructive" })
                            } finally {
                              setIsArchivingAllLeaves(false)
                            }
                          }}
                        >
                          {isArchivingAllLeaves ? "Archiving..." : `Archive All (${hrOfficeQueue.length})`}
                        </Button>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <Clock3 className="h-3.5 w-3.5" />
                      Last refresh: {hrOfficeLastRefresh ? fmtDate(hrOfficeLastRefresh) : "—"}
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant={hrOfficeAutoRefresh ? "default" : "outline"}
                        className={hrOfficeAutoRefresh ? "bg-emerald-700 hover:bg-emerald-800" : ""}
                        onClick={() => setHrOfficeAutoRefresh((prev) => !prev)}
                      >
                        {hrOfficeAutoRefresh ? "Auto Refresh ON" : "Auto Refresh OFF"}
                      </Button>
                      <Label className="text-xs text-slate-600">Page Size</Label>
                      <Select value={String(hrOfficePageSize)} onValueChange={(v) => setHrOfficePageSize(Number(v))}>
                        <SelectTrigger className="h-8 w-[120px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="100">100</SelectItem>
                          <SelectItem value="300">300</SelectItem>
                          <SelectItem value="600">600</SelectItem>
                          <SelectItem value="1000">1000</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-white p-3">
                    <div className="relative flex-1 min-w-[220px]">
                      <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
                      <Input
                        value={hrOfficeSearch}
                        onChange={(e) => setHrOfficeSearch(e.target.value)}
                        className="pl-8"
                        placeholder="Search staff, employee ID, leave type, or status"
                      />
                    </div>
                    <Select value={hrOfficeStatusFilter} onValueChange={setHrOfficeStatusFilter}>
                      <SelectTrigger className="h-9 w-40"><SelectValue placeholder="Filter status" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All statuses</SelectItem>
                        {isRegionalHr ? (
                          <>
                            <SelectItem value="pending_regional_hr_review">Pending Regional HR Review</SelectItem>
                            <SelectItem value="pending_regional_hr_office_review">Pending Regional HR Office Review</SelectItem>
                            <SelectItem value="pending_hod_review">Legacy Regional HR Intake</SelectItem>
                            <SelectItem value="regional_changes_requested">Changes Requested</SelectItem>
                          </>
                        ) : (
                          <>
                            <SelectItem value="hod_approved">HOD Approved</SelectItem>
                            <SelectItem value="manager_confirmed">Manager Confirmed</SelectItem>
                          </>
                        )}
                      </SelectContent>
                    </Select>
                    <Select value={hrOfficeAnnualMonthFilter} onValueChange={(value) => { setHrOfficeAnnualMonthFilter(value); setHrOfficePage(1) }}>
                      <SelectTrigger className="h-9 w-48"><SelectValue placeholder="Annual start month" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All annual start months</SelectItem>
                        {ANNUAL_START_MONTH_OPTIONS.map((month) => (
                          <SelectItem key={month.value} value={month.value}>{month.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={hrOfficeLocationFilter} onValueChange={setHrOfficeLocationFilter}>
                      <SelectTrigger className="h-9 w-44"><SelectValue placeholder="All locations" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All locations</SelectItem>
                        {allLeaveLocations.map((loc) => <SelectItem key={loc} value={loc}>{loc}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Select value={hrOfficeRankFilter} onValueChange={setHrOfficeRankFilter}>
                      <SelectTrigger className="h-9 w-40"><SelectValue placeholder="All ranks" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All ranks</SelectItem>
                        {allLeaveRanks.map((rank) => <SelectItem key={rank} value={rank}>{rank}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Select value={hrOfficeDeptFilter} onValueChange={setHrOfficeDeptFilter}>
                      <SelectTrigger className="h-9 w-44"><SelectValue placeholder="All departments" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All departments</SelectItem>
                        {allLeaveDepts.map((dept) => <SelectItem key={dept} value={dept}>{dept}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {(hrOfficeSearch || hrOfficeStatusFilter !== "all" || hrOfficeAnnualMonthFilter !== "all" || hrOfficeLocationFilter !== "all" || hrOfficeRankFilter !== "all" || hrOfficeDeptFilter !== "all") && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-9 text-slate-600"
                        onClick={() => {
                          setHrOfficeSearch("")
                          setHrOfficeStatusFilter("all")
                          setHrOfficeAnnualMonthFilter("all")
                          setHrOfficeLocationFilter("all")
                          setHrOfficeRankFilter("all")
                          setHrOfficeDeptFilter("all")
                          setHrOfficePage(1)
                        }}
                      >
                        Clear filters
                      </Button>
                    )}
                    <Select value={hrOfficeSortBy} onValueChange={setHrOfficeSortBy}>
                      <SelectTrigger className="h-9 w-40">
                        <ArrowUpDown className="mr-2 h-3.5 w-3.5 text-slate-500" />
                        <SelectValue placeholder="Sort" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="priority">Priority (recommended)</SelectItem>
                        <SelectItem value="newest">Newest first</SelectItem>
                        <SelectItem value="oldest">Oldest first</SelectItem>
                        <SelectItem value="longest">Longest leave days</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const selectedMonth = ANNUAL_START_MONTH_OPTIONS.find((month) => month.value === hrOfficeAnnualMonthFilter)
                        const officePrefix = isRegionalHr ? "regional-leave-office" : "hr-leave-office"
                        const filePrefix = selectedMonth
                          ? `${officePrefix}-annual-starting-${selectedMonth.label.toLowerCase()}`
                          : officePrefix
                        downloadLeaveRequestsExcel(
                          hrOfficeExportRows,
                          `${filePrefix}-${new Date().toISOString().slice(0, 10)}.xlsx`,
                          selectedMonth ? `${selectedMonth.label} Annual Leave` : isRegionalHr ? "Regional Leave Office" : "HR Leave Office",
                        )
                      }}
                    >
                      <Download className="w-3 h-3 mr-1" /> Export Excel ({hrOfficeExportRows.length})
                    </Button>
                  </div>
                </div>
              )}
              
              {/* Compact summary bar when controls are collapsed - only in Operations tab */}
              {hrOfficeTab === "operations" && !hrOfficeControlsExpanded && (
                <div className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm">
                  <span className="text-slate-600">
                    <span className="font-semibold text-emerald-700">{hrOfficeQueue.length}</span> in queue
                  </span>
                  <span className="text-slate-400">|</span>
                  <span className="text-slate-600">
                    Showing <span className="font-semibold">{hrOfficeFilteredQueue.length}</span>
                  </span>
                  {hrOfficeSearch && (
                    <>
                      <span className="text-slate-400">|</span>
                      <span className="text-slate-500 text-xs">Search: &quot;{hrOfficeSearch}&quot;</span>
                    </>
                  )}
                  {hrOfficeAnnualMonthFilter !== "all" && (
                    <>
                      <span className="text-slate-400">|</span>
                      <span className="text-slate-500 text-xs">Annual starts: {ANNUAL_START_MONTH_OPTIONS.find((month) => month.value === hrOfficeAnnualMonthFilter)?.label}</span>
                    </>
                  )}
                  <div className="ml-auto flex items-center gap-2">
                    <Select value={hrOfficeAnnualMonthFilter} onValueChange={(value) => { setHrOfficeAnnualMonthFilter(value); setHrOfficePage(1) }}>
                      <SelectTrigger className="h-8 w-40"><SelectValue placeholder="Annual start month" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All annual months</SelectItem>
                        {ANNUAL_START_MONTH_OPTIONS.map((month) => (
                          <SelectItem key={month.value} value={month.value}>{month.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                      <Input
                        value={hrOfficeSearch}
                        onChange={(e) => setHrOfficeSearch(e.target.value)}
                        className="h-8 w-48 pl-7 text-sm"
                        placeholder="Quick search..."
                      />
                    </div>
                  </div>
                </div>
              )}

              {canViewLeaveAnalytics && (
              <TabsContent value="analytics" className="space-y-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Analytics Range</p>
                      <p className="mt-1 text-sm text-slate-600">Filter the HR Leave Office graphics board and export only the visible date window.</p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[170px_170px_auto_auto_auto]">
                      <div className="space-y-1">
                        <Label className="text-xs">Start Date</Label>
                        <Input
                          type="date"
                          value={analyticsRange.start}
                          max={analyticsRange.end}
                          onChange={(e) => setAnalyticsRange((prev) => ({ ...prev, start: e.target.value }))}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">End Date</Label>
                        <Input
                          type="date"
                          value={analyticsRange.end}
                          min={analyticsRange.start}
                          onChange={(e) => setAnalyticsRange((prev) => ({ ...prev, end: e.target.value }))}
                        />
                      </div>
                      <Button
                        variant="outline"
                        className="xl:self-end"
                        onClick={() => setAnalyticsRange(getCurrentMonthRange())}
                      >
                        <CalendarDays className="mr-2 h-4 w-4" /> Current Month
                      </Button>
                      <Button
                        variant="outline"
                        className="xl:self-end"
                        onClick={() => downloadLeaveAnalyticsCsv((hrOfficeAnalytics.records ?? []) as LeaveAnalyticsRecord[], `hr-leave-office-analytics-${analyticsRange.start}-to-${analyticsRange.end}.csv`)}
                        disabled={analyticsLoading || (hrOfficeAnalytics.records?.length ?? 0) === 0}
                      >
                        <Download className="mr-2 h-4 w-4" /> Export CSV
                      </Button>
                      <Button
                        className="bg-emerald-700 hover:bg-emerald-800 xl:self-end"
                        onClick={() => void downloadLeaveAnalyticsPdf((hrOfficeAnalytics.records ?? []) as LeaveAnalyticsRecord[], `hr-leave-office-analytics-${analyticsRange.start}-to-${analyticsRange.end}.pdf`, `HR Leave Office Analytics ${analyticsRange.start} to ${analyticsRange.end}`)}
                        disabled={analyticsLoading || (hrOfficeAnalytics.records?.length ?? 0) === 0}
                      >
                        <Download className="mr-2 h-4 w-4" /> Export PDF
                      </Button>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                    <span>Range: {analyticsData?.rangeStart || analyticsRange.start} to {analyticsData?.rangeEnd || analyticsRange.end}</span>
                    <span>Visible records: {hrOfficeAnalytics.records.length}</span>
                    <span>Unique staff: {Number(hrOfficeAnalytics.totals.unique_staff_in_range || 0)}</span>
                    {analyticsLoading && <span className="font-medium text-emerald-700">Refreshing analytics…</span>}
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                  <ScientificMetricCard
                    label="Outstanding Requests"
                    value={hrOfficeAnalytics.totals.outstanding_requests}
                    hint="Waiting for HR Leave Office action"
                    accent="border-cyan-200"
                    icon={<ClipboardList className="h-5 w-5" />}
                  />
                  <ScientificMetricCard
                    label="Staff On Leave"
                    value={hrOfficeAnalytics.totals.staff_on_leave_now}
                    hint="Approved leave active today"
                    accent="border-emerald-200"
                    icon={<Activity className="h-5 w-5" />}
                  />
                  <ScientificMetricCard
                    label="Yet To Enjoy"
                    value={hrOfficeAnalytics.totals.staff_yet_to_enjoy}
                    hint="Approved leave scheduled ahead"
                    accent="border-amber-200"
                    icon={<Users className="h-5 w-5" />}
                  />
                  <ScientificMetricCard
                    label="Completed Leave"
                    value={hrOfficeAnalytics.totals.staff_completed_leave}
                    hint="Staff who have completed leave"
                    accent="border-violet-200"
                    icon={<CheckCircle2 className="h-5 w-5" />}
                  />
                </div>

                <div className="grid gap-4 xl:grid-cols-[1.15fr_0.85fr]">
                  <Card className="overflow-hidden border border-slate-200 bg-[linear-gradient(135deg,_#071a2f_0%,_#123d67_52%,_#0b7a75_100%)] text-white shadow-lg">
                    <CardContent className="p-5">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-[11px] uppercase tracking-[0.24em] text-cyan-100">HR Leave Office Intelligence</p>
                          <h3 className="mt-2 text-2xl font-semibold tracking-tight">Operational Analytics Board</h3>
                          <p className="mt-2 max-w-2xl text-sm text-slate-200">
                            Monitor outstanding leave actions, approved leave utilization, geographic distribution, and staff leave consumption patterns in one scientific dashboard.
                          </p>
                        </div>
                        <div className="rounded-3xl border border-white/10 bg-white/10 p-4 backdrop-blur-sm">
                          <BarChart3 className="h-7 w-7 text-cyan-100" />
                        </div>
                      </div>
                    </CardContent>
                  </Card>

                  <ScientificBarChart
                    title="Outstanding Flow"
                    rows={hrOfficeAnalytics.outstanding_by_status || []}
                    valueKey="total"
                    colorClass="bg-gradient-to-r from-cyan-500 to-blue-600"
                    emptyMessage="No outstanding leave requests in the HR Office queue."
                    formatter={(row) => getStatusLabel(String(row?.status || ""))}
                  />
                </div>

                <div className="grid gap-4 xl:grid-cols-2">
                  <ScientificBarChart
                    title="Leave Type Distribution"
                    rows={hrOfficeAnalytics.leave_type_breakdown || []}
                    valueKey="total"
                    colorClass="bg-gradient-to-r from-emerald-500 to-teal-500"
                    emptyMessage="No approved leave records available for type analysis."
                    formatter={(row) => `${leaveTypeLabelShort(String(row?.leave_type_key || "annual"))} · now ${Number(row?.on_leave_now || 0)} / upcoming ${Number(row?.upcoming || 0)}`}
                  />
                  <ScientificBarChart
                    title="Location / Rank Exposure"
                    rows={hrOfficeAnalytics.location_ranking || []}
                    valueKey="total"
                    colorClass="bg-gradient-to-r from-violet-500 to-fuchsia-500"
                    emptyMessage="No approved leave records available for location ranking."
                    formatter={(row) => `${String(row?.name || "Unassigned")} · active ${Number(row?.on_leave_now || 0)} / upcoming ${Number(row?.upcoming || 0)}`}
                  />
                </div>

                <CurrentLeaveRoster rows={hrOfficeAnalytics.current_leave_roster || []} />
              </TabsContent>
              )}

              {canManageLeaveTypePolicy && (
                <TabsContent value="leave-policy" className="space-y-6">
                  <Card className="border border-emerald-200 bg-gradient-to-br from-emerald-50/60 to-white shadow-sm">
                    <CardContent className="p-6 space-y-5">
                      <div className="flex items-start gap-3">
                        <div className="rounded-xl bg-emerald-100 p-2.5 text-emerald-700">
                          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                        </div>
                        <div>
                          <p className="text-base font-semibold text-slate-900">Leave Type Policy Management</p>
                          <p className="text-sm text-slate-500 mt-0.5">
                            Edit entitlement days and labels, or add a new leave type for {policyActivePeriod}.
                          </p>
                        </div>
                      </div>

                      <div className="grid gap-3">
                        {leaveTypes.map((leaveTypeOption, index) => {
                          const draft = leaveTypeDrafts[leaveTypeOption.leaveTypeKey] || {
                            leaveTypeLabel: leaveTypeOption.leaveTypeLabel,
                            entitlementDays: String(leaveTypeOption.entitlementDays || 0),
                            isActive: leaveTypeOption.is_active !== false,
                          }
                          const isSaving = leaveTypeSavingKey === leaveTypeOption.leaveTypeKey

                          return (
                            <div
                              key={leaveTypeOption.leaveTypeKey}
                              className="grid gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm md:grid-cols-[1fr_140px_80px_auto]"
                            >
                              <Input
                                value={draft.leaveTypeLabel}
                                onChange={(e) => setLeaveTypeDrafts((prev) => ({
                                  ...prev,
                                  [leaveTypeOption.leaveTypeKey]: {
                                    ...(prev[leaveTypeOption.leaveTypeKey] || draft),
                                    leaveTypeLabel: e.target.value,
                                  },
                                }))}
                                placeholder="Leave type label"
                              />
                              <Input
                                type="number"
                                min="0"
                                value={draft.entitlementDays}
                                onChange={(e) => setLeaveTypeDrafts((prev) => ({
                                  ...prev,
                                  [leaveTypeOption.leaveTypeKey]: {
                                    ...(prev[leaveTypeOption.leaveTypeKey] || draft),
                                    entitlementDays: e.target.value,
                                  },
                                }))}
                                placeholder="Days"
                              />
                              <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2">
                                <div 
                                  className="relative w-10 h-6 bg-slate-300 rounded-full cursor-pointer transition-colors" 
                                  style={{
                                    backgroundColor: draft.isActive !== false ? '#10b981' : '#d1d5db',
                                    opacity: leaveTypeSavingKey === leaveTypeOption.leaveTypeKey ? 0.6 : 1,
                                  }} 
                                  onClick={async () => {
                                    // Compute the new value first, before any state update
                                    const newIsActive = draft.isActive === false ? true : false
                                    // Update local draft state for immediate UI feedback
                                    setLeaveTypeDrafts((prev) => ({
                                      ...prev,
                                      [leaveTypeOption.leaveTypeKey]: {
                                        ...(prev[leaveTypeOption.leaveTypeKey] || draft),
                                        isActive: newIsActive,
                                      },
                                    }))
                                    // Save directly with the computed value — avoids the React
                                    // async-state race where saveExistingLeaveType would read
                                    // the old draft from its closure.
                                    const idx = leaveTypes.findIndex((t) => t.leaveTypeKey === leaveTypeOption.leaveTypeKey)
                                    await saveLeaveTypePolicy({
                                      leaveTypeKey: leaveTypeOption.leaveTypeKey,
                                      leaveTypeLabel: String(draft.leaveTypeLabel || "").trim(),
                                      entitlementDays: Number(draft.entitlementDays),
                                      sortOrder: idx >= 0 ? idx + 1 : 100,
                                      isEnabled: newIsActive,
                                    })
                                  }}
                                >
                                  <div className="absolute top-0.5 w-5 h-5 bg-white rounded-full transition-all" style={{left: draft.isActive !== false ? '18px' : '2px'}} />
                                </div>
                              </div>
                              <Button
                                size="sm"
                                className="bg-emerald-700 hover:bg-emerald-800"
                                disabled={Boolean(leaveTypeSavingKey) || (draft.isActive === leaveTypeOption.is_active && Number(draft.entitlementDays) === leaveTypeOption.entitlementDays)}
                                onClick={() => void saveExistingLeaveType(leaveTypeOption.leaveTypeKey)}
                                title={draft.isActive === leaveTypeOption.is_active && Number(draft.entitlementDays) === leaveTypeOption.entitlementDays ? "Toggle auto-saves immediately. Update entitlement days and click Save to persist." : ""}
                              >
                                {leaveTypeSavingKey === leaveTypeOption.leaveTypeKey ? "Saving..." : "Save"}
                              </Button>
                              <p className="text-[11px] text-slate-400 md:col-span-4">
                                Key: <span className="font-mono">{leaveTypeOption.leaveTypeKey}</span> · Order: {index + 1} · Status: <span className={draft.isActive !== false ? "text-emerald-700 font-medium" : "text-red-600 font-medium"}>{draft.isActive !== false ? 'Active' : 'Inactive'}</span> {leaveTypeSavingKey === leaveTypeOption.leaveTypeKey && <span className="ml-2 inline-flex items-center gap-1 text-emerald-600">● Saving...</span>}
                              </p>
                              {leaveTypeOption.leaveTypeKey === "annual" && (
                                <p className="text-[11px] text-amber-600 md:col-span-4">
                                  Note: The days value above is not used. Annual Leave is auto-calculated per staff member: Senior &amp; Manager = 36 days flat; Junior tiered by years of service (1–3y = 24, 4–5y = 28, 6–10y = 32, 11y+ = 36), plus 2 travel days.
                                </p>
                              )}
                            </div>
                          )
                        })}
                      </div>

                      <div className="rounded-xl border border-dashed border-emerald-300 bg-emerald-50/40 p-4 space-y-3">
                        <p className="text-xs font-semibold text-emerald-900 uppercase tracking-wide">Add New Leave Type</p>
                        <div className="grid gap-2 md:grid-cols-[1fr_1fr_140px_auto]">
                          <Input
                            value={newLeaveTypeKey}
                            onChange={(e) => setNewLeaveTypeKey(e.target.value)}
                            placeholder="Key (e.g. exam_leave)"
                          />
                          <Input
                            value={newLeaveTypeLabel}
                            onChange={(e) => setNewLeaveTypeLabel(e.target.value)}
                            placeholder="Label (e.g. Exam Leave)"
                          />
                          <Input
                            type="number"
                            min="0"
                            value={newLeaveTypeDays}
                            onChange={(e) => setNewLeaveTypeDays(e.target.value)}
                            placeholder="Days"
                          />
                          <Button
                            size="sm"
                            className="bg-emerald-700 hover:bg-emerald-800"
                            disabled={Boolean(leaveTypeSavingKey)}
                            onClick={() => void addNewLeaveType()}
                          >
                            Add Type
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </TabsContent>
              )}

              {canManageLeaveTypePolicy && (
              <TabsContent value="holidays" className="space-y-6">
                <Card className="border border-blue-200 bg-white shadow-sm">
                  <CardHeader className="bg-gradient-to-r from-blue-50 to-white border-b border-blue-200">
                    <div className="flex items-start gap-3">
                      <div className="rounded-lg bg-blue-100 p-2 text-blue-700">
                        <CalendarDays className="w-5 h-5" />
                      </div>
                      <div>
                        <CardTitle>Public Holidays Management</CardTitle>
                        <p className="text-sm text-slate-500 mt-1">Add official holiday dates; annual leave adds holidays in the selected period to the entitled and granted totals.</p>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="p-6 space-y-4">
                    {holidayError && <Alert variant="destructive"><AlertDescription>{holidayError}</AlertDescription></Alert>}
                    {holidaySuccess && <Alert><AlertDescription className="text-green-700">{holidaySuccess}</AlertDescription></Alert>}

                    <div className="rounded-xl border border-dashed border-blue-300 bg-blue-50/40 p-4 space-y-3">
                      <p className="text-xs font-semibold text-blue-900 uppercase tracking-wide">Add New Holiday</p>
                      <div className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
                        <Input type="date" value={newHolidayDate} onChange={(e) => setNewHolidayDate(e.target.value)} placeholder="Holiday date" />
                        <Input value={newHolidayName} onChange={(e) => setNewHolidayName(e.target.value)} placeholder="Holiday name (e.g. Christmas)" />
                        <Button size="sm" className="bg-blue-700 hover:bg-blue-800" disabled={Boolean(holidaySavingId)} onClick={() => void saveHoliday(null, newHolidayDate, newHolidayName)}>
                          {holidaySavingId === newHolidayDate ? "Adding..." : "Add"}
                        </Button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <p className="text-sm font-semibold text-slate-700">Current Holidays ({holidays.length})</p>
                      {holidays.length === 0 ? (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-center text-sm text-slate-500">No holidays configured yet</div>
                      ) : (
                        <div className="grid gap-2 max-h-96 overflow-y-auto">
                          {holidays.map((holiday) => {
                            const draft = holidayDrafts[holiday.holiday_date]
                            const isEditing = !!draft
                            return (
                              <div key={holiday.holiday_date} className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 md:grid-cols-[1fr_1fr_80px_auto_auto]">
                                {isEditing ? (
                                  <>
                                    <Input type="date" value={draft.date} onChange={(e) => setHolidayDrafts((prev) => ({ ...prev, [holiday.holiday_date]: { ...draft, date: e.target.value } }))} />
                                    <Input value={draft.name} onChange={(e) => setHolidayDrafts((prev) => ({ ...prev, [holiday.holiday_date]: { ...draft, name: e.target.value } }))} />
                                    <Button size="sm" className="bg-green-600 hover:bg-green-700" disabled={Boolean(holidaySavingId)} onClick={() => void saveHoliday(holiday.holiday_date, draft.date, draft.name)}>
                                      Save
                                    </Button>
                                    <Button size="sm" variant="outline" onClick={() => setHolidayDrafts((prev) => { const updated = { ...prev }; delete updated[holiday.holiday_date]; return updated })}>
                                      Cancel
                                    </Button>
                                  </>
                                ) : (
                                  <>
                                    <div className="text-sm font-medium text-slate-900">{holiday.holiday_name}</div>
                                    <div className="text-xs text-slate-500">{holiday.holiday_date}</div>
                                    <Button size="sm" variant="outline" disabled={Boolean(holidaySavingId)} onClick={() => setHolidayDrafts((prev) => ({ ...prev, [holiday.holiday_date]: { date: holiday.holiday_date, name: holiday.holiday_name } }))}>
                                      Edit
                                    </Button>
                                    <Button size="sm" variant="destructive" disabled={Boolean(holidaySavingId)} onClick={() => void deleteHoliday(holiday.holiday_date)}>
                                      {holidaySavingId === holiday.holiday_date ? "..." : "Delete"}
                                    </Button>
                                  </>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>
              )}

              <TabsContent value={hrOfficeTab === "returned" ? "returned" : "operations"}>
                {hrOfficeFilteredQueue.length === 0 ? (
                  <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                    <ClipboardList className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                    <p className="font-medium">{hrOfficeTab === "returned" ? "No memos returned by HR Executive need correction." : "No requests match your current HR Office filters"}</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {hrOfficeVisibleRows.map((req: any) => {
                  const isExpanded = officeExpanded === req.id
                  const isAnnualRow = ["annual", "annual_leave"].includes(String(req.leave_type_key || "").toLowerCase())
                  const adjStart = officeAdjStart[req.id] || req.adjusted_start_date || req.preferred_start_date || ""
  const holidayD = Number(officeHolidayDays[req.id] || 0)
  const travelD = Number(officeTravelDays[req.id] || 0)
  const priorD = Number(officePriorDays[req.id] || 0)
  const outstandingD = Number(officeOutstandingDays[req.id] || 0)
                                  // Annual leave defaults to the shared entitlement formula; a manual
                                  // HR date exception is retained and sent to the final memo preview.
                                  const annualEntitlementDays = Number(resolveEntitlementFromProfile(req.user || {}).annualLeaveDays || req.entitlement_days || req.annual_leave_days || req.requested_days || 0)
                                  const holidayDatesForRender = holidays.map((holiday) => holiday.holiday_date)
                                  const annualCalc = isAnnualRow
                                    ? computeAnnualAdjustedEndDate(adjStart, annualEntitlementDays, priorD, outstandingD, travelD, holidayDatesForRender)
                                    : null
                                  // HR Leave Office and Regional HR Office can type an end date directly to
                                  // override the auto-calculated one below — e.g. an approved exception that
                                  // legitimately exceeds entitlement. The auto-calculated value is only the
                                  // default; it must never freeze out a manual adjustment.
                                  const annualEndOverride = officeAdjEnd[req.id] || ""
                                  const adjEnd = isAnnualRow
                                    ? (annualEndOverride || annualCalc?.endDateIso || "")
                                    : (officeAdjEnd[req.id] || req.preferred_end_date || "")
                                  const holidayDaysAdded = isAnnualRow && adjStart && adjEnd
                                    ? countPublicHolidayDaysInRange(adjStart, adjEnd, holidayDatesForRender)
                                    : 0
                                  // Only the dedicated Day Adjustment Breakdown fields affect totals.
                                  // “Reason for Adjustment” is confirmation text, never numeric input.
                                  // Base days = working days (excl. weekends & holidays) from from-date to to-date
                                  const baseDays = isAnnualRow
                                    ? annualEntitlementDays
                                    : (adjStart && adjEnd
? calculateWorkingDays(adjStart, adjEnd, []).workingDays
                                        : Number(req.requested_days || 0))
  // Annual public holidays are added to both entitlement and grant; prior leave is deducted.
  const calculatedFinalDays = isAnnualRow
  ? (annualEndOverride && adjStart && adjEnd
  ? calculateWorkingDays(adjStart, adjEnd, []).workingDays
  : (annualCalc?.grantedDays ?? 0))
  : Math.max(0, baseDays - holidayD - priorD + travelD)
  const savedOfficeMemoTable = officeMemoTableDrafts[req.id] || req.adjustment_breakdown?.office_memo_table
  const savedOfficeMemoTableIsCurrent = isAnnualRow && isOfficeMemoTableCurrent(req, savedOfficeMemoTable, adjStart, adjEnd, {
    holiday: 0,
    prior: priorD,
    outstanding: outstandingD,
    travel: travelD,
    calculatedGrantedDays: calculatedFinalDays,
  })
  const finalDays = savedOfficeMemoTableIsCurrent ? Number(savedOfficeMemoTable.granted_days) : calculatedFinalDays
  const generatedReason = [
  outstandingD > 0 ? `${outstandingD} outstanding leave day(s) added` : "",
  isAnnualRow && holidayDaysAdded > 0 ? `${holidayDaysAdded} public holiday day(s) added to the granted total` : "",
  !isAnnualRow && holidayD > 0 ? `${holidayD} public holiday day(s) deducted` : "",
  priorD > 0 ? `${priorD} day(s) given/already enjoyed deducted` : "",
  travelD > 0 ? `${travelD} travelling day(s) added` : "",
  ].filter(Boolean).join("; ")
  const mainHodName = fmtName(req.primary_hod) !== "—" ? fmtName(req.primary_hod) : String(req.hod_reviewer_name || "").trim()
  const mainHodPosition = String(req.primary_hod?.position || "").trim()
  const mainHodOffice = String(req.primary_hod?.geofence_locations?.name || req.primary_hod?.departments?.name || "").trim()
  const mainHodThrough = getMainHodMemoThrough(req)
                      const previewMemoThrough = resolveOfficeMemoThrough(req, officeMemoThrough[req.id] || req.adjustment_breakdown?.memo_through)
                      const previewMemoRequest = {
                        ...req,
                        adjusted_start_date: adjStart,
                        adjusted_end_date: adjEnd,
                        adjusted_days: finalDays,
                        requested_days: finalDays,
                        adjustment_reason: officeReason[req.id] || req.adjustment_reason || generatedReason,
                        outstanding_leave_days_added: outstandingD,
                        holiday_days_deducted: isAnnualRow ? 0 : holidayD,
                        travelling_days_added: travelD,
                        prior_leave_days_deducted: priorD,
                        adjustment_breakdown: {
    ...(req.adjustment_breakdown || {}),
    public_holiday_days: isAnnualRow ? 0 : holidayD,
    public_holiday_days_added: holidayDaysAdded,
    ...(savedOfficeMemoTableIsCurrent ? { office_memo_table: savedOfficeMemoTable } : {}),
    memo_through: previewMemoThrough,
  },
                      }
                      const previewDefaultMemo = buildMemoTemplate(previewMemoRequest)
                      const previewMemoSubject = officeMemoSubject[req.id] || previewDefaultMemo.subject
                      const previewMemoBody = officeMemoBody[req.id] || previewDefaultMemo.body
                      return (
                    <Card key={req.id} className="group border border-slate-200 bg-gradient-to-br from-white via-white to-emerald-50/30 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg">
                      <CardContent className="p-5">
                        <div className="flex items-start justify-between mb-3">
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-slate-800">{fmtName(req.user)}</p>
                            {/* Staff position */}
                            {req.user?.position && (
                              <p className="text-xs font-medium text-slate-600">{String(req.user.position).toUpperCase()}</p>
                            )}
                            <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap gap-x-2">
                              <span>{String(req.user?.departments?.name || "—")}</span>
                              {/* Station / Location */}
                              {(req.user?.geofence_locations?.name || req.location_name) && (
                                <span className="text-slate-400">·</span>
                              )}
                              {(req.user?.geofence_locations?.name || req.location_name) && (
                                <span>{req.user?.geofence_locations?.name || req.location_name}</span>
                              )}
                              <span className="text-slate-400">·</span>
                              <span>{leaveTypeLabelShort(req.leave_type_key)}</span>
                              <span className="text-slate-400">·</span>
                              <span>{isRegionalHr ? "Staff submitted" : "HOD approved"} {fmtDate(isRegionalHr ? req.created_at : req.hod_reviewed_at)}</span>
                            </p>
                          </div>
                          <Badge className={`text-xs border ml-2 flex-shrink-0 ${getStatusColor(req.status)}`}>
                            {isHrExecutiveCorrectionReturn(req) ? "Returned by HR Executive" : getStatusLabel(req.status)}
                          </Badge>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
                          <InfoPill label="Original Start" value={fmtDate(req.preferred_start_date)} />
                          <InfoPill label="Original End" value={fmtDate(req.preferred_end_date)} />
                          <InfoPill label="Requested Days" value={String(req.requested_days)} highlight />
                          <InfoPill label="Entitlement" value={req.entitlement_days ? `${req.entitlement_days}d` : "—"} />
                        </div>

                        {/* Staff leave history — guides the HR office on prior leave taken */}
                        <StaffHistoryPanel
                          history={staffHistoryByUser[String(req.user?.id || "")] || []}
                          currentRequestId={req.id}
                        />

                        {/* Annual Leave Entitlement Summary — shown only for annual leave requests */}
                        {isAnnualRow && (annualEntitlementDays > 0 || req.user?.staff_category || req.staff_category) && (
                          <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden">
                            <div className="flex items-center justify-between px-3 py-2 bg-slate-100 border-b border-slate-200">
                              <span className="text-xs font-semibold text-slate-700 tracking-wide uppercase">Annual Leave Entitlement</span>
                              {req.entitlement_validation_status && (
                                <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                                  req.entitlement_validation_status === "Approved Entitlement"
                                    ? "bg-green-100 text-green-700"
                                    : "bg-red-100 text-red-700"
                                }`}>
                                  {req.entitlement_validation_status}
                                </span>
                              )}
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-0 divide-x divide-y divide-slate-200">
                              {[
                                { label: "Staff Category", value: req.user?.staff_category || req.staff_category
                                    ? String(req.user?.staff_category || req.staff_category).charAt(0).toUpperCase() + String(req.user?.staff_category || req.staff_category).slice(1)
                                    : "—" },
                                { label: "Years of Service", value: (req.user?.years_of_service ?? req.years_of_service_at_submission) != null
                                    ? `${Number(req.user?.years_of_service ?? req.years_of_service_at_submission)} yr${Number(req.user?.years_of_service ?? req.years_of_service_at_submission) !== 1 ? "s" : ""}`
                                    : "—" },
                                { label: "Leave Days", value: `${annualEntitlementDays} days` },
                                { label: "Travel Days", value: `${travelD} days` },
                              ].map(({ label, value }) => (
                                <div key={label} className="px-3 py-2">
                                  <p className="text-[10px] text-slate-500 uppercase tracking-wide mb-0.5">{label}</p>
                                  <p className="text-xs font-semibold text-slate-800">{value}</p>
                                </div>
                              ))}
                            </div>
                            <div className="px-3 py-2 border-t border-slate-200 bg-white flex items-center justify-between">
                              <span className="text-xs text-slate-500">Total entitlement (leave + travel + holiday)</span>
                              <span className="text-sm font-bold text-slate-800">
                                {annualEntitlementDays + outstandingD + travelD + holidayDaysAdded} days
                              </span>
                            </div>
                          </div>
                        )}

                        {/* Entitlement Exceeded Warning */}
                        {req.adjustment_reason?.includes("ENTITLEMENT EXCEEDED") && (
                          <div className="flex items-start gap-2 text-xs text-orange-700 bg-orange-50 p-2 rounded border border-orange-300 mb-3">
                            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                            <span>
                              <strong>Action Required:</strong> {req.adjustment_reason?.replace("ENTITLEMENT EXCEEDED: ", "")}
                            </span>
                          </div>
                        )}
                        {req.manager_recommendation && (
                          <p className="text-xs text-slate-600 bg-amber-50 p-2 rounded border border-amber-200 mb-3">
                            <strong>HOD Recommendation:</strong> {req.manager_recommendation}
                          </p>
                        )}
                        <div className="mb-3 flex flex-wrap gap-2">
                          <Badge className="border border-slate-200 bg-white text-slate-700">Requested: {req.requested_days} day(s)</Badge>
                          <Badge className="border border-slate-200 bg-white text-slate-700">Entitlement: {req.entitlement_days || "—"} day(s)</Badge>
                          {/* Show outstanding/carryover leave for annual leave type */}
                          {isAnnualRow && (
                            (() => {
                              const outstandingFromState = Number(officeOutstandingDays[req.id] || 0)
                              const outstandingFromReq = req.outstanding_leave_days ? Number(req.outstanding_leave_days) : 0
                              const outstanding = outstandingFromState > 0 ? outstandingFromState : outstandingFromReq
                              return outstanding > 0 ? (
                                <Badge className="border border-green-300 bg-green-50 text-green-700">
                                  Available Carryover: {outstanding} day(s)
                                </Badge>
                              ) : null
                            })()
                          )}
                        </div>
                        <Button size="sm" variant="outline"
                          disabled={!(isRegionalHr ? REGIONAL_DATE_EDIT_STATUSES : HR_OFFICE_DATE_EDIT_STATUSES).includes(String(req.status || ""))}
                          onClick={async () => {
                            setOfficeExpanded(isExpanded ? null : req.id)
                            if (!isExpanded) {
                              const matchingTemplate = templateOptions.find((template) => template.template_key === getDefaultMemoTemplateKey(String(req.leave_type_key || "annual"))) || templateOptions.find((template) => {
                                const key = String(template.template_key || "")
                                const leaveType = String(req.leave_type_key || "")
                                return key.includes(leaveType) || key.includes("approval")
                              }) || templateOptions[0]
                              setOfficeAdjStart((p) => ({ ...p, [req.id]: req.adjusted_start_date || req.preferred_start_date || "" }))
                              // Annual leave defaults to the auto-calculated end date (derived from the
                              // breakdown fields below), so it's left unset here �� only a manual edit to
                              // the field should populate an override. Non-annual leave types have no
                              // auto-calculation, so they start from the request's own end date.
                              if (!isAnnualRow) {
                                setOfficeAdjEnd((p) => ({ ...p, [req.id]: req.adjusted_end_date || req.preferred_end_date || "" }))
                              } else {
                                setOfficeAdjEnd((p) => ({ ...p, [req.id]: req.adjusted_end_date || "" }))
                              }
                              setOfficeTemplateKey((p) => ({ ...p, [req.id]: matchingTemplate?.template_key || getDefaultMemoTemplateKey(String(req.leave_type_key || "annual")) }))
                              const memoRequest = {
                                ...req,
                                adjusted_start_date: adjStart,
                                adjusted_end_date: adjEnd,
                                adjusted_days: finalDays,
                                requested_days: finalDays,
                              }
                              const memoTpl = buildMemoTemplate(memoRequest)
                              const renderedTemplate = matchingTemplate ? renderTemplateForRequest(matchingTemplate, memoRequest) : memoTpl
                              const fallbackSubject = renderedTemplate.subject || memoTpl.subject
                              const fallbackBody = renderedTemplate.body || memoTpl.body
                              const isAnnualMemoDraft = ["annual", "annual_leave"].includes(String(req.leave_type_key || "").toLowerCase())
                              const annualMemoYear = isAnnualMemoDraft
                                ? resolveAnnualLeaveAdviceYear(memoRequest.adjusted_start_date, req.leave_year_period)
                                : ""
                              const normalizedAnnualDraft = isAnnualMemoDraft
                                ? normalizeAnnualLeaveMemoContent(
                                    annualMemoYear,
                                    req.memo_draft_subject || req.memo_subject || fallbackSubject,
                                    req.memo_draft_body || req.memo_body || fallbackBody,
                                  )
                                : null
                              const initialSubject = normalizedAnnualDraft?.subject
                                || pickFinalMemoField(req.memo_draft_subject || req.memo_subject, fallbackSubject, req.memo_draft_subject || req.memo_subject, req.memo_draft_body || req.memo_body)
                              const initialBody = normalizedAnnualDraft?.body
                                || pickFinalMemoField(req.memo_draft_body || req.memo_body, fallbackBody, req.memo_draft_subject || req.memo_subject, req.memo_draft_body || req.memo_body)
                              const previousMemoDates = {
                                start: String(req.adjusted_start_date || req.preferred_start_date || ""),
                                end: String(req.adjusted_end_date || req.preferred_end_date || ""),
                                days: Number(req.adjusted_days || req.requested_days || 0),
                              }
                              const currentMemoDates = { start: adjStart, end: adjEnd, days: Number(finalDays || 0) }
                              const synchronizedBody = syncMemoLeaveDates(initialBody, previousMemoDates, currentMemoDates)
                              const completeMemoBody = isAnnualMemoDraft ? stripAnnualLeavePeriodSentence(synchronizedBody) : synchronizedBody
                              setOfficeMemoSubject((p) => ({ ...p, [req.id]: initialSubject }))
                              setOfficeMemoBody((p) => ({ ...p, [req.id]: completeMemoBody }))
                              officeMemoDateSnapshots.current[String(req.id)] = currentMemoDates
                              setOfficeMemoCc((p) => ({ ...p, [req.id]: getAdditionalLeaveMemoCc(req.memo_draft_cc || renderedTemplate.cc || memoTpl.cc, permanentCcRecipients) }))
                              setOfficeMemoThrough((p) => ({ ...p, [req.id]: resolveOfficeMemoThrough(req, req.adjustment_breakdown?.memo_through) }))
                              
                              // Auto-populate travel days and fetch outstanding leave for annual leave
                              if (isAnnualRow) {
                                // Auto-populate travel days from entitlement snapshot (always 2 per QCC policy)
                                // Only set if not already set by the user
                                const existingTravel = Number(officeTravelDays[req.id] || 0)
                                if (existingTravel === 0) {
                                  const travelFromSnapshot = req.travel_days != null ? String(req.travel_days) : "2"
                                  setOfficeTravelDays((p) => ({ ...p, [req.id]: travelFromSnapshot }))
                                }

                                const outstanding = await fetchOutstandingLeaveForStaff(
                                  String(req.user_id || req.user?.id || ""),
                                  String(req.leave_type_key || ""),
                                  req.leave_year_period || activeLeaveYearPeriod
                                )
                                if (outstanding) {
                                  setOfficeOutstandingDays((p) => ({ ...p, [req.id]: outstanding }))
                                }
                              }
                            }
                          }}
                          className="text-xs h-8 border-blue-300 text-blue-700 hover:bg-blue-50 disabled:opacity-50 disabled:cursor-not-allowed">
                          {isExpanded ? "▲ Collapse" : isHrExecutiveCorrectionReturn(req) ? "▼ Correct & Resubmit" : req.status === "pending_regional_manager_approval" || req.status === "hr_office_forwarded" ? "▼ Edit Dates" : isRegionalHr ? "▼ Adjust Dates & Forward to Regional Manager" : "▼ Adjust & Forward"}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!((hrOfficeShowArchived ? ["archived"] : ["approved", "hr_approved", "regional_manager_approved", "regional_hr_approved"]).includes(String(req.status || "")))}
                          className="ml-2 h-8 text-xs border-slate-300 disabled:opacity-50 disabled:cursor-not-allowed"
                          onClick={() => handleArchiveRequest(req.id, !hrOfficeShowArchived)}
                        >
                          {hrOfficeShowArchived ? "Restore to Active" : "Archive Request"}
                        </Button>

                        {isExpanded && (
                          <div className="mt-4 space-y-4 border-t pt-4">
                            {(req.workflow_stage === "hr_leave_office_correction" || String(req.status || "") === "hr_rejected") && req.hr_approval_note && (
                              <Alert className="border-amber-300 bg-amber-50 text-amber-900">
                                <AlertCircle className="size-4" />
                                <AlertDescription>
                                  <strong className="block text-xs">Returned by HR Executive for correction</strong>
                                  <span className="mt-1 block">{req.hr_approval_note}</span>
                                </AlertDescription>
                              </Alert>
                            )}
                            {isAnnualRow && isHrOffice && (isRegionalHr ? REGIONAL_DATE_EDIT_STATUSES : HR_OFFICE_DATE_EDIT_STATUSES).includes(String(req.status || "")) && (
                              <OriginalDatesEditor
                                key={`${req.id}:${req.preferred_start_date || ""}:${req.preferred_end_date || ""}`}
                                requestId={req.id}
                                initialStart={String(req.preferred_start_date || "")}
                                initialEnd={String(req.preferred_end_date || "")}
                                saving={officeSubmitting === req.id}
                                onSave={(start, end) => saveOriginalLeaveDates(req.id, start, end)}
                              />
                            )}
                            {/* Leave history for this staff member — supports informed HR decisions */}
                            <StaffLeaveHistory
                              userId={String(req.user_id || req.user?.id || "")}
                              staffName={fmtName(req.user)}
                            />
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <Label className="text-xs font-semibold">Adjusted Start Date</Label>
                                <Input type="date" value={adjStart}
                                  onChange={(e) => setOfficeAdjStart((p) => ({ ...p, [req.id]: e.target.value }))} className="h-9" />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs font-semibold">
                                  Adjusted End Date
                                  {isAnnualRow && <span className="text-slate-400 font-normal ml-1">(auto-calculated, editable)</span>}
                                </Label>
                                <Input type="date" value={adjEnd}
                                  onChange={(e) => setOfficeAdjEnd((p) => ({ ...p, [req.id]: e.target.value }))} className="h-9" />
                              </div>
                            </div>
                            {isAnnualRow && (
                              <p className="text-xs text-slate-500 -mt-2">
                                Grant = Entitlement ({annualEntitlementDays}d) − Prior Leave ({priorD}d) + Outstanding ({outstandingD}d) + Travel ({travelD}d) + Public Holidays ({holidayDaysAdded}d) = {annualCalc?.grantedDays ?? 0} days. Public holidays in the selected period are added to both entitled and granted totals. The end date follows the total grant; you can type an end date directly to override.
                              </p>
                            )}

                            {/* Instant Weekend and Holiday Detection */}
                            {adjStart && adjEnd && (() => {
                              const holidayDates = holidays.map((h) => h.holiday_date)
                              const holidayMap = holidays.reduce(
                                (acc, h) => {
                                  acc[h.holiday_date] = h.holiday_name
                                  return acc
                                },
                                {} as Record<string, string>
                              )
                              const workingDaysData = calculateWorkingDays(adjStart, adjEnd, holidayDates)
                              const weekendHolidayList = getWeekendsAndHolidaysInRange(adjStart, adjEnd, holidayDates, holidayMap)

                              return (
                                <div className="border border-slate-200 rounded-lg bg-slate-50 p-3 space-y-2">
                                  <p className="text-xs font-semibold text-slate-700">Adjusted Period Breakdown</p>
                                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
                                    <div className="bg-white rounded px-2 py-1.5 border border-slate-200">
                                      <p className="text-slate-600 font-medium">Total</p>
                                      <p className="text-base font-bold text-slate-800">{workingDaysData.totalDays}</p>
                                    </div>
                                    <div className="bg-blue-50 rounded px-2 py-1.5 border border-blue-200">
                                      <p className="text-blue-600 font-medium">Weekends</p>
                                      <p className="text-base font-bold text-blue-800">{workingDaysData.weekendDays}</p>
                                    </div>
                                    <div className="bg-red-50 rounded px-2 py-1.5 border border-red-200">
                                      <p className="text-red-600 font-medium">Holidays</p>
                                      <p className="text-base font-bold text-red-800">{workingDaysData.holidayDays}</p>
                                    </div>
                                    <div className="bg-green-50 rounded px-2 py-1.5 border border-green-200">
                                      <p className="text-green-600 font-medium">Working Days</p>
                                      <p className="text-base font-bold text-green-800">{workingDaysData.workingDays}</p>
                                    </div>
                                  </div>
                                  {weekendHolidayList.length > 0 && (
                                    <div className="text-xs space-y-1 pt-2 border-t border-slate-200">
                                      <p className="font-medium text-slate-700">Non-working days:</p>
                                      <div className="flex flex-wrap gap-1">
                                        {weekendHolidayList.slice(0, 8).map((item, idx) => {
                                          const dateStr = item.date.toLocaleDateString("en-US", { 
                                            month: "short", 
                                            day: "numeric"
                                          })
                                          const label = item.type === "holiday" ? `${item.name} (${dateStr})` : dateStr
                                          return (
                                            <span
                                              key={idx}
                                              className={`inline-block px-1.5 py-0.5 rounded text-xs whitespace-nowrap ${
                                                item.type === "holiday"
                                                  ? "bg-red-100 text-red-700"
                                                  : "bg-blue-100 text-blue-700"
                                              }`}
                                            >
                                              {label}
                                            </span>
                                          )
                                        })}
                                        {weekendHolidayList.length > 8 && (
                                          <span className="inline-block px-1.5 py-0.5 text-xs text-slate-600">
                                            +{weekendHolidayList.length - 8} more
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )
                            })()}

                            {/* Day adjustment breakdown */}
                            <div className="bg-slate-50 rounded-xl p-4 space-y-3 border border-slate-200">
                              <p className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Day Adjustment Breakdown</p>
                              <div className={`grid ${isAnnualRow ? "grid-cols-1 sm:grid-cols-4" : "grid-cols-1 sm:grid-cols-3"} gap-3`}>
                                {/* Outstanding Leave — only for Annual Leave */}
                                {isAnnualRow && (
                                  <div className="space-y-1">
                                    <Label className="text-xs flex items-center gap-1 text-green-700">
                                      <Plus className="w-3 h-3" /> Add — Outstanding Days
                                    </Label>
                                    <Input type="number" min="0"
                                      value={officeOutstandingDays[req.id] || "0"}
                                      onChange={(e) => setOfficeOutstandingDays((p) => ({ ...p, [req.id]: e.target.value }))}
                                      className="h-9 text-green-700 font-semibold" />
                                  </div>
                                )}
                                {isAnnualRow ? (
                                  <div className="space-y-1">
                                    <Label className="text-xs flex items-center gap-1 text-emerald-700">
                                      <Plus className="w-3 h-3" /> Public holidays added to grant
                                    </Label>
                                    <Input type="number" value={holidayDaysAdded} readOnly className="h-9 text-emerald-700 font-semibold" />
                                  </div>
                                ) : (
                                  <div className="space-y-1">
                                    <Label className="text-xs flex items-center gap-1 text-red-700">
                                      <Minus className="w-3 h-3" /> Deduct — Public Holidays
                                    </Label>
                                    <Input type="number" min="0" value={officeHolidayDays[req.id] || "0"}
                                      onChange={(e) => setOfficeHolidayDays((p) => ({ ...p, [req.id]: e.target.value }))}
                                      className="h-9 text-red-700 font-semibold" />
                                  </div>
                                )}
                                <div className="space-y-1">
                                  <Label className="text-xs flex items-center gap-1 text-red-700">
                                    <Minus className="w-3 h-3" /> Deduct — Prior Leave Enjoyed
                                  </Label>
                                  <Input type="number" min="0"
                                    value={officePriorDays[req.id] || "0"}
                                    onChange={(e) => setOfficePriorDays((p) => ({ ...p, [req.id]: e.target.value }))}
                                    className="h-9 text-red-700 font-semibold" />
                                </div>
                                <div className="space-y-1">
                                  <Label className="text-xs flex items-center gap-1 text-emerald-700">
                                    <Plus className="w-3 h-3" /> Add — Travelling Days
                                  </Label>
                                  <Input type="number" min="0"
                                    value={officeTravelDays[req.id] || "0"}
                                    onChange={(e) => setOfficeTravelDays((p) => ({ ...p, [req.id]: e.target.value }))}
                                    className="h-9 text-emerald-700 font-semibold" />
                                </div>
                              </div>
                              <div className="flex items-center justify-between bg-white rounded-lg p-3 border border-slate-200 mt-2">
                                <span className="text-sm text-slate-600">
                                  Base: {baseDays}d
                                  {!isAnnualRow && holidayD > 0 && <span className="text-red-600"> − {holidayD} holidays</span>}
                                  {isAnnualRow && holidayDaysAdded > 0 && <span className="text-emerald-700"> + {holidayDaysAdded} public holiday day(s)</span>}
                                  {priorD > 0 && <span className="text-red-600"> − {priorD} prior days</span>}
                                  {travelD > 0 && <span className="text-emerald-600"> + {travelD} travel</span>}
                                </span>
                                <span className="text-lg font-bold text-green-800">= {finalDays} day(s)</span>
                              </div>
                            </div>

                            {/* Annual Leave Entitlement Quick Reference — for annual leave only */}
                            {isAnnualRow && (
                              <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2">
                                <p className="text-[10px] font-semibold text-amber-900 uppercase tracking-wide mb-1">Entitlement Reference <span className="font-normal normal-case text-amber-700">(for guidance only — use HR-saved values below)</span></p>
                                <p className="text-xs text-amber-900">
                                  <span className="font-medium">Senior:</span> 36 + 2 travel = 38 &nbsp;|&nbsp;
                                  <span className="font-medium">Junior:</span> 1–3 yr: 26 · 4��5 yr: 30 · 6–10 yr: 34 · 11+ yr: 38
                                </p>
                              </div>
                            )}

                            <div className="space-y-1">
                              <Label className="text-xs font-semibold text-slate-700">
                                Reason for Adjustment{isAnnualRow && <span className="text-red-500">*</span>}
                                <span className="text-slate-400 font-normal ml-1">
                                  {isAnnualRow
                                    ? "(required — will appear in leave memo)" 
                                    : "(optional — will appear in leave memo)"}
                                </span>
                              </Label>
                              {generatedReason && (
                                <div className="flex justify-end">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-7 text-[11px]"
                                    onClick={() => setOfficeReason((p) => ({ ...p, [req.id]: generatedReason }))}
                                  >
                                    Auto-fill from breakdown
                                  </Button>
                                </div>
                              )}
                              <Textarea
                                placeholder="e.g. Leave days reduced by 2 to account for 2 public holidays falling within leave period. 1 travelling day added."
                                value={officeReason[req.id] || ""}
                                onChange={(e) => setOfficeReason((p) => ({ ...p, [req.id]: e.target.value }))}
                                rows={3} className="resize-none text-sm"
                              />
                            </div>

                            <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-4 space-y-3">
                              <p className="text-xs font-semibold text-blue-900 uppercase tracking-wide">Memo Details</p>
                              {!isRegionalHr && <p className="text-xs text-blue-800">Use Preview Final Memo → Edit memo to revise the document and save your changes as a draft.</p>}

                              {isRegionalHr && String(req.workflow_route || "").toLowerCase() === "regional" ? (
                                <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                                  <Label className="text-xs font-semibold text-amber-900">Official Regional HR reference <span className="text-red-600">(required before forwarding)</span></Label>
                                  <Input
                                    value={officeRefNumber[req.id] || req.memo_reference || req.reference_number || ""}
                                    onChange={(e) => setOfficeRefNumber((p) => ({ ...p, [req.id]: e.target.value }))}
                                    placeholder="Enter the official leave memo number"
                                    className="h-9 bg-white font-mono text-sm"
                                  />
                                  <p className="text-[10px] text-amber-800">Regional HR must save this reference before forwarding. The Regional Manager cannot approve the annual request until the saved reference is present.</p>
                                </div>
                              ) : (
                                <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                                  <Label className="text-xs font-semibold text-emerald-900">Official memo reference</Label>
                                  <Input
                                    value={req.memo_reference || ""}
                                    readOnly
                                    disabled
                                    placeholder="Awaiting HR Records reference"
                                    className="h-9 bg-white font-mono text-sm"
                                  />
                                  <p className="text-[10px] text-emerald-800">Automatically assigned by HR Records after final approval.</p>
                                </div>
                              )}

                              <section aria-labelledby={`office-memo-through-title-${req.id}`} className="space-y-3 rounded-lg border border-border bg-background p-3">
                                <div>
                                  <h4 id={`office-memo-through-title-${req.id}`} className="text-xs font-semibold text-slate-800">THRO / Through routing</h4>
                                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">Routing is prefilled from the staff member&apos;s main HOD and saved with the memo draft.</p>
                                  <p className="mt-1 text-[11px] text-slate-600">Main HOD: {mainHodName || "Not assigned"}{mainHodPosition ? ` · ${mainHodPosition}` : ""}{mainHodOffice ? ` · ${mainHodOffice}` : ""}</p>
                                </div>
                                <div className="grid gap-3 sm:grid-cols-2">
                                  <div className="space-y-1">
                                    <Label htmlFor={`office-memo-through-title-${req.id}`} className="text-xs">Through title</Label>
                                    <Input id={`office-memo-through-title-${req.id}`} maxLength={120} value={officeMemoThrough[req.id]?.title ?? mainHodThrough.title} onChange={(event) => setOfficeMemoThrough((current) => ({ ...current, [req.id]: { ...(current[req.id] || DEFAULT_MEMO_THROUGH), title: event.target.value } }))} />
                                  </div>
                                  <div className="space-y-1">
                                    <Label htmlFor={`office-memo-through-office-${req.id}`} className="text-xs">Office / region</Label>
                                    <Input id={`office-memo-through-office-${req.id}`} maxLength={120} value={officeMemoThrough[req.id]?.office ?? mainHodThrough.office} onChange={(event) => setOfficeMemoThrough((current) => ({ ...current, [req.id]: { ...(current[req.id] || DEFAULT_MEMO_THROUGH), office: event.target.value } }))} />
                                  </div>
                                  <div className="space-y-1 sm:col-span-2">
                                    <Label htmlFor={`office-memo-through-organization-${req.id}`} className="text-xs">Organization</Label>
                                    <Input id={`office-memo-through-organization-${req.id}`} maxLength={160} value={officeMemoThrough[req.id]?.organization ?? mainHodThrough.organization} onChange={(event) => setOfficeMemoThrough((current) => ({ ...current, [req.id]: { ...(current[req.id] || DEFAULT_MEMO_THROUGH), organization: event.target.value } }))} />
                                  </div>
                                </div>
                              </section>

                              {/* CC List */}
                              <div className="space-y-2">
                                <PermanentMemoCcEditor
                                  recipients={permanentCcRecipients}
                                  canEdit={canEditPermanentCc}
                                  updatedAt={permanentCcSettings?.updatedAt}
                                  updatedByName={permanentCcSettings?.updatedByName}
                                  onSave={savePermanentCcRecipients}
                                />
                                {permanentCcSettingsError && <p className="text-xs text-destructive">Current permanent CC settings could not be loaded. Refresh before editing the list.</p>}
                                <Label className="text-xs font-semibold text-slate-700">Additional CC <span className="font-normal text-slate-400">(optional, one per line)</span></Label>
                                <Textarea
                                  value={officeMemoCc[req.id] || ""}
                                  onChange={(e) => setOfficeMemoCc((p) => ({ ...p, [req.id]: e.target.value }))}
                                  placeholder="Add any other people to copy"
                                  rows={4}
                                  className="resize-none text-sm bg-white"
                                />
                              </div>

                              {!isRegionalHr && <div className="space-y-1">
                                <Label className="text-xs font-semibold text-blue-700">Forward To (HR Executive) <span className="text-red-500">*</span></Label>
                                <Select
                                  value={selectedHrExecutive[req.id] || ""}
                                  onValueChange={(val) => setSelectedHrExecutive((p) => ({ ...p, [req.id]: val }))}
                                >
                                  <SelectTrigger className="h-9 bg-white border-blue-200">
                                    <SelectValue placeholder={loadingHrExecutives ? "Loading..." : "Select HR Executive"} />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {hrExecutives.length === 0 && !loadingHrExecutives && (
                                      <SelectItem value="none" disabled>No HR Executives available</SelectItem>
                                    )}
                                    {hrExecutives.map((exec) => (
                                      <SelectItem key={exec.id} value={exec.id}>
                                        {exec.name} ({exec.role_label})
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>}
                            </div>

                            {isRegionalHr && isAnnualRow && ["pending_regional_hr_review", "pending_regional_hr_office_review", "regional_changes_requested"].includes(String(req.status || "")) && (
                              <Button
                                variant="outline"
                                onClick={() => saveRegionalDatesForStaff(req.id)}
                                disabled={officeSubmitting === req.id}
                                className="w-full border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                              >
                                {officeSubmitting === req.id ? "Saving dates…" : "Save Dates for Staff — No Manager Approval Yet"}
                              </Button>
                            )}
                            <div className="flex flex-col gap-2 sm:flex-row">
                              {!isRegionalHr && (
                                <>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={officeSubmitting === req.id || officeMemoSaving === req.id}
                                    onClick={() => setOfficeMemoPreviewId(req.id)}
                                    className="gap-2 border-slate-300 text-slate-700"
                                  >
                                    <Eye data-icon="inline-start" />
                                    Preview Final Memo
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={officeSubmitting === req.id || officeMemoSaving === req.id}
                                    onClick={() => saveHrOfficeMemoDraft(req.id)}
                                    className="gap-2 border-blue-300 text-blue-700 hover:bg-blue-50"
                                  >
                                    {officeMemoSaving === req.id ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Save data-icon="inline-start" />}
                                    {officeMemoSaving === req.id ? "Saving Draft…" : "Save Draft"}
                                  </Button>
                                </>
                              )}
                              <Button onClick={() => {
                                if (isRegionalHr) {
                                  submitHrOfficeReview(req.id, "regional-manager")
                                  return
                                }
                                if (!selectedHrExecutive[req.id]) {
                                  toast({ title: "HR Executive Required", description: "Please select an HR Executive to forward this request to.", variant: "destructive" })
                                  return
                                }
                                submitHrOfficeReview(req.id, selectedHrExecutive[req.id])
                              }}
                                disabled={officeSubmitting === req.id || officeMemoSaving === req.id || (!isRegionalHr && !selectedHrExecutive[req.id])}
                                className="flex-1 bg-blue-700 hover:bg-blue-800 text-white disabled:opacity-60">
                                {officeSubmitting === req.id ? "Forwarding…" : isRegionalHr ? "Adjust & Forward to Regional Manager →" : "Forward to HR Executive →"}
                              </Button>
                            </div>
                            {!isRegionalHr && (
                              <QccMemoPreviewModal
                                open={officeMemoPreviewId === req.id}
                                onClose={() => setOfficeMemoPreviewId(null)}
                                req={previewMemoRequest}
                                signerName="HR Executive"
                                signerPosition="SIGNATURE PENDING"
                                memoSubject={previewMemoSubject}
                                memoBody={previewMemoBody}
                                memoCc={officeMemoCc[req.id] || ""}
                                memoThrough={previewMemoThrough}
                                previewDescription="Final memo preview. Use Edit memo to change the draft; saving does not forward or approve the request."
                                permanentCcRecipients={permanentCcRecipients}
                                canEditDraft
                                draftSaving={officeMemoSaving === req.id}
                                onSaveDraft={(draft) => saveHrOfficeMemoDraft(req.id, draft)}
                              />
                            )}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                      )
                    })}

                    {hrOfficeFilteredQueue.length > hrOfficePageSize && (
                      <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white p-3">
                        <p className="text-xs text-slate-600">
                          Showing {(hrOfficePage - 1) * hrOfficePageSize + 1} to {Math.min(hrOfficePage * hrOfficePageSize, hrOfficeFilteredQueue.length)} of {hrOfficeFilteredQueue.length}
                        </p>
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={hrOfficePage <= 1}
                            onClick={() => setHrOfficePage((p) => Math.max(1, p - 1))}
                          >
                            Previous
                          </Button>
                          <span className="text-xs font-medium text-slate-700">Page {hrOfficePage} / {hrOfficeTotalPages}</span>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={hrOfficePage >= hrOfficeTotalPages}
                            onClick={() => setHrOfficePage((p) => Math.min(hrOfficeTotalPages, p + 1))}
                          >
                            Next
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </TabsContent>

              {!isRegionalHr && (
                <TabsContent value="returned" className="space-y-4">
                  <Card className="border border-amber-200 bg-white shadow-sm">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base">Returned by HR Executive</CardTitle>
                      <p className="text-sm text-muted-foreground">Requests returned for correction are collected here, including legacy rejected records.</p>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <Input
                          aria-label="Search returned leave memos"
                          value={hrOfficeSearch}
                          onChange={(event) => setHrOfficeSearch(event.target.value)}
                          placeholder="Search by staff name, employee ID, leave type, or rejection note"
                          className="max-w-xl"
                        />
                        <p className="text-xs text-muted-foreground">{hrOfficeFilteredQueue.length} returned memo(s)</p>
                      </div>
                      {hrOfficeVisibleRows.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-amber-200 bg-amber-50/40 px-4 py-10 text-center text-sm text-muted-foreground">
                          No returned memos match your search.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {hrOfficeVisibleRows.map((request: any) => (
                            <div key={request.id} className="flex flex-col gap-3 rounded-lg border border-amber-100 bg-amber-50/40 p-4 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <p className="font-semibold text-foreground">{fmtName(request.user)}</p>
                                  <Badge variant="outline" className="border-amber-300 bg-white text-amber-800">Returned for corrections</Badge>
                                </div>
                                <p className="text-xs text-muted-foreground">
                                  {String(request.user?.employee_id || "No employee ID")} · {leaveTypeLabelShort(String(request.leave_type_key || ""))} · {fmtDate(request.adjusted_start_date || request.preferred_start_date)} to {fmtDate(request.adjusted_end_date || request.preferred_end_date)}
                                </p>
                                {request.hr_approval_note && (
                                  <p className="pt-1 text-sm text-amber-900">HR Executive note: {String(request.hr_approval_note)}</p>
                                )}
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="shrink-0 border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
                                onClick={() => {
                                  setOfficeExpanded(String(request.id))
                                  setHrOfficeTab("operations")
                                }}
                              >
                                Open for correction
                              </Button>
                            </div>
                          ))}
                          {hrOfficeFilteredQueue.length > hrOfficePageSize && (
                            <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white p-3">
                              <p className="text-xs text-muted-foreground">
                                Showing {(hrOfficePage - 1) * hrOfficePageSize + 1} to {Math.min(hrOfficePage * hrOfficePageSize, hrOfficeFilteredQueue.length)} of {hrOfficeFilteredQueue.length}
                              </p>
                              <div className="flex items-center gap-2">
                                <Button size="sm" variant="outline" disabled={hrOfficePage <= 1} onClick={() => setHrOfficePage((page) => Math.max(1, page - 1))}>Previous</Button>
                                <span className="text-xs font-medium text-foreground">Page {hrOfficePage} / {hrOfficeTotalPages}</span>
                                <Button size="sm" variant="outline" disabled={hrOfficePage >= hrOfficeTotalPages} onClick={() => setHrOfficePage((page) => Math.min(hrOfficeTotalPages, page + 1))}>Next</Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </TabsContent>
              )}

              {isRegionalHr && (
                <TabsContent value="forwarded" className="space-y-4">
                  <Card className="border border-slate-200 bg-white shadow-sm">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base">Forwarded Regional Annual Leave</CardTitle>
                      <p className="text-sm leading-5 text-muted-foreground">
                        Forwarded requests leave Operations, but Regional HR can still update dates and the reference here until the Regional Manager approves. Missing references keep requests out of Ready for Approval.
                      </p>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-4">
                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <div className="rounded-lg border border-border bg-muted/40 p-3">
                          <p className="text-xs text-muted-foreground">Forwarded requests</p>
                          <p className="text-xl font-semibold text-foreground">{regionalForwardedRequests.length}</p>
                        </div>
                        <div className="rounded-lg border border-border bg-muted/40 p-3">
                          <p className="text-xs text-muted-foreground">Ready for Regional Manager</p>
                          <p className="text-xl font-semibold text-foreground">{regionalForwardedPendingCount}</p>
                        </div>
                        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                          <p className="text-xs text-amber-800">Missing Regional HR reference</p>
                          <p className="text-xl font-semibold text-amber-950">{regionalForwardedMissingReferenceCount}</p>
                        </div>
                        <div className="rounded-lg border border-border bg-muted/40 p-3">
                          <p className="text-xs text-muted-foreground">Approved / actioned</p>
                          <p className="text-xl font-semibold text-foreground">{Math.max(0, regionalForwardedRequests.length - regionalForwardedPendingCount - regionalForwardedMissingReferenceCount)}</p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-background p-3">
                        <div className="flex flex-col gap-1">
                          <Label htmlFor="regional-forwarded-month">Annual leave starts in</Label>
                          <Select value={regionalForwardedMonthFilter} onValueChange={(value) => { setRegionalForwardedMonthFilter(value); setRegionalForwardedPage(1) }}>
                            <SelectTrigger id="regional-forwarded-month" className="w-48"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="all">All months</SelectItem>
                              {ANNUAL_START_MONTH_OPTIONS.map((month) => <SelectItem key={month.value} value={month.value}>{month.label}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex flex-col gap-1">
                          <Label htmlFor="regional-forwarded-search">Search staff</Label>
                          <Input
                            id="regional-forwarded-search"
                            value={regionalForwardedSearch}
                            onChange={(event) => { setRegionalForwardedSearch(event.target.value); setRegionalForwardedPage(1) }}
                            placeholder="Name or employee ID"
                            className="w-56"
                          />
                        </div>
                        <p className="ml-auto text-sm text-muted-foreground">Showing {visibleRegionalForwardedRequests.length} of {regionalForwardedFiltered.length}</p>
                      </div>

                      {visibleRegionalForwardedRequests.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
                          No forwarded annual leave requests match these filters.
                        </div>
                      ) : (
                        <div className="grid gap-3">
                          {visibleRegionalForwardedRequests.map((request: any) => {
                            const startDate = request.adjusted_start_date || request.preferred_start_date
                            const endDate = request.adjusted_end_date || request.preferred_end_date
                            const decision = String(request.hod_decision || "").toLowerCase()
                            const status = String(request.status || "").toLowerCase().replace(/[-\s]+/g, "_")
                            const isUnapprovedManagerRequest = isRegionalManagerForwardedRequest(request) && !isRegionalManagerApprovalFinalized(request)
                            const missingRegionalReference = isUnapprovedManagerRequest && !getSavedRegionalReference(request)
                            const isEditingForwardedRequest = regionalForwardedEditingId === String(request.id)
                            const label = missingRegionalReference
                              ? "Needs Regional HR Reference"
                              : decision === "rejected"
                                ? "Returned by Regional Manager"
                                : decision === "changes_requested"
                                  ? "Changes requested"
                                  : isUnapprovedManagerRequest
                                    ? "Awaiting Regional Manager Approval"
                                    : getStatusLabel(String(request.status || ""))
                            return (
                              <Card key={request.id} className="border-border shadow-none">
                                <CardContent className="flex flex-col gap-3 p-4">
                                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                                    <div className="min-w-0">
                                      <p className="font-semibold text-foreground">{fmtName(request.user)}</p>
                                      <p className="text-xs text-muted-foreground">{request.user?.employee_id || "No employee ID"} · {request.user?.geofence_locations?.name || request.user?.location_name || "Location not set"}</p>
                                      <p className="mt-2 text-sm text-muted-foreground">Annual leave · {fmtDate(startDate)} to {fmtDate(endDate)} · {Number(request.adjusted_days ?? request.requested_days ?? 0)} day(s)</p>
                                      <p className="mt-1 text-xs text-muted-foreground">Forwarded {fmtDate(request.hr_office_reviewed_at || request.updated_at)} · Memo reference: {getSavedRegionalReference(request) || "Not recorded"}</p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <Badge variant={missingRegionalReference || decision === "rejected" || decision === "changes_requested" ? "outline" : "secondary"} className={missingRegionalReference ? "border-amber-300 text-amber-800" : ""}>{label}</Badge>
                                      {isRegionalHr && isUnapprovedManagerRequest && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => {
                                            if (isEditingForwardedRequest) {
                                              setRegionalForwardedEditingId(null)
                                              return
                                            }
                                              setRegionalReferenceEditingId(null)
                                              setRegionalThroughEditingId(null)
                                              setRegionalForwardedEditingId(String(request.id))
                                            setOfficeAdjStart((current) => ({ ...current, [request.id]: String(request.adjusted_start_date || request.preferred_start_date || "") }))
                                            setOfficeAdjEnd((current) => ({ ...current, [request.id]: String(request.adjusted_end_date || request.preferred_end_date || "") }))
                                            setOfficeRefNumber((current) => ({ ...current, [request.id]: getSavedRegionalReference(request) }))
                                            setOfficeReason((current) => ({ ...current, [request.id]: "" }))
                                          }}
                                        >
                                          {isEditingForwardedRequest ? "Cancel edit" : "Edit dates"}
                                        </Button>
                                      )}
                                      {isRegionalHr && isUnapprovedManagerRequest && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => {
                                            if (regionalReferenceEditingId === String(request.id)) {
                                              setRegionalReferenceEditingId(null)
                                              return
                                            }
                                            setRegionalForwardedEditingId(null)
                                            setRegionalThroughEditingId(null)
                                            setRegionalReferenceEditingId(String(request.id))
                                            setRegionalReferenceValue(getSavedRegionalReference(request))
                                            setRegionalReferenceReason("")
                                          }}
                                        >
                                          {regionalReferenceEditingId === String(request.id) ? "Cancel correction" : "Correct memo reference"}
                                        </Button>
                                      )}
                                      {isRegionalHr && isRegionalManagerForwardedRequest(request) && !String(request.status || "").toLowerCase().includes("reject") && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => {
                                            const requestId = String(request.id)
                                            if (regionalThroughEditingId === requestId) {
                                              setRegionalThroughEditingId(null)
                                              return
                                            }
                                            setRegionalForwardedEditingId(null)
                                            setRegionalReferenceEditingId(null)
                                            setOfficeMemoThrough((current) => ({
                                              ...current,
                                              [requestId]: normalizeMemoThrough(request.adjustment_breakdown?.memo_through),
                                            }))
                                            setRegionalThroughEditingId(requestId)
                                            setRegionalThroughReason("")
                                          }}
                                        >
                                          {regionalThroughEditingId === String(request.id) ? "Cancel THRO correction" : "Correct THRO"}
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                  {isEditingForwardedRequest && isRegionalHr && isUnapprovedManagerRequest && (
                                    <div className="grid gap-3 rounded-lg border border-blue-200 bg-blue-50/40 p-3 sm:grid-cols-2">
                                      <div className="space-y-1">
                                        <Label htmlFor={`forwarded-start-${request.id}`}>Adjusted start date</Label>
                                        <Input id={`forwarded-start-${request.id}`} type="date" value={officeAdjStart[request.id] || ""} onChange={(event) => setOfficeAdjStart((current) => ({ ...current, [request.id]: event.target.value }))} />
                                      </div>
                                      <div className="space-y-1">
                                        <Label htmlFor={`forwarded-end-${request.id}`}>Adjusted end date</Label>
                                        <Input id={`forwarded-end-${request.id}`} type="date" value={officeAdjEnd[request.id] || ""} onChange={(event) => setOfficeAdjEnd((current) => ({ ...current, [request.id]: event.target.value }))} />
                                      </div>
                                      <div className="space-y-1 sm:col-span-2">
                                        <Label htmlFor={`forwarded-reference-${request.id}`}>Official Regional HR reference</Label>
                                        <Input id={`forwarded-reference-${request.id}`} value={officeRefNumber[request.id] || ""} onChange={(event) => setOfficeRefNumber((current) => ({ ...current, [request.id]: event.target.value }))} placeholder="Enter the official reference before manager approval" />
                                      </div>
                                      <div className="space-y-1 sm:col-span-2">
                                        <Label htmlFor={`forwarded-reason-${request.id}`}>Reason for edit</Label>
                                        <Textarea id={`forwarded-reason-${request.id}`} value={officeReason[request.id] || ""} onChange={(event) => setOfficeReason((current) => ({ ...current, [request.id]: event.target.value }))} placeholder="Explain the date or reference correction" rows={2} />
                                      </div>
                                      <div className="flex justify-end sm:col-span-2">
                                        <Button size="sm" disabled={officeSubmitting === String(request.id)} onClick={() => saveForwardedRegionalChanges(String(request.id))}>
                                          {officeSubmitting === String(request.id) ? "Saving…" : "Save forwarded changes"}
                                        </Button>
                                      </div>
                                    </div>
                                  )}
                                  {regionalReferenceEditingId === String(request.id) && isRegionalHr && isUnapprovedManagerRequest && (
                                    <div className="grid gap-3 rounded-lg border border-amber-200 bg-amber-50/50 p-3">
                                      <p className="text-sm font-semibold text-amber-950">Correct official memo reference</p>
                                      <div className="space-y-1">
                                        <Label htmlFor={`correct-reference-${request.id}`}>Official Regional HR reference</Label>
                                        <Input id={`correct-reference-${request.id}`} value={regionalReferenceValue} onChange={(event) => setRegionalReferenceValue(event.target.value)} maxLength={200} placeholder="Enter the corrected reference" />
                                      </div>
                                      <div className="space-y-1">
                                        <Label htmlFor={`correct-reference-reason-${request.id}`}>Correction reason</Label>
                                        <Textarea id={`correct-reference-reason-${request.id}`} value={regionalReferenceReason} onChange={(event) => setRegionalReferenceReason(event.target.value)} maxLength={1000} rows={2} placeholder="Explain why the reference is being corrected" />
                                      </div>
                                      <div className="flex justify-end">
                                        <Button size="sm" disabled={officeSubmitting === String(request.id) || !getSavedRegionalReference({ memo_reference: regionalReferenceValue }) || regionalReferenceReason.trim().length < 5} onClick={() => void saveForwardedRegionalReference(String(request.id))}>
                                          {officeSubmitting === String(request.id) ? "Saving…" : "Save reference correction"}
                                        </Button>
                                      </div>
                                    </div>
                                  )}
                                  {regionalThroughEditingId === String(request.id) && isRegionalHr && isRegionalManagerForwardedRequest(request) && (
                                    <fieldset className="grid gap-3 rounded-lg border border-sky-200 bg-sky-50/50 p-3">
                                      <legend className="px-1 text-sm font-semibold text-sky-950">Correct memo THRO / Through section</legend>
                                      <p className="text-xs leading-relaxed text-sky-900">This updates the routing lines printed on future memo downloads. The Regional Manager decision stays unchanged, and the correction is audited.</p>
                                      <div className="grid gap-3 sm:grid-cols-2">
                                        <div className="space-y-1">
                                          <Label htmlFor={`correct-through-title-${request.id}`}>Through title</Label>
                                          <Input id={`correct-through-title-${request.id}`} maxLength={120} value={officeMemoThrough[request.id]?.title ?? DEFAULT_MEMO_THROUGH.title} onChange={(event) => setOfficeMemoThrough((current) => ({ ...current, [request.id]: { ...(current[request.id] || DEFAULT_MEMO_THROUGH), title: event.target.value } }))} />
                                        </div>
                                        <div className="space-y-1">
                                          <Label htmlFor={`correct-through-office-${request.id}`}>Office / region</Label>
                                          <Input id={`correct-through-office-${request.id}`} maxLength={120} value={officeMemoThrough[request.id]?.office ?? DEFAULT_MEMO_THROUGH.office} onChange={(event) => setOfficeMemoThrough((current) => ({ ...current, [request.id]: { ...(current[request.id] || DEFAULT_MEMO_THROUGH), office: event.target.value } }))} />
                                        </div>
                                        <div className="space-y-1 sm:col-span-2">
                                          <Label htmlFor={`correct-through-organization-${request.id}`}>Organization</Label>
                                          <Input id={`correct-through-organization-${request.id}`} maxLength={160} value={officeMemoThrough[request.id]?.organization ?? DEFAULT_MEMO_THROUGH.organization} onChange={(event) => setOfficeMemoThrough((current) => ({ ...current, [request.id]: { ...(current[request.id] || DEFAULT_MEMO_THROUGH), organization: event.target.value } }))} />
                                        </div>
                                        <div className="space-y-1 sm:col-span-2">
                                          <Label htmlFor={`correct-through-reason-${request.id}`}>Correction reason</Label>
                                          <Textarea id={`correct-through-reason-${request.id}`} value={regionalThroughReason} onChange={(event) => setRegionalThroughReason(event.target.value)} maxLength={1000} rows={2} placeholder="Explain why the Through section is being corrected" />
                                        </div>
                                      </div>
                                      <div className="flex justify-end gap-2">
                                        <Button type="button" size="sm" variant="outline" onClick={() => setRegionalThroughEditingId(null)}>Cancel</Button>
                                        <Button type="button" size="sm" disabled={officeSubmitting === String(request.id) || regionalThroughReason.trim().length < 5 || !validateMemoThrough(officeMemoThrough[request.id] || DEFAULT_MEMO_THROUGH)} onClick={() => void saveForwardedRegionalThrough(String(request.id))}>
                                          {officeSubmitting === String(request.id) ? "Saving…" : "Save THRO correction"}
                                        </Button>
                                      </div>
                                    </fieldset>
                                  )}
                                </CardContent>
                              </Card>
                            )
                          })}
                        </div>
                      )}

                      {regionalForwardedPageCount > 1 && (
                        <div className="flex items-center justify-center gap-3">
                          <Button size="sm" variant="outline" disabled={regionalForwardedPage <= 1} onClick={() => setRegionalForwardedPage((page) => Math.max(1, page - 1))}>Previous</Button>
                          <span className="text-sm text-muted-foreground">Page {safeRegionalForwardedPage} of {regionalForwardedPageCount}</span>
                          <Button size="sm" variant="outline" disabled={regionalForwardedPage >= regionalForwardedPageCount} onClick={() => setRegionalForwardedPage((page) => Math.min(regionalForwardedPageCount, page + 1))}>Next</Button>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </TabsContent>
              )}
            </Tabs>
          </div>}

          {/* HR Executive Approvals — full redesign */}
          {activeTab === "hr-approve" && <div className="space-y-4">

            {/* Page header */}
            <div className="rounded-xl border border-slate-200 bg-white px-5 py-4">
              <div className="flex items-center gap-3 mb-1">
                <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                <p className="font-semibold text-slate-800 text-base">HR Executive Approvals</p>
                {(hrApproverLoading || hrExecDeferRecallLoading) && (
                  <span className="text-xs text-slate-400 animate-pulse">Refreshing…</span>
                )}
              </div>
              <p className="text-xs text-slate-500 pl-8">
                All leave requests submitted by the Leave Office for HR Executive approval — view, approve, and download approved memos
              </p>
            </div>

            {/* Collapsible signature panel */}
            <details className="group rounded-xl border border-green-200 bg-green-50 overflow-hidden">
              <summary className="flex cursor-pointer items-center justify-between px-5 py-3 select-none">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-green-800 uppercase tracking-wide">Your HR Signature</span>
                  {(hrSigMode === "typed" ? hrSigTyped.trim() : hrSigDataUrl) && (
                    <span className="rounded-full bg-green-200 px-2 py-0.5 text-[10px] font-medium text-green-800">Saved</span>
                  )}
                </div>
                <span className="text-xs text-green-700 group-open:hidden">Click to manage</span>
                <span className="text-xs text-green-700 hidden group-open:inline">Click to collapse</span>
              </summary>
              <div className="px-5 pb-4 pt-1 space-y-3 border-t border-green-200">
                <p className="text-xs text-green-800/80">
                  Save it once here and the leave module will reuse it until you replace it.
                </p>
                <div className="flex gap-2 flex-wrap">
                  {(["typed", "draw", "upload"] as SignatureMode[]).map((m) => (
                    <Button key={m} size="sm"
                      variant={hrSigMode === m ? "default" : "outline"}
                      onClick={() => setHrSigMode(m)}
                      className={`h-7 text-xs capitalize ${hrSigMode === m ? "bg-green-700 hover:bg-green-800" : "border-green-300 bg-white"}`}>
                      {m === "typed" ? "Type" : m === "draw" ? "Draw" : "Upload"}
                    </Button>
                  ))}
                </div>
                {hrSigMode === "typed" && (
                  <Input placeholder="Type your full name as signature"
                    value={hrSigTyped}
                    onChange={(e) => setHrSigTyped(e.target.value)}
                    className="italic font-serif text-base h-11 bg-white" />
                )}
                {hrSigMode === "draw" && <SignaturePad value={hrSigDataUrl} onChange={setHrSigDataUrl} />}
                {hrSigMode === "upload" && (
                  <Input type="file" accept="image/*"
                    onChange={async (e) => {
                      const file = e.target.files?.[0]
                      if (file) setHrSigDataUrl(await readAsDataUrl(file))
                    }}
                    className="bg-white" />
                )}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" className="bg-green-700 hover:bg-green-800 text-white"
                    disabled={hrSignatureRegistrySaving || hrSignatureRegistryLoading}
                    onClick={() => void saveHrSignatureRegistry()}>
                    {hrSignatureRegistrySaving ? "Saving..." : "Save Signature"}
                  </Button>
                  <Button size="sm" variant="outline" className="border-green-300 bg-white"
                    disabled={hrSignatureRegistryLoading || hrSignatureRegistrySaving}
                    onClick={() => void loadHrSignatureRegistry()}>
                    {hrSignatureRegistryLoading ? "Loading..." : "Reload Saved"}
                  </Button>
                  <Button size="sm" variant="ghost" className="text-green-900 hover:bg-green-100"
                    disabled={hrSignatureRegistrySaving}
                    onClick={clearHrSignatureSelection}>
                    Clear Current
                  </Button>
                </div>
              </div>
            </details>

            {/* Sub-tab navigation */}
            {(() => {
              const pendingLeave = hrApproverQueueFiltered.filter((r: any) =>
                ["hr_office_forwarded", "hod_approved"].includes(String(r.status || ""))
              )
              const approvedLeave = hrApproverQueueFiltered.filter((r: any) =>
                String(r.status || "") === "hr_approved"
              )
              const pendingDeferments = hrExecDeferRecallData.deferments.filter(
                (r: any) => !r.hr_office_decision && !r.hr_decision
              )
              const pendingRecalls = hrExecDeferRecallData.recalls.filter(
                (r: any) => !r.hr_office_decision && !r.hr_decision
              )

              const subTabs = [
                {
                  key: "pending" as const,
                  label: "Pending Decisions",
                  count: pendingLeave.length + pendingDeferments.length + pendingRecalls.length,
                  activeClass: "bg-orange-500 border-orange-500 text-white",
                },
                {
                  key: "approved" as const,
                  label: "Approved Request",
                  count: approvedLeave.length,
                  activeClass: "bg-emerald-600 border-emerald-600 text-white",
                },
                {
                  key: "deferments" as const,
                  label: "Deferments",
                  count: hrExecDeferRecallData.deferments.length,
                  activeClass: "bg-amber-600 border-amber-600 text-white",
                },
                {
                  key: "recalls" as const,
                  label: "Recalls",
                  count: hrExecDeferRecallData.recalls.length,
                  activeClass: "bg-red-600 border-red-600 text-white",
                },
              ]

              return (
                <>
                  {/* Sub-tab bar */}
                  <div className="flex flex-wrap gap-2">
                    {subTabs.map(({ key, label, count, activeClass }) => (
                      <button key={key} type="button"
                        onClick={() => setHrApproveSubTab(key)}
                        className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition-colors cursor-pointer ${
                          hrApproveSubTab === key
                            ? activeClass
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}>
                        {label}
                        {count > 0 && (
                          <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold min-w-[18px] text-center ${
                            hrApproveSubTab === key ? "bg-white/25 text-white" : "bg-slate-200 text-slate-700"
                          }`}>
                            {count}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>

                  {/* ── PENDING DECISIONS ── */}
                  {hrApproveSubTab === "pending" && (
                    <div className="space-y-3">
                      {pendingLeave.length === 0 && pendingDeferments.length === 0 && pendingRecalls.length === 0 ? (
                        <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                          <ShieldCheck className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                          <p className="font-medium">No pending decisions</p>
                          <p className="text-xs mt-1 text-slate-400">All assigned requests have been actioned.</p>
                        </div>
                      ) : (
                        <>
                          {/* Leave request cards */}
                          {pendingLeave.map((req: any) => {
                            const isExpanded = hrExpandedId === req.id
                            const effectiveStart = req.adjusted_start_date || req.preferred_start_date
                            const effectiveEnd = req.adjusted_end_date || req.preferred_end_date
                            const effectiveDays = req.adjusted_days || req.requested_days
                            const assignedTo = req.assigned_hr_executive
                              ? fmtName(req.assigned_hr_executive)
                              : req.hr_approver_name || (req.status === "hod_approved" || req.status === "manager_confirmed"
                                  ? "Awaiting HR Office forwarding"
                                  : req.hr_approver_id
                                    ? "Assigned — profile unavailable"
                                    : req.status === "hr_office_forwarded"
                                      ? "Forwarded — no assignee recorded"
                                      : null)
                            return (
                              <div key={req.id} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                                {/* Card header */}
                                <div className="flex items-start justify-between px-5 py-4 border-b border-slate-100">
                                  <div>
                                    <p className="font-semibold text-slate-900">{fmtName(req.user)}</p>
                                    <p className="text-xs text-slate-500 mt-0.5">
                                      {String(req.user?.departments?.name || "—")} — {String(req.user?.role || req.user?.designation || "").toUpperCase() || "STAFF"}
                                    </p>
                                  </div>
                                  <div className="flex flex-col items-end gap-1.5">
                                    <Badge className="text-xs border bg-orange-50 text-orange-700 border-orange-200">
                                      Pending
                                    </Badge>
                                    {assignedTo && (
                                      <span className="text-[10px] text-slate-400">Assigned: {assignedTo}</span>
                                    )}
                                  </div>
                                </div>
                                {/* Info row */}
                                <div className="px-5 py-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-600 bg-slate-50/50">
                                  <span><span className="text-slate-400">Leave Type:</span> {leaveTypeLabelShort(req.leave_type_key)}</span>
                                  <span><span className="text-slate-400">Period:</span> {fmtDate(effectiveStart)} – {fmtDate(effectiveEnd)} ({effectiveDays}d)</span>
                                  <span><span className="text-slate-400">Year:</span> {req.leave_type_key === "annual" ? String(new Date().getFullYear() + 1) : String(req.leave_year_period || "—").split("/")[0]}</span>
                                  <span><span className="text-slate-400">Submitted:</span> {fmtDate(req.submitted_at || req.created_at)}</span>
                                </div>
                                {/* Adjustment notice */}
                                {req.adjustment_reason && (
                                  <div className="mx-5 mt-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 flex gap-2 text-xs text-blue-800">
                                    <AlertCircle className="w-3.5 h-3.5 text-blue-500 shrink-0 mt-0.5" />
                                    <span><strong>HR Office adjustment:</strong> {req.adjustment_reason}
                                      {req.original_requested_days && req.adjusted_days !== req.original_requested_days && (
                                        <span className="ml-1">({req.original_requested_days}d → {req.adjusted_days}d)</span>
                                      )}
                                    </span>
                                  </div>
                                )}
                                {/* Staff history */}
                                <div className="px-5 pt-2">
                                  <StaffHistoryPanel
                                    history={staffHistoryByUser[String(req.user?.id || "")] || []}
                                    currentRequestId={req.id}
                                  />
                                </div>
                                {/* Expand button */}
                                <div className="px-5 pb-4 pt-2">
                                  {req.status === "hod_approved" ? (
                                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                      Being processed by HR Leave Office — awaiting forwarding.
                                    </div>
                                  ) : (
                                    <button type="button"
                                      onClick={() => {
                                        if (isExpanded) { setHrExpandedId(null); return }
                                        setHrExpandedId(req.id)
                                        const tpl = buildMemoTemplate(req)
                                        const originalSubject = pickFinalMemoField(req.memo_office_subject || req.memo_draft_subject, tpl.subject, req.memo_office_subject || req.memo_draft_subject, req.memo_office_body || req.memo_draft_body)
                                        const originalBody = pickFinalMemoField(req.memo_office_body || req.memo_draft_body, tpl.body, req.memo_office_subject || req.memo_draft_subject, req.memo_office_body || req.memo_draft_body)
                                        const originalCc = req.memo_office_cc || req.memo_draft_cc || tpl.cc
                                        setHrOriginalSubject((p) => ({ ...p, [req.id]: p[req.id] || originalSubject }))
                                        setHrOriginalBody((p) => ({ ...p, [req.id]: p[req.id] || originalBody }))
                                        setHrOriginalCc((p) => ({ ...p, [req.id]: p[req.id] || getAdditionalLeaveMemoCc(originalCc, permanentCcRecipients) }))
                                        setHrMemoSubject((p) => ({ ...p, [req.id]: pickFinalMemoField(req.memo_draft_subject, originalSubject, req.memo_draft_subject, req.memo_draft_body) }))
                                        setHrMemoBody((p) => ({ ...p, [req.id]: pickFinalMemoField(req.memo_draft_body, originalBody, req.memo_draft_subject, req.memo_draft_body) }))
                                        setHrMemoCc((p) => ({ ...p, [req.id]: getAdditionalLeaveMemoCc(req.memo_draft_cc || tpl.cc, permanentCcRecipients) }))
                                      }}
                                      className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors">
                                      {isExpanded ? "▲ Collapse" : "▼ Review & Decide"}
                                    </button>
                                  )}
                                </div>
                                {/* Expanded memo draft + action */}
                                {isExpanded && (
                                  <div className="mx-5 mb-5 space-y-3 rounded-xl border border-blue-200 bg-blue-50/60 p-4">
                                    <TrackedMemoEditor
                                      title="Final memo before issue"
                                      originalLabel="HR Leave Office draft"
                                      currentLabel="HR Executive"
                                      originalSubject={hrOriginalSubject[req.id] || req.memo_office_subject || req.memo_draft_subject || ""}
                                      originalBody={hrOriginalBody[req.id] || req.memo_office_body || req.memo_draft_body || ""}
                                      originalCc={hrOriginalCc[req.id] || getAdditionalLeaveMemoCc(req.memo_office_cc || req.memo_draft_cc || "", permanentCcRecipients)}
                                      subject={hrMemoSubject[req.id] || ""}
                                      body={hrMemoBody[req.id] || ""}
                                      cc={hrMemoCc[req.id] || ""}
                                      onSubjectChange={(value) => setHrMemoSubject((p) => ({ ...p, [req.id]: value }))}
                                      onBodyChange={(value) => setHrMemoBody((p) => ({ ...p, [req.id]: value }))}
                                      onCcChange={(value) => setHrMemoCc((p) => ({ ...p, [req.id]: value }))}
                                      showCc
                                      fixedCcRecipients={permanentCcRecipients}
bodyLabel="Memo body"
  bodyPlaceholder="Edit the final memo body before signing."
                                      ccLabel="Additional CC"
                                      ccPlaceholder="Add any other people to copy"
                                      bodyRows={7}
                                    />
                                    <div className="space-y-1">
                                      <Label className="text-xs font-semibold">HR Note (optional)</Label>
                                      <Textarea placeholder="Any additional notes to include in the memo"
                                        value={hrNote[req.id] || ""}
                                        onChange={(e) => setHrNote((p) => ({ ...p, [req.id]: e.target.value }))}
                                        rows={2} className="resize-none text-sm bg-white" />
                                    </div>
                                    <div className="flex gap-2 flex-wrap pt-1">
                                      <Button onClick={() => submitHrApproval(req.id, "approve")}
                                        disabled={hrSubmitting === req.id}
                                        className="bg-emerald-600 hover:bg-emerald-700 text-white">
                                        {hrSubmitting === req.id ? "Processing…" : "Approve & Generate Memo"}
                                      </Button>
                                      <Button onClick={() => submitHrApproval(req.id, "reject")}
                                        disabled={hrSubmitting === req.id}
                                        variant="outline" className="border-red-300 text-red-700 hover:bg-red-50">
                                        Reject
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )
                          })}

                          {/* Pending deferment cards */}
                          {pendingDeferments.map((item: any) => {
                            const staffName = item.user_profiles
                              ? `${item.user_profiles.first_name || ""} ${item.user_profiles.last_name || ""}`.trim()
                              : "—"
                            const dept = item.user_profiles?.departments?.name || "—"
                            const isItemExpanded = hrExecDeferExpandedId === item.id
                            return (
                              <div key={item.id} className="rounded-xl border border-amber-200 bg-white overflow-hidden">
                                <div className="flex items-start justify-between px-5 py-4 border-b border-amber-100">
                                  <div>
                                    <p className="font-semibold text-slate-900">{staffName}</p>
                                    <p className="text-xs text-slate-500 mt-0.5">{dept}</p>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <Badge className="text-xs border bg-amber-50 text-amber-700 border-amber-200">Deferment</Badge>
                                    <Badge className="text-xs border bg-orange-50 text-orange-700 border-orange-200">Pending</Badge>
                                  </div>
                                </div>
                                <div className="px-5 py-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-600 bg-slate-50/50">
                                  <span><span className="text-slate-400">Leave Type:</span> {item.user_profiles?.leave_type || "Annual Leave"}</span>
                                  <span><span className="text-slate-400">Deferment Period:</span> {fmtDate(item.deferment_start_date)} – {fmtDate(item.deferment_end_date)}</span>
                                  <span><span className="text-slate-400">Year:</span> {item.requested_deferment_year || "—"}</span>
                                  <span><span className="text-slate-400">Submitted:</span> {fmtDate(item.created_at)}</span>
                                </div>
                                {item.reason && (
                                  <p className="px-5 py-2 text-xs text-slate-600 border-t border-amber-100">
                                    <span className="text-slate-400">Reason:</span> {item.reason}
                                  </p>
                                )}
                                <div className="px-5 pb-4 pt-3 flex gap-2 flex-wrap">
                                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white h-7 text-xs"
                                    disabled={hrExecDeferSubmitting === item.id}
                                    onClick={() => void submitHrExecDecision(item.id, "deferment", "approved")}>
                                    {hrExecDeferSubmitting === item.id ? "Processing…" : "Approve"}
                                  </Button>
                                  <Button size="sm" variant="outline"
                                    className="border-red-300 text-red-700 hover:bg-red-50 h-7 text-xs"
                                    disabled={hrExecDeferSubmitting === item.id}
                                    onClick={() => setHrExecDeferExpandedId(isItemExpanded ? null : item.id)}>
                                    {isItemExpanded ? "Cancel" : "Reject…"}
                                  </Button>
                                </div>
                                {isItemExpanded && (
                                  <div className="px-5 pb-4">
                                    <HrExecRejectForm requestId={item.id} requestType="deferment"
                                      submitting={hrExecDeferSubmitting === item.id}
                                      onSubmit={(reason) => void submitHrExecDecision(item.id, "deferment", "rejected", reason)}
                                      onCancel={() => setHrExecDeferExpandedId(null)} />
                                  </div>
                                )}
                              </div>
                            )
                          })}

                          {/* Pending recall cards */}
                          {pendingRecalls.map((item: any) => {
                            const staffName = item.user_profiles
                              ? `${item.user_profiles.first_name || ""} ${item.user_profiles.last_name || ""}`.trim()
                              : "—"
                            const dept = item.user_profiles?.departments?.name || "—"
                            const isItemExpanded = hrExecDeferExpandedId === item.id
                            return (
                              <div key={item.id} className="rounded-xl border border-red-200 bg-white overflow-hidden">
                                <div className="flex items-start justify-between px-5 py-4 border-b border-red-100">
                                  <div>
                                    <p className="font-semibold text-slate-900">{staffName}</p>
                                    <p className="text-xs text-slate-500 mt-0.5">{dept}</p>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <Badge className="text-xs border bg-red-50 text-red-700 border-red-200">Recall</Badge>
                                    <Badge className="text-xs border bg-orange-50 text-orange-700 border-orange-200">Pending</Badge>
                                  </div>
                                </div>
                                <div className="px-5 py-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-600 bg-slate-50/50">
                                  <span><span className="text-slate-400">Recall Date:</span> {fmtDate(item.recall_date)}</span>
                                  <span><span className="text-slate-400">Submitted:</span> {fmtDate(item.created_at)}</span>
                                </div>
                                {item.recall_reason && (
                                  <p className="px-5 py-2 text-xs text-slate-600 border-t border-red-100">
                                    <span className="text-slate-400">Reason:</span> {item.recall_reason}
                                  </p>
                                )}
                                <div className="px-5 pb-4 pt-3 flex gap-2 flex-wrap">
                                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white h-7 text-xs"
                                    disabled={hrExecDeferSubmitting === item.id}
                                    onClick={() => void submitHrExecDecision(item.id, "recall", "approved")}>
                                    {hrExecDeferSubmitting === item.id ? "Processing…" : "Approve"}
                                  </Button>
                                  <Button size="sm" variant="outline"
                                    className="border-red-300 text-red-700 hover:bg-red-50 h-7 text-xs"
                                    disabled={hrExecDeferSubmitting === item.id}
                                    onClick={() => setHrExecDeferExpandedId(isItemExpanded ? null : item.id)}>
                                    {isItemExpanded ? "Cancel" : "Reject…"}
                                  </Button>
                                </div>
                                {isItemExpanded && (
                                  <div className="px-5 pb-4">
                                    <HrExecRejectForm requestId={item.id} requestType="recall"
                                      submitting={hrExecDeferSubmitting === item.id}
                                      onSubmit={(reason) => void submitHrExecDecision(item.id, "recall", "rejected", reason)}
                                      onCancel={() => setHrExecDeferExpandedId(null)} />
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </>
                      )}
                    </div>
                  )}

                  {/* ── APPROVED PAYMENT ADVICE ── */}
                  {hrApproveSubTab === "approved" && (
                    <div className="space-y-3">
                      {approvedLeave.length === 0 ? (
                        <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                          <ShieldCheck className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                          <p className="font-medium">No approved requests yet</p>
                        </div>
                      ) : (
                        approvedLeave.map((req: any) => {
                          const effectiveStart = req.adjusted_start_date || req.preferred_start_date
                          const effectiveEnd = req.adjusted_end_date || req.preferred_end_date
                          const effectiveDays = req.adjusted_days || req.requested_days
                          return (
                            <div key={req.id} className="rounded-xl border border-emerald-200 bg-white overflow-hidden">
                              <div className="flex items-start justify-between px-5 py-4 border-b border-emerald-100">
                                <div>
                                  <p className="font-semibold text-slate-900">{fmtName(req.user)}</p>
                                  <p className="text-xs text-slate-500 mt-0.5">
                                    {String(req.user?.departments?.name || "—")} — {leaveTypeLabelShort(req.leave_type_key)}
                                  </p>
                                </div>
                                <Badge className="text-xs border bg-emerald-50 text-emerald-700 border-emerald-200">
                                  HR Approved
                                </Badge>
                              </div>
                              <div className="px-5 py-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-600 bg-slate-50/50">
                                <span><span className="text-slate-400">Period:</span> {fmtDate(effectiveStart)} – {fmtDate(effectiveEnd)} ({effectiveDays}d)</span>
                                <span><span className="text-slate-400">Year:</span> {req.leave_type_key === "annual" ? String(new Date().getFullYear() + 1) : String(req.leave_year_period || "—").split("/")[0]}</span>
                                <span><span className="text-slate-400">Submitted:</span> {fmtDate(req.submitted_at || req.created_at)}</span>
                              </div>
                              {req.memo_token && (
                                <div className="px-5 pb-4 pt-3">
                                  <Button size="sm"
                                    className="bg-emerald-600 hover:bg-emerald-700 text-white h-8 text-xs"
                                    onClick={() => openMemo(req.id, req.memo_token)}>
                                    <Download className="w-3 h-3 mr-1" /> Download Memo
                                  </Button>
                                </div>
                              )}
                            </div>
                          )
                        })
                      )}
                    </div>
                  )}

                  {/* ── DEFERMENTS ── */}
                  {hrApproveSubTab === "deferments" && (
                    <div className="space-y-3">
                      {hrExecDeferRecallData.deferments.length === 0 ? (
                        <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                          <p className="font-medium">No deferment requests</p>
                        </div>
                      ) : (
                        hrExecDeferRecallData.deferments.map((item: any) => {
                          const staffName = item.user_profiles
                            ? `${item.user_profiles.first_name || ""} ${item.user_profiles.last_name || ""}`.trim()
                            : "��"
                          const dept = item.user_profiles?.departments?.name || "—"
                          const decision = item.hr_office_decision || item.hr_decision
                          const isPending = !decision
                          const isItemExpanded = hrExecDeferExpandedId === item.id
                          return (
                            <div key={item.id} className={`rounded-xl border bg-white overflow-hidden ${isPending ? "border-amber-200" : "border-slate-200"}`}>
                              <div className="flex items-start justify-between px-5 py-4 border-b border-inherit">
                                <div>
                                  <p className="font-semibold text-slate-900">{staffName}</p>
                                  <p className="text-xs text-slate-500 mt-0.5">{dept}</p>
                                </div>
                                <div className="flex items-center gap-2">
                                  <Badge className="text-xs border bg-amber-50 text-amber-700 border-amber-200">Deferment</Badge>
                                  {isPending
                                    ? <Badge className="text-xs border bg-orange-50 text-orange-700 border-orange-200">Pending</Badge>
                                    : <Badge className={`text-xs border ${decision === "approved" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-red-50 text-red-700 border-red-200"}`}>
                                        {decision === "approved" ? "Approved" : "Rejected"}
                                      </Badge>
                                  }
                                </div>
                              </div>
                              <div className="px-5 py-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-600 bg-slate-50/50">
                                <span><span className="text-slate-400">Deferment Period:</span> {fmtDate(item.deferment_start_date)} – {fmtDate(item.deferment_end_date)}</span>
                                <span><span className="text-slate-400">Year:</span> {item.requested_deferment_year || "—"}</span>
                                <span><span className="text-slate-400">Submitted:</span> {fmtDate(item.created_at)}</span>
                              </div>
                              {item.reason && (
                                <p className="px-5 py-2 text-xs text-slate-600 border-t border-amber-100">
                                  <span className="text-slate-400">Reason:</span> {item.reason}
                                </p>
                              )}
                              {isPending && (
                                <div className="px-5 pb-4 pt-3 flex gap-2 flex-wrap">
                                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white h-7 text-xs"
                                    disabled={hrExecDeferSubmitting === item.id}
                                    onClick={() => void submitHrExecDecision(item.id, "deferment", "approved")}>
                                    {hrExecDeferSubmitting === item.id ? "Processing…" : "Approve"}
                                  </Button>
                                  <Button size="sm" variant="outline"
                                    className="border-red-300 text-red-700 hover:bg-red-50 h-7 text-xs"
                                    disabled={hrExecDeferSubmitting === item.id}
                                    onClick={() => setHrExecDeferExpandedId(isItemExpanded ? null : item.id)}>
                                    {isItemExpanded ? "Cancel" : "Reject…"}
                                  </Button>
                                  {isItemExpanded && (
                                    <HrExecRejectForm requestId={item.id} requestType="deferment"
                                      submitting={hrExecDeferSubmitting === item.id}
                                      onSubmit={(reason) => void submitHrExecDecision(item.id, "deferment", "rejected", reason)}
                                      onCancel={() => setHrExecDeferExpandedId(null)} />
                                  )}
                                </div>
                              )}
                            </div>
                          )
                        })
                      )}
                    </div>
                  )}

                  {/* ── RECALLS ── */}
                  {hrApproveSubTab === "recalls" && (
                    <div className="space-y-3">
                      {hrExecDeferRecallData.recalls.length === 0 ? (
                        <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                          <p className="font-medium">No recall requests</p>
                        </div>
                      ) : (
                        hrExecDeferRecallData.recalls.map((item: any) => {
                          const staffName = item.user_profiles
                            ? `${item.user_profiles.first_name || ""} ${item.user_profiles.last_name || ""}`.trim()
                            : "—"
                          const dept = item.user_profiles?.departments?.name || "—"
                          const decision = item.hr_office_decision || item.hr_decision
                          const isPending = !decision
                          const isItemExpanded = hrExecDeferExpandedId === item.id
                          return (
                            <div key={item.id} className={`rounded-xl border bg-white overflow-hidden ${isPending ? "border-red-200" : "border-slate-200"}`}>
                              <div className="flex items-start justify-between px-5 py-4 border-b border-inherit">
                                <div>
                                  <p className="font-semibold text-slate-900">{staffName}</p>
                                  <p className="text-xs text-slate-500 mt-0.5">{dept}</p>
                                </div>
                                <div className="flex items-center gap-2">
                                  <Badge className="text-xs border bg-red-50 text-red-700 border-red-200">Recall</Badge>
                                  {isPending
                                    ? <Badge className="text-xs border bg-orange-50 text-orange-700 border-orange-200">Pending</Badge>
                                    : <Badge className={`text-xs border ${decision === "approved" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-red-50 text-red-700 border-red-200"}`}>
                                        {decision === "approved" ? "Approved" : "Rejected"}
                                      </Badge>
                                  }
                                </div>
                              </div>
                              <div className="px-5 py-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-600 bg-slate-50/50">
                                <span><span className="text-slate-400">Recall Date:</span> {fmtDate(item.recall_date)}</span>
                                <span><span className="text-slate-400">Submitted:</span> {fmtDate(item.created_at)}</span>
                              </div>
                              {item.recall_reason && (
                                <p className="px-5 py-2 text-xs text-slate-600 border-t border-red-100">
                                  <span className="text-slate-400">Reason:</span> {item.recall_reason}
                                </p>
                              )}
                              {isPending && (
                                <div className="px-5 pb-4 pt-3 flex gap-2 flex-wrap">
                                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white h-7 text-xs"
                                    disabled={hrExecDeferSubmitting === item.id}
                                    onClick={() => void submitHrExecDecision(item.id, "recall", "approved")}>
                                    {hrExecDeferSubmitting === item.id ? "Processing…" : "Approve"}
                                  </Button>
                                  <Button size="sm" variant="outline"
                                    className="border-red-300 text-red-700 hover:bg-red-50 h-7 text-xs"
                                    disabled={hrExecDeferSubmitting === item.id}
                                    onClick={() => setHrExecDeferExpandedId(isItemExpanded ? null : item.id)}>
                                    {isItemExpanded ? "Cancel" : "Reject…"}
                                  </Button>
                                  {isItemExpanded && (
                                    <HrExecRejectForm requestId={item.id} requestType="recall"
                                      submitting={hrExecDeferSubmitting === item.id}
                                      onSubmit={(reason) => void submitHrExecDecision(item.id, "recall", "rejected", reason)}
                                      onCancel={() => setHrExecDeferExpandedId(null)} />
                                  )}
                                </div>
                              )}
                            </div>
                          )
                        })
                      )}
                    </div>
                  )}
                </>
              )
            })()}
          </div>}

          {/* HR Approval Queue Table */}
          {(isHrApprover || isAdmin) && activeTab === "hr-approval-queue" && <div>
            <div className="mb-4 flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-amber-900">HR Approval Queue</p>
                  <p className="mt-1 text-xs text-amber-800">
                    Review forwarded requests and see which HR approver each request is assigned to.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2" role="group" aria-label="HR request view">
                  <Button size="sm" variant={hrApprovalQueueView === "all" ? "default" : "outline"} onClick={() => setHrApprovalQueueView("all")}>
                    All nonregional ({nonRegionalApprovalRows.length})
                  </Button>
                  <Button size="sm" variant={hrApprovalQueueView === "annual" ? "default" : "outline"} onClick={() => setHrApprovalQueueView("annual")}>
                    Annual nonregional ({annualNonregionalApprovalRows.length})
                  </Button>
                </div>
              </div>
              {hrApprovalQueueView === "annual" && (
                <p className="text-xs leading-relaxed text-amber-900">
                  Includes HOD-approved annual requests awaiting HR Leave Office forwarding, plus forwarded and decided requests. Requests not yet forwarded will show as awaiting assignment.
                </p>
              )}
            </div>
            {hrApproverLoading ? (
              <div className="text-center py-8 text-slate-500"><span className="animate-spin inline-block">⏳</span> Loading requests...</div>
            ) : hrApprovalQueueRows.length === 0 ? (
              <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                <ShieldCheck className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                <p className="font-medium">{hrApprovalQueueView === "annual" ? "No nonregional annual requests are in this view" : "No nonregional requests are in this view"}</p>
                <p className="text-xs mt-1">Requests appear here once they enter an HR Leave Office or HR approver stage.</p>
              </div>
            ) : (
              <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 text-left font-semibold text-slate-700">Staff Name</th>
                        <th className="px-4 py-3 text-left font-semibold text-slate-700">Department</th>
                        <th className="px-4 py-3 text-left font-semibold text-slate-700">Assigned HR Approver</th>
                        <th className="px-4 py-3 text-left font-semibold text-slate-700">Leave Type</th>
                        <th className="px-4 py-3 text-left font-semibold text-slate-700">Dates</th>
                        <th className="px-4 py-3 text-center font-semibold text-slate-700">Days</th>
                        <th className="px-4 py-3 text-left font-semibold text-slate-700">Status</th>
                        <th className="px-4 py-3 text-left font-semibold text-slate-700">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {hrApprovalQueueRows.map((req: any) => {
                        const staffName = `${req.user?.first_name || ""} ${req.user?.last_name || ""}`.trim()
                        const deptName = req.user?.departments?.name || "—"
                        const assignedProfile = req.assigned_hr_executive
                        const assignedName = assignedProfile
                          ? fmtName(assignedProfile)
                          : req.hr_approver_name || (req.status === "hod_approved" || req.status === "manager_confirmed"
                              ? "Awaiting HR Leave Office forwarding"
                              : req.hr_approver_id ? "Assigned — profile unavailable" : "Unassigned")
                        const leaveType = req.leave_type_key || "—"
                        const startDate = req.adjusted_start_date || req.preferred_start_date
                        const endDate = req.adjusted_end_date || req.preferred_end_date
                        const days = req.adjusted_days || req.requested_days || "—"
  const statusColor = getStatusColor(req.status)
  const statusLabel = getStatusLabel(req.status, Boolean(req.memo_reference_locked))
                        return (
                          <tr key={req.id} className="border-b border-slate-100 hover:bg-slate-50 transition-colors">
                            <td className="px-4 py-3 font-medium text-slate-900">{staffName}</td>
                            <td className="px-4 py-3 text-slate-700">{deptName}</td>
                            <td className="px-4 py-3 text-slate-700">
                              <span>{assignedName}</span>
                              {assignedProfile?.position && <span className="block text-xs text-slate-500">{assignedProfile.position}</span>}
                            </td>
                            <td className="px-4 py-3 text-slate-700">{leaveTypeLabelShort(leaveType)}</td>
                            <td className="px-4 py-3 text-slate-700 text-xs">{fmtDate(startDate)} to {fmtDate(endDate)}</td>
                            <td className="px-4 py-3 text-center font-semibold text-slate-900">{days}</td>
                            <td className="px-4 py-3">
                              <Badge className={`text-xs border ${statusColor}`}>
                                {statusLabel}
                              </Badge>
                            </td>
                            <td className="px-4 py-3">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() => setHrExpandedId(req.id)}
                              >
                                Review
                              </Button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>}

          {canSeeAllRequests && activeTab === "all-requests" && <div>
            {(isRegionalHr || isAdmin) && (
              <div className="mb-4 inline-flex rounded-lg border border-slate-200 bg-white p-1" role="tablist" aria-label="Request views">
                <Button
                  size="sm"
                  role="tab"
                  aria-selected={allRequestsView === "requests"}
                  variant={allRequestsView === "requests" ? "default" : "ghost"}
                  onClick={() => setAllRequestsView("requests")}
                >
                  All Requests
                </Button>
                <Button
                  size="sm"
                  role="tab"
                  aria-selected={allRequestsView === "yet-to-apply"}
                  variant={allRequestsView === "yet-to-apply" ? "default" : "ghost"}
                  onClick={() => setAllRequestsView("yet-to-apply")}
                >
                  Yet to Apply
                </Button>
              </div>
            )}
            {(isRegionalHr || isAdmin) && allRequestsView === "yet-to-apply" ? (
              isAdmin ? (
                <YetToApplyList
                  scope="admin"
                  title="Staff yet to apply for annual leave"
                  description="All active staff across every location and department who have not submitted an annual leave request for the upcoming leave year. Send a reminder and they will get a pop-up, a sound and a desktop notification."
                />
              ) : (
                <YetToApplyList
                  scope="regional"
                  title="Regional staff yet to apply for annual leave"
                  description="All active staff in your regional office and its districts who have not submitted an annual leave request for the upcoming leave year."
                />
              )
            ) : <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-slate-800">All Leave Requests</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {isAdmin
                          ? adminAllRequestsLoading
                            ? "Loading selected month…"
                            : `${allRequestsTotalItems === 0 ? 0 : Math.min((allRequestsPage - 1) * allRequestsPageSize + 1, allRequestsTotalItems)}�����${Math.min(allRequestsPage * allRequestsPageSize, allRequestsTotalItems)} of ${allRequestsTotalItems} active requests`
                          : `${allRequestsFiltered.length} of ${allRequestsSource.length} ${isRegionalHr ? "regional" : (isHrOffice || isHrApprover || isNationwideAnnualLeaveViewer) ? "nationwide" : "visible"} requests`}
                      </p>
                      {isAdmin && <p className="mt-1 text-xs text-slate-500">Only January loads by default. Select another month, or choose All years to search historical requests.</p>}
                      {isRegionalHr && <p className="mt-1 text-xs text-emerald-800">Annual leave starting next month can be edited here; add the official reference and save to forward, or update a request still awaiting manager approval.</p>}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={allRequestsFiltered.length === 0}
                      onClick={() => {
                        const selectedMonth = ANNUAL_START_MONTH_OPTIONS.find((month) => month.value === allRequestsAnnualMonthFilter)
                        const reportName = selectedMonth ? `Annual Leave Starting ${selectedMonth.label}` : "All Leave Requests"
                        const fileName = selectedMonth
                          ? `annual-leave-starting-${selectedMonth.label.toLowerCase()}`
                          : "all-leave-requests"
                        void downloadLeaveRequestsExcel(allRequestsFiltered, `${fileName}-${new Date().toISOString().slice(0, 10)}.xlsx`, reportName)
                      }}
                    >
                      <Download className="w-3 h-3 mr-1" /> {isAdmin ? "Export page" : "Export Excel"} ({allRequestsFiltered.length})
                    </Button>
                  </div>
                  <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    {isAdmin && (
                      <div className="flex flex-wrap items-center gap-3">
                        <Label htmlFor="all-requests-year-filter" className="text-xs font-medium text-slate-600">Leave year</Label>
                        <Select value={allRequestsYearFilter} onValueChange={(value) => {
                          setAllRequestsYearFilter(value)
                          setAllRequestsAnnualMonthFilter(value === "all" ? "all" : "01")
                          setAllRequestsPage(1)
                        }}>
                          <SelectTrigger id="all-requests-year-filter" className="h-8 w-52"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="active">Upcoming annual year ({annualPlanningYear})</SelectItem>
                            <SelectItem value="all">All leave years</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    <div className="flex gap-1 overflow-x-auto pb-1" role="tablist" aria-label="Filter All Requests by annual leave start month">
                      <Button type="button" size="sm" role="tab" aria-selected={allRequestsAnnualMonthFilter === "all"} variant={allRequestsAnnualMonthFilter === "all" ? "default" : "outline"} className="h-8 shrink-0" onClick={() => { setAllRequestsAnnualMonthFilter("all"); setAllRequestsPage(1) }}>All months</Button>
                      {ANNUAL_START_MONTH_OPTIONS.map((month) => (
                        <Button key={month.value} type="button" size="sm" role="tab" aria-selected={allRequestsAnnualMonthFilter === month.value} variant={allRequestsAnnualMonthFilter === month.value ? "default" : "outline"} className="h-8 shrink-0" disabled={isAdmin && allRequestsYearFilter === "all"} onClick={() => { setAllRequestsAnnualMonthFilter(month.value); setAllRequestsPage(1) }}>{month.label.slice(0, 3)}</Button>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="relative min-w-[220px]">
                      <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
                      <Input
                        value={allRequestsSearch}
                        onChange={(e) => { setAllRequestsSearch(e.target.value); setAllRequestsPage(1) }}
                        className="pl-8 h-9 w-48"
                        placeholder="Search staff, type, status"
                      />
                    </div>
                    <Select value={allRequestsStatusFilter} onValueChange={(value) => { setAllRequestsStatusFilter(value); setAllRequestsPage(1) }}>
                      <SelectTrigger className="h-9 w-44">
                        <SelectValue placeholder="Filter by status" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All statuses</SelectItem>
                        <SelectItem value={isRegionalHr ? "pending_regional_hr_office_review" : "pending_manager_review"}>{isRegionalHr ? "Pending Regional HR Review" : "Pending HOD Review"}</SelectItem>
                        {isRegionalHr && <SelectItem value="pending_regional_manager_approval">Pending Regional Manager Approval</SelectItem>}
                        <SelectItem value="hod_approved">{isRegionalHr ? "Regional HR Review Complete" : "HOD Approved"}</SelectItem>
                        <SelectItem value="manager_confirmed">Manager Confirmed</SelectItem>
                        <SelectItem value="hod_changes_requested">HOD Changes Requested</SelectItem>
                        <SelectItem value="hod_rejected">HOD Rejected</SelectItem>
                        <SelectItem value="hr_office_forwarded">Forwarded to HR Approvers</SelectItem>
                        <SelectItem value="hr_approved">HR Approved</SelectItem>
                        <SelectItem value="hr_rejected">HR Rejected</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={allRequestsLocationFilter} onValueChange={(value) => { setAllRequestsLocationFilter(value); setAllRequestsPage(1) }}>
                      <SelectTrigger className="h-9 w-44"><SelectValue placeholder="All locations" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All locations</SelectItem>
                        {allLeaveLocations.map((loc) => <SelectItem key={loc} value={loc}>{loc}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Select value={allRequestsDeptFilter} onValueChange={(value) => { setAllRequestsDeptFilter(value); setAllRequestsPage(1) }}>
                      <SelectTrigger className="h-9 w-44"><SelectValue placeholder="All departments" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All departments</SelectItem>
                        {allLeaveDepts.map((dept) => <SelectItem key={dept} value={dept}>{dept}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {(allRequestsSearch.trim() || allRequestsStatusFilter !== "all" || allRequestsAnnualMonthFilter !== "01" || allRequestsYearFilter !== "active" || allRequestsLocationFilter !== "all" || allRequestsDeptFilter !== "all") && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-9 text-slate-600"
                        onClick={() => {
                          setAllRequestsSearch("")
                          setAllRequestsStatusFilter("all")
                          setAllRequestsYearFilter("active")
                          setAllRequestsAnnualMonthFilter("01")
                          setAllRequestsLocationFilter("all")
                          setAllRequestsDeptFilter("all")
                          setAllRequestsPage(1)
                        }}
                      >
                        Clear filters
                      </Button>
                    )}
                  </div>
                </div>
              </div>
              {isAdmin && adminAllRequestsError ? (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{adminAllRequestsError instanceof Error ? adminAllRequestsError.message : "Unable to load the selected leave requests."}</div>
              ) : isAdmin && adminAllRequestsLoading && allRequestsFiltered.length === 0 ? (
                <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-12 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading selected leave requests…</div>
              ) : allRequestsFiltered.length === 0 ? (
                <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-slate-200">
                  <LayoutList className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                  <p className="font-medium">
                    {allRequestsSearch.trim() || allRequestsStatusFilter !== "all"
                      ? "No requests match these filters."
                      : allRequestsAnnualMonthFilter !== "all"
                        ? `No annual leave starts in ${ANNUAL_START_MONTH_OPTIONS.find((month) => month.value === allRequestsAnnualMonthFilter)?.label || "this month"}.`
                        : "No leave requests found"}
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {paginatedAllRequests.map((req: any) => {
                    const requestStatus = String(req.status || "").toLowerCase().replace(/[\s-]+/g, "_")
                    const requestStage = String(req.workflow_stage || "").toLowerCase().replace(/[\s-]+/g, "_")
                    const effectiveStart = String(req.adjusted_start_date || req.preferred_start_date || "")
                    const isRegionalAnnual = String(req.workflow_route || "").toLowerCase() === "regional"
                      && ["annual", "annual_leave"].includes(String(req.leave_type_key || "").toLowerCase())
                    const isRegionalHrReviewStage = ["pending_regional_hr_review", "pending_regional_hr_office_review", "regional_changes_requested"].includes(requestStatus)
                      || ["pending_regional_hr_review", "pending_regional_hr_office_review", "regional_hr_review"].includes(requestStage)
                    const isForwardedToRegionalManager = isRegionalManagerForwardedRequest(req)
                    const canEditRegionalAnnual = isRegionalHr
                      && isRegionalAnnual
                      && isInUpcomingLeaveMonth(effectiveStart)
                      && !isRegionalManagerApprovalFinalized(req)
                      && (isRegionalHrReviewStage || isForwardedToRegionalManager)
                    const isEditingRegionalAnnual = regionalForwardedEditingId === String(req.id)
                    const canCorrectRegionalReference = isRegionalHr && isRegionalAnnual && isForwardedToRegionalManager && !isRegionalManagerApprovalFinalized(req)
                    const isEditingRegionalReference = regionalReferenceEditingId === String(req.id)
                    const finalizedRequest = ["approved", "hr_approved", "regional_manager_approved", "md_approved"].includes(requestStatus)
                      || Boolean(req.hr_approved_at || req.regional_manager_approved_at)
                    const canAdminRemoveRequest = isAdmin && !req.is_archived && !finalizedRequest
                    return (
                    <Card key={req.id} className="border-slate-200 hover:shadow-sm transition-shadow">
                      <CardContent className="p-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <p className="font-semibold text-slate-800">
                              {[req?.user?.first_name, req?.user?.last_name].filter(Boolean).join(" ") || "Staff"}
                              {req?.user?.employee_id && (
                                <span className="ml-2 text-xs text-slate-500 font-normal">#{req.user.employee_id}</span>
                              )}
                            </p>
                            <p className="text-xs text-slate-500">
                              {String(req?.leave_type_key || "").replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())}
                              {" · "}{req?.adjusted_start_date || req?.preferred_start_date} — {req?.adjusted_end_date || req?.preferred_end_date}
                              {" · "}{req?.adjusted_days || req?.requested_days || "—"} day(s)
                            </p>
                            {req?.user?.departments?.name && (
                              <p className="text-xs text-slate-400">{req.user.departments.name}</p>
                            )}
                            {isRegionalAnnual && (
                              <p className="text-xs text-slate-400">Regional HR reference: {getSavedRegionalReference(req) || "Not recorded"}</p>
                            )}
                          </div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge className={`text-xs ${getStatusColor(String(req?.status || ""))}`}>
                              {getStatusLabel(String(req?.status || ""), Boolean(req?.memo_reference_locked))}
                            </Badge>
                            {canAdminRemoveRequest && (
                              <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => { setAdminDeleteRequest(req); setAdminDeleteReason("") }}>
                                <Trash2 className="mr-1 h-3 w-3" /> Delete request
                              </Button>
                            )}
                            {canEditRegionalAnnual && (
                              <Button
                                size="sm"
                                variant="outline"
                                aria-expanded={isEditingRegionalAnnual}
                                disabled={officeSubmitting === req.id}
                                onClick={() => {
                                  if (isEditingRegionalAnnual) {
                                    setRegionalForwardedEditingId(null)
                                    return
                                  }
                                  setRegionalReferenceEditingId(null)
                                  setRegionalForwardedEditingId(String(req.id))
                                  setOfficeAdjStart((current) => ({ ...current, [req.id]: String(req.adjusted_start_date || req.preferred_start_date || "") }))
                                  setOfficeAdjEnd((current) => ({ ...current, [req.id]: String(req.adjusted_end_date || req.preferred_end_date || "") }))
                                  setOfficeRefNumber((current) => ({ ...current, [req.id]: getSavedRegionalReference(req) }))
                                  setOfficeReason((current) => ({ ...current, [req.id]: "" }))
                                }}
                              >
                                <Pencil className="mr-1 h-3 w-3" />
                                {isEditingRegionalAnnual ? "Cancel edit" : isForwardedToRegionalManager ? "Edit before approval" : "Edit & prepare for manager"}
                              </Button>
                            )}
                            {canCorrectRegionalReference && (
                              <Button
                                size="sm"
                                variant="outline"
                                aria-expanded={isEditingRegionalReference}
                                disabled={officeSubmitting === req.id}
                                onClick={() => {
                                  if (isEditingRegionalReference) {
                                    setRegionalReferenceEditingId(null)
                                    return
                                  }
                                  setRegionalForwardedEditingId(null)
                                  setRegionalReferenceEditingId(String(req.id))
                                  setRegionalReferenceValue(getSavedRegionalReference(req))
                                  setRegionalReferenceReason("")
                                }}
                              >
                                <Pencil className="mr-1 h-3 w-3" />
                                {isEditingRegionalReference ? "Cancel correction" : "Correct reference"}
                              </Button>
                            )}
                            {String(req?.status || "") === "hr_approved" && req?.memo_token && (
                              <Button
                                size="sm" variant="outline"
                                onClick={() => openMemo(req.id, req.memo_token)}
                                className="h-7 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50">
                                <Download className="w-3 h-3 mr-1" /> Memo
                              </Button>
                            )}
                            {isDistrictOfficer && (
                              <Button size="sm" variant="outline" className="h-7 text-xs border-blue-300 text-blue-700 hover:bg-blue-50" onClick={() => { setDistrictDateEditing(req.id); setDistrictStart((p) => ({ ...p, [req.id]: req.preferred_start_date || "" })); setDistrictEnd((p) => ({ ...p, [req.id]: req.preferred_end_date || "" })) }}>
                                <Pencil className="w-3 h-3 mr-1" /> Adjust dates
                              </Button>
                            )}
                            {isHrOffice && String(req?.status || "").toLowerCase() === "hr_office_forwarded" && !req?.hr_approved_at && !req?.memo_reference_locked && !req?.memo_reference && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs border-blue-300 text-blue-700 hover:bg-blue-50"
                                onClick={() => {
                                  // HR Leave Office edits use the adjustment workflow, not the staff application form.
                                  setOfficeAdjStart((current) => ({ ...current, [req.id]: req.preferred_start_date || "" }))
                                  setOfficeAdjEnd((current) => ({ ...current, [req.id]: req.preferred_end_date || "" }))
                                  setOfficeHolidayDays((current) => ({ ...current, [req.id]: String(req.public_holiday_days_deducted || 0) }))
                                  setOfficePriorDays((current) => ({ ...current, [req.id]: String(req.prior_leave_days_deducted || 0) }))
                                  setOfficeTravelDays((current) => ({ ...current, [req.id]: String(req.travelling_days_added || 0) }))
                                  setOfficeOutstandingDays((current) => ({ ...current, [req.id]: String(req.outstanding_leave_days_added || 0) }))
                                  setOfficeReason((current) => ({ ...current, [req.id]: req.adjustment_reason || req.reason || "" }))
                                  setOfficeExpanded(req.id)
                                  setHrOfficeTab("operations")
                                  setActiveTab("hr-office")
                                }}
                              >
                                <Pencil className="w-3 h-3 mr-1" /> Edit
                              </Button>
                            )}
                          </div>
                        </div>
                        {isDistrictOfficer && districtDateEditing === req.id && (
                          <div className="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-blue-100 bg-blue-50/50 p-3">
                            <div><Label className="text-xs">Start date</Label><Input type="date" className="h-8 w-40 bg-white" value={districtStart[req.id] || ""} onChange={(e) => setDistrictStart((p) => ({ ...p, [req.id]: e.target.value }))} /></div>
                            <div><Label className="text-xs">End date</Label><Input type="date" className="h-8 w-40 bg-white" value={districtEnd[req.id] || ""} onChange={(e) => setDistrictEnd((p) => ({ ...p, [req.id]: e.target.value }))} /></div>
                            <div className="min-w-64 flex-1"><Label className="text-xs">Reason for change <span className="text-red-600">*</span></Label><Textarea className="min-h-8 bg-white" placeholder="Explain why the dates are changing" value={districtReason[req.id] || ""} onChange={(e) => setDistrictReason((p) => ({ ...p, [req.id]: e.target.value }))} /></div>
                            <Button size="sm" className="h-8" disabled={districtSaving === req.id} onClick={() => saveDistrictDates(req.id)}>{districtSaving === req.id ? "Saving…" : "Save dates"}</Button>
                            <Button size="sm" variant="ghost" className="h-8" onClick={() => setDistrictDateEditing(null)}>Cancel</Button>
                          </div>
                        )}
                        {canEditRegionalAnnual && isEditingRegionalAnnual && (
                          <div className="mt-3 space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/50 p-4">
                            <p className="text-xs text-emerald-950">
                              {isForwardedToRegionalManager
                                ? "This request is still awaiting Regional Manager approval. Save updated dates and the official reference here; it stays in the manager queue."
                                : "This request starts next month and is still with Regional HR. Save the adjusted dates and reference to forward it to the Regional Manager."}
                            </p>
                            <div className="grid gap-3 sm:grid-cols-2">
                              <div className="space-y-1">
                                <Label htmlFor={`all-requests-start-${req.id}`}>Adjusted start date</Label>
                                <Input id={`all-requests-start-${req.id}`} type="date" value={officeAdjStart[req.id] || ""} onChange={(event) => setOfficeAdjStart((current) => ({ ...current, [req.id]: event.target.value }))} />
                              </div>
                              <div className="space-y-1">
                                <Label htmlFor={`all-requests-end-${req.id}`}>Adjusted end date</Label>
                                <Input id={`all-requests-end-${req.id}`} type="date" value={officeAdjEnd[req.id] || ""} onChange={(event) => setOfficeAdjEnd((current) => ({ ...current, [req.id]: event.target.value }))} />
                              </div>
                              <div className="space-y-1 sm:col-span-2">
                                <Label htmlFor={`all-requests-reference-${req.id}`}>Official Regional HR reference</Label>
                                <Input id={`all-requests-reference-${req.id}`} value={officeRefNumber[req.id] || ""} onChange={(event) => setOfficeRefNumber((current) => ({ ...current, [req.id]: event.target.value }))} placeholder="Enter the official memo reference" />
                              </div>
                              <div className="space-y-1 sm:col-span-2">
                                <Label htmlFor={`all-requests-adjustment-reason-${req.id}`}>Reason for adjustment <span className="text-red-600">*</span></Label>
                                <Textarea id={`all-requests-adjustment-reason-${req.id}`} rows={2} value={officeReason[req.id] || ""} onChange={(event) => setOfficeReason((current) => ({ ...current, [req.id]: event.target.value }))} placeholder="Explain the date or reference update" />
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" disabled={officeSubmitting === req.id} onClick={() => saveAndForwardRegionalAnnualFromAllRequests(String(req.id))}>
                                {officeSubmitting === req.id ? "Saving…" : isForwardedToRegionalManager ? "Save dates & reference" : "Save & forward to Regional Manager"}
                              </Button>
                              <Button size="sm" variant="outline" disabled={officeSubmitting === req.id} onClick={() => setRegionalForwardedEditingId(null)}>Cancel</Button>
                            </div>
                          </div>
                        )}
                        {canCorrectRegionalReference && isEditingRegionalReference && (
                          <div className="mt-3 grid gap-3 rounded-lg border border-amber-200 bg-amber-50/50 p-4">
                            <p className="text-xs text-amber-950">This updates the shared Regional HR reference without changing the approved dates. The correction is recorded and the manager and staff member are notified.</p>
                            <div className="space-y-1">
                              <Label htmlFor={`all-requests-correct-reference-${req.id}`}>Official Regional HR reference</Label>
                              <Input id={`all-requests-correct-reference-${req.id}`} value={regionalReferenceValue} onChange={(event) => setRegionalReferenceValue(event.target.value)} maxLength={200} placeholder="Enter the corrected memo reference" />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor={`all-requests-correct-reference-reason-${req.id}`}>Correction reason <span className="text-red-600">*</span></Label>
                              <Textarea id={`all-requests-correct-reference-reason-${req.id}`} value={regionalReferenceReason} onChange={(event) => setRegionalReferenceReason(event.target.value)} maxLength={1000} rows={2} placeholder="Explain why this reference is being corrected" />
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" disabled={officeSubmitting === req.id || !getSavedRegionalReference({ memo_reference: regionalReferenceValue }) || regionalReferenceReason.trim().length < 5} onClick={() => void saveForwardedRegionalReference(String(req.id))}>
                                {officeSubmitting === req.id ? "Saving…" : "Save reference correction"}
                              </Button>
                              <Button size="sm" variant="outline" disabled={officeSubmitting === req.id} onClick={() => setRegionalReferenceEditingId(null)}>Cancel</Button>
                            </div>
                          </div>
                        )}
                        <div className="flex flex-wrap gap-x-6 gap-y-1 mt-2">
                          <p className="text-xs text-slate-400">
                            <span className="font-medium text-slate-500">Submitted:</span>{" "}
                            {req?.submitted_at || req?.created_at
                              ? fmtDate(req?.submitted_at || req?.created_at)
                              : "—"}
                          </p>
                          {Array.isArray(req?.hod_reviewers) && req.hod_reviewers.length > 0 && (
                            <p className="text-xs text-slate-400">
                              <span className="font-medium text-slate-500">Assigned HOD{req.hod_reviewers.length > 1 ? "s" : ""}:</span>{" "}
                              {req.hod_reviewers.join(", ")}
                            </p>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                    )
                  })}
                </div>
              )}
              {allRequestsFiltered.length > 0 && allRequestsTotalPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <p className="text-xs text-slate-500">Page {allRequestsPage} of {allRequestsTotalPages} · Showing {(allRequestsPage - 1) * allRequestsPageSize + 1}–{Math.min(allRequestsPage * allRequestsPageSize, allRequestsTotalItems)} of {allRequestsTotalItems}</p>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => setAllRequestsPage((page) => Math.max(1, page - 1))} disabled={allRequestsPage === 1}>
                      <ChevronLeft className="mr-1 h-4 w-4" /> Previous
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setAllRequestsPage((page) => Math.min(allRequestsTotalPages, page + 1))} disabled={allRequestsPage === allRequestsTotalPages}>
                      Next <ChevronRight className="ml-1 h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}
              <Dialog
                open={Boolean(adminDeleteRequest)}
                onOpenChange={(open) => {
                  if (!open && !adminDeleteSubmitting) {
                    setAdminDeleteRequest(null)
                    setAdminDeleteReason("")
                  }
                }}
              >
                <DialogContent className="sm:max-w-lg">
                  <DialogHeader>
                    <DialogTitle>Delete this pending leave request?</DialogTitle>
                    <DialogDescription>
                      This removes the request from active records and lets the staff member submit a replacement. The request remains in the audit archive. Finalized requests and requests with balance or payment records are protected.
                    </DialogDescription>
                  </DialogHeader>
                  {adminDeleteRequest && (
                    <div className="space-y-3">
                      <div className="rounded-md bg-muted/60 p-3 text-sm">
                        <p className="font-medium">{fmtName(adminDeleteRequest.user) || "Staff"}</p>
                        <p className="text-xs text-muted-foreground">{adminDeleteRequest.user?.employee_id || "No employee ID"} · {fmtDate(adminDeleteRequest.adjusted_start_date || adminDeleteRequest.preferred_start_date)}</p>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="admin-leave-delete-reason">Reason for removal</Label>
                        <Textarea id="admin-leave-delete-reason" rows={3} maxLength={1000} value={adminDeleteReason} onChange={(event) => setAdminDeleteReason(event.target.value)} placeholder="Explain why this pending request must be removed" />
                        <p className="text-xs text-muted-foreground">At least 10 characters; saved to the archive audit log.</p>
                      </div>
                    </div>
                  )}
                  <DialogFooter>
                    <Button variant="outline" disabled={adminDeleteSubmitting} onClick={() => setAdminDeleteRequest(null)}>Cancel</Button>
                    <Button variant="destructive" disabled={adminDeleteSubmitting || adminDeleteReason.trim().length < 10} onClick={() => void submitAdminDeleteRequest()}>
                      {adminDeleteSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
                      {adminDeleteSubmitting ? "Deleting…" : "Delete request"}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </div>}
          </div>}
        </div>

      )}

    </div>
  )
}
