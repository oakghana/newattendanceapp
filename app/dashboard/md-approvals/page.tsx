import { createAdminClient, createClient, getAuthenticatedUser } from "@/lib/supabase/server"
import { redirect } from "next/navigation"
import { MdApprovalsClient } from "./md-approvals-client"
import { MdManagerLeaveApprovals, type ManagerLeaveApprovalRequest } from "@/components/leave/md-manager-leave-approvals"
import { isManagerLeaveCategory } from "@/lib/leave-memo-access"

export default async function MdApprovalsPage() {
  const supabase = await createClient()
  const { user } = await getAuthenticatedUser(supabase)

  if (!user) redirect("/auth/login")

  const { data: profile, error: profileError } = await supabase
    .from("user_profiles")
    .select("id, role, first_name, last_name, profile_image_url, md_signature_url, departments(name)")
    .eq("id", user.id)
    .maybeSingle()

  if (profileError) console.error("[v0] MD Approvals Page - Profile fetch error:", profileError)
  if (!profile) redirect("/auth/login")

  const normalizedRole = String(profile.role || "").toLowerCase().trim().replace(/[\s-]+/g, "_")
  if (!['admin', 'administrator', 'managing_director'].includes(normalizedRole)) redirect("/dashboard/attendance")

  const admin = await createAdminClient()
  const { data: pendingManagerLeaveRows, error: managerLeaveError } = await admin
    .from("leave_plan_requests")
    .select("id, user_id, status, workflow_stage, workflow_route, leave_type_key, staff_category, preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date, requested_days, adjusted_days, original_requested_days, entitlement_days, leave_year_period, hr_approved_at, hr_approver_id, hr_approver_name, hr_office_reviewer_name, hr_signature_data_url, hr_signature_text, hr_signature_mode, reason, adjustment_reason, hr_approval_note, manager_recommendation, memo_reference, memo_subject, memo_body, memo_draft_subject, memo_draft_body, memo_draft_cc, memo_token, memo_generated_at, outstanding_leave_days_added, travelling_days_added, prior_leave_days_deducted, holiday_days_deducted, adjustment_breakdown, created_at, submitted_at")
    .in("status", ["hr_approved", "approved", "regional_manager_approved"])
    .eq("is_archived", false)
    .order("hr_approved_at", { ascending: true })
    .limit(200)

  if (managerLeaveError) console.error("[v0] MD Approvals Page - Manager leave queue error:", managerLeaveError)
  const managerLeaveUserIds = [...new Set((pendingManagerLeaveRows || []).map((row: any) => row.user_id).filter(Boolean))]
  const { data: managerLeaveProfiles } = managerLeaveUserIds.length
    ? await admin
        .from("user_profiles")
        .select("id, first_name, last_name, employee_id, position, department_id, staff_category, hire_date, date_of_appointment, years_of_service, departments(name, code)")
        .in("id", managerLeaveUserIds)
    : { data: [] as any[] }
  const managerLeaveProfileMap = new Map((managerLeaveProfiles || []).map((row: any) => [row.id, row]))
  const managerCategoryLeaveRows = (pendingManagerLeaveRows || []).filter((row: any) => {
    const staff = managerLeaveProfileMap.get(row.user_id) as any
    return isManagerLeaveCategory(row.staff_category || staff?.staff_category, staff?.position)
  })
  const managerLeaveApproverIds = [...new Set(managerCategoryLeaveRows.map((row: any) => row.hr_approver_id).filter(Boolean))]
  const { data: managerLeaveApproverProfiles } = managerLeaveApproverIds.length
    ? await admin
        .from("user_profiles")
        .select("id, first_name, last_name, position, signature_data_url, signature_mode")
        .in("id", managerLeaveApproverIds)
    : { data: [] as any[] }
  const managerLeaveApproverProfileMap = new Map((managerLeaveApproverProfiles || []).map((row: any) => [row.id, row]))
  const managerLeaveRequests: ManagerLeaveApprovalRequest[] = managerCategoryLeaveRows
    .filter((row: any) => String(row.workflow_stage || "") !== "md_approved")
    .map((row: any) => {
      const staff = managerLeaveProfileMap.get(row.user_id) as any
      const approver = managerLeaveApproverProfileMap.get(row.hr_approver_id) as any
      const department = Array.isArray(staff?.departments) ? staff.departments[0] : staff?.departments
      return {
        ...row,
        hr_approver_name: row.hr_approver_name || [approver?.first_name, approver?.last_name].filter(Boolean).join(" ") || null,
        hr_approver_position: approver?.position || null,
        hr_approver_signature_data_url: approver?.signature_data_url || null,
        user: staff ? {
          id: staff.id,
          first_name: staff.first_name || null,
          last_name: staff.last_name || null,
          employee_id: staff.employee_id || null,
          position: staff.position || null,
          department_name: department?.name || null,
          staff_category: staff.staff_category || null,
          hire_date: staff.hire_date || null,
          date_of_appointment: staff.date_of_appointment || null,
          years_of_service: staff.years_of_service ?? null,
          departments: { id: staff.department_id || "", name: department?.name || null, code: department?.code || null },
        } : null,
      }
    })
    .filter((row) => isManagerLeaveCategory(row.staff_category || row.user?.staff_category, row.user?.position))

  return (
    <div className="flex flex-col gap-6">
      <MdManagerLeaveApprovals requests={managerLeaveRequests} />
      <MdApprovalsClient profile={profile} />
    </div>
  )
}
