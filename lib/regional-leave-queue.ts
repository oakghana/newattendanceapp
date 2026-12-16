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
