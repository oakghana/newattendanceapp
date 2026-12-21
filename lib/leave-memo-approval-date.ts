export interface LeaveMemoApprovalDateInput {
  workflowRoute?: string | null
  workflowStage?: string | null
  regionalManagerApprovedAt?: string | null
  managingDirectorApprovedAt?: string | null
  hrApprovedAt?: string | null
  createdAt?: string | null
}

export function resolveLeaveMemoApprovalDate(input: LeaveMemoApprovalDateInput): string {
  const route = String(input.workflowRoute || "").trim().toLowerCase()
  const stage = String(input.workflowStage || "").trim().toLowerCase()
  const regionalManagerApproval = String(input.regionalManagerApprovedAt || "").trim()
  const managingDirectorApproval = String(input.managingDirectorApprovedAt || "").trim()
  const hrApproval = String(input.hrApprovedAt || "").trim()
  const createdAt = String(input.createdAt || "").trim()

  if (stage === "md_approved" && managingDirectorApproval) return managingDirectorApproval
  if (["regional", "regional_hr"].includes(route) && regionalManagerApproval) return regionalManagerApproval
  return hrApproval || regionalManagerApproval || managingDirectorApproval || createdAt
}
