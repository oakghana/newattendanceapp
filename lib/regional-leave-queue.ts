const ANNUAL_LEAVE_TYPES = new Set(["annual", "annual_leave"])
const ACTIONED_DECISIONS = new Set(["approved", "rejected", "changes_requested"])
const FORWARDED_STATUSES = new Set([
  "pending_regional_manager_approval",
  "approved",
  "regional_manager_approved",
  "regional_rejected",
  "manager_rejected",
  "hod_changes_requested",
  "hod_rejected",
])

function normalizeStatus(value: unknown): string {
  return String(value || "").toLowerCase().trim().replace(/[-\s]+/g, "_")
}

export function getSavedRegionalReference(row: any): string {
  const request = requestFromReview(row)
  const placeholders = /^(?:n\/?a|not[\s-]?recorded|none|pending|awaiting(?:\s+.*)?|[-–—]+)$/i
  return [request?.memo_reference, request?.reference_number]
    .map((value) => String(value || "").trim())
    .find((value) => Boolean(value) && !placeholders.test(value)) || ""
}

function requestFromReview(row: any): any {
  return row?.leave_plan_request || row
}

export function isRegionalManagerForwardedRequest(row: any, routeHint?: string | null): boolean {
  const request = requestFromReview(row)
  const route = String(request?.workflow_route || routeHint || "").toLowerCase()
  return route === "regional" && (
    FORWARDED_STATUSES.has(normalizeStatus(request?.status))
    || normalizeStatus(request?.workflow_stage) === "pending_regional_manager_approval"
    || Boolean(request?.regional_manager_approved_at)
  )
}

function parseLocalIsoDate(value: unknown): Date | null {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[3])) return null
  return date
}

function shiftCalendarMonths(date: Date, months: number): Date {
  const firstOfTargetMonth = new Date(date.getFullYear(), date.getMonth() + months, 1)
  const lastDay = new Date(firstOfTargetMonth.getFullYear(), firstOfTargetMonth.getMonth() + 1, 0).getDate()
  return new Date(firstOfTargetMonth.getFullYear(), firstOfTargetMonth.getMonth(), Math.min(date.getDate(), lastDay))
}

function toLocalIsoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

function regionalRequestStartDate(request: any): string {
  return String(request?.adjusted_start_date || request?.preferred_start_date || request?.start_date || "")
}

function regionalRequestEndDate(request: any): string {
  return String(request?.adjusted_end_date || request?.preferred_end_date || request?.end_date || "")
}

function regionalManagerEffectiveStartDate(request: any): string {
  const requestStart = regionalRequestStartDate(request)
  const requestEnd = regionalRequestEndDate(request)
  const memoTable = request?.adjustment_breakdown?.regional_manager_memo_table
  const memoSourceMatches = memoTable
    && String(memoTable.source_start_date || "") === requestStart
    && String(memoTable.source_end_date || "") === requestEnd
  return memoSourceMatches && parseLocalIsoDate(memoTable.start_date)
    ? String(memoTable.start_date)
    : requestStart
}

export function isRegionalManagerMemoTableSourceCurrent(row: any): boolean {
  const request = requestFromReview(row)
  const memoTable = request?.adjustment_breakdown?.regional_manager_memo_table
  if (!memoTable) return true
  return String(memoTable.source_start_date || "") === regionalRequestStartDate(request)
    && String(memoTable.source_end_date || "") === regionalRequestEndDate(request)
}

export function getRegionalManagerApprovalOpensOn(row: any): string | null {
  const request = requestFromReview(row)
  const leaveType = String(request?.leave_type_key || request?.leave_type || "").toLowerCase()
  if (String(request?.workflow_route || "").toLowerCase() !== "regional" || !ANNUAL_LEAVE_TYPES.has(leaveType)) return null
  const startDate = parseLocalIsoDate(regionalManagerEffectiveStartDate(request))
  return startDate ? toLocalIsoDate(shiftCalendarMonths(startDate, -2)) : null
}

