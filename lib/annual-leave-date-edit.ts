export function normalizeRoleKey(role: string | null | undefined): string {
  return String(role || "").toLowerCase().trim().replace(/[-\s]+/g, "_")
}

const REGIONAL_HR_ROLES = [
  "regional_hr",
  "regional_hr_head",
  "regional_hr_office",
  "regional_hr_officer",
  "regional_hr_leave_office",
  "regional_leave_office",
]

export function isRegionalHrRole(role: string | null | undefined): boolean {
  return REGIONAL_HR_ROLES.includes(normalizeRoleKey(role))
}

const NON_REGIONAL_HR_LEAVE_OFFICE_ROLES = ["hr_leave_office", "leave_loan_officer", "hr_office"]

export function isNonRegionalHrLeaveOfficeRole(role: string | null | undefined): boolean {
  return NON_REGIONAL_HR_LEAVE_OFFICE_ROLES.includes(normalizeRoleKey(role))
}

/** Non-regional annual leave: HR Leave Office may change dates until HR Executive approves. */
export const HR_OFFICE_DATE_EDIT_STATUSES: string[] = [
  "hod_approved",
  "hod_changes_requested",
  "pending_hr_leave_processing",
  "manager_confirmed",
  "hr_office_forwarded",
  "hr_rejected",
]

/** Regional annual leave: Regional HR may change dates until the Regional Manager approves. */
export const REGIONAL_DATE_EDIT_STATUSES: string[] = [
  "pending_regional_hr_review",
  "pending_regional_hr_office_review",
  "regional_hr_approved",
  "regional_changes_requested",
  "pending_regional_manager_approval",
]
