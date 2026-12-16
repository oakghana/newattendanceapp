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

export function isRegionalAnnualReadyForApproval(row: any): boolean {
  const request = requestFromReview(row)
  const leaveType = String(request?.leave_type_key || "").toLowerCase()
  const isWaitingForManager = normalizeStatus(request?.status) === "pending_regional_manager_approval"
    || normalizeStatus(request?.workflow_stage) === "pending_regional_manager_approval"
  const decision = normalizeStatus(request?.hod_decision)
  const reviewerDecision = normalizeStatus(row?.decision)

  return ANNUAL_LEAVE_TYPES.has(leaveType)
    && isWaitingForManager
    && !ACTIONED_DECISIONS.has(decision)
    && (!reviewerDecision || reviewerDecision === "pending")
}