export function isRegionalManagerApprovalWindowOpen(row: any, now: Date = new Date()): boolean {
  const request = requestFromReview(row)
  const leaveType = String(request?.leave_type_key || request?.leave_type || "").toLowerCase()
  if (String(request?.workflow_route || "").toLowerCase() !== "regional" || !ANNUAL_LEAVE_TYPES.has(leaveType)) return false
  const startDate = parseLocalIsoDate(regionalManagerEffectiveStartDate(request))
  if (!startDate) return false

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const latestApprovalDate = shiftCalendarMonths(today, 2)
  return startDate.getTime() >= today.getTime() && startDate.getTime() <= latestApprovalDate.getTime()
}

export function isRegionalManagerApprovalFinalized(row: any): boolean {
  const request = requestFromReview(row)
  const status = normalizeStatus(request?.status)
  return ["approved", "regional_manager_approved"].includes(status)
    || Boolean(request?.regional_manager_approved_at)
}

export function isRegionalManagerApprovalStageOpen(row: any): boolean {
  const request = requestFromReview(row)
  const status = normalizeStatus(request?.status)
  const workflowStage = normalizeStatus(request?.workflow_stage)
  const decision = normalizeStatus(request?.hod_decision)
  return (status === "pending_regional_manager_approval" || workflowStage === "pending_regional_manager_approval")
    && !ACTIONED_DECISIONS.has(decision)
}

export function isRegionalAnnualManagerStageReview(row: any): boolean {
  const request = requestFromReview(row)
  const leaveType = String(request?.leave_type_key || "").toLowerCase()
  return String(request?.workflow_route || "").toLowerCase() === "regional"
    && ANNUAL_LEAVE_TYPES.has(leaveType)
    && isRegionalManagerApprovalStageOpen(request)
}

export function isRegionalAnnualMissingReferenceReview(row: any): boolean {
  const request = requestFromReview(row)
  const leaveType = String(request?.leave_type_key || "").toLowerCase()
  return String(request?.workflow_route || "").toLowerCase() === "regional"
    && ANNUAL_LEAVE_TYPES.has(leaveType)
    && isRegionalManagerForwardedRequest(request)
    && !isRegionalManagerApprovalFinalized(request)
    && !getSavedRegionalReference(request)
}

export function isRegionalAnnualAwaitingHrReference(row: any): boolean {
  const request = requestFromReview(row)
  const status = normalizeStatus(request?.status)
  const stage = normalizeStatus(request?.workflow_stage)
  const leaveType = String(request?.leave_type_key || "").toLowerCase()
  const regionalHrStage = new Set([
    "pending_regional_hr_review",
    "pending_regional_hr_office_review",
    "regional_hr_office_review",
  ])
  const regionalHrWorkflowStage = new Set([
    "regional_hr_review",
    "pending_regional_hr_review",
    "pending_regional_hr_office_review",
    "regional_hr_office_review",
  ])

  return String(request?.workflow_route || "").toLowerCase() === "regional"
    && ANNUAL_LEAVE_TYPES.has(leaveType)
    && request?.is_archived !== true
    && !isRegionalManagerApprovalFinalized(request)
    && !getSavedRegionalReference(request)
    && (regionalHrStage.has(status) || regionalHrWorkflowStage.has(stage))
}

export function isRegionalAnnualReadyForApproval(row: any): boolean {
  const reviewerDecision = normalizeStatus(row?.decision)

  return isRegionalAnnualManagerStageReview(row)
    && Boolean(getSavedRegionalReference(row))
    && (!reviewerDecision || reviewerDecision === "pending")
}

export function isRegionalAnnualApprovedReview(row: any): boolean {
  const request = requestFromReview(row)
  const leaveType = String(request?.leave_type_key || "").toLowerCase()
  const status = normalizeStatus(request?.status)
  const reviewerDecision = normalizeStatus(row?.decision)
  const hasRegionalManagerApproval = Boolean(request?.regional_manager_approved_at)
    || Boolean(request?.regional_manager_id)
    || reviewerDecision === "approved"

  return String(request?.workflow_route || "").toLowerCase() === "regional"
    && ANNUAL_LEAVE_TYPES.has(leaveType)
    && ["approved", "regional_manager_approved"].includes(status)
    && hasRegionalManagerApproval
}
