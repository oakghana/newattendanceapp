import { isFdExemptLoanType } from "@/lib/loan-workflow"

const FD_REJECTED_STATUSES = ["rejected_fd", "fd_rejected"]

/**
 * Loans rejected for a poor FD score. These carry a rejection memo for the staff member.
 * FD-exempt loan types (funeral, insurance, repair) are never rejected on FD, so they are excluded.
 */
export function isFdRejectionMemoRow(row: {
  status?: string | null
  loan_type_key?: string | null
  loan_type_label?: string | null
}): boolean {
  return FD_REJECTED_STATUSES.includes(String(row.status || "")) && !isFdExemptLoanType(row.loan_type_key, row.loan_type_label)
}
