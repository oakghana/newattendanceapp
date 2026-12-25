import { NextRequest, NextResponse } from "next/server"
import { notifyLeaveHodApproved, notifyLeaveHodDecision } from "@/lib/workflow-emails"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { calculateRequestedDays, summarizeManagerReviewStatus, type LeavePlanReviewDecision } from "@/lib/leave-planning"
import { calculateAnnualLeaveMemoBreakdown, countPublicHolidayDaysInRange, extractAlreadyEnjoyedDays } from "@/lib/annual-leave-calculator"
import { resolveEntitlementFromProfile } from "@/lib/annual-leave-entitlement"
import { hasReviewerActedOnLeaveStage, isAnnualLeave, canNonRegionalPipelineAct, canRegionalPipelineAct, isHodExemptRole, isSelfLeaveWorkflowRoute, isAccountsExecutiveDepartmentHead, isExcludedLocation } from "@/lib/hr-workflow"
import { isManagerLeaveCategory } from "@/lib/leave-memo-access"
import { findRegionalManagerReviewersForStaff, isRegionalManagerScopeMatch, resolveOwnedLocationIdsForRegionalManager, resolveOwnedLocationIdsForRegionalOffice } from "@/lib/regional-manager-scope"
import { getSavedRegionalReference, isRegionalManagerApprovalStageOpen, isRegionalManagerApprovalWindowOpen, isRegionalManagerMemoTableSourceCurrent } from "@/lib/regional-leave-queue"
import { validateMemoThrough } from "@/lib/leave-memo-through"
import { resolveRegionalManagerSignature } from "@/lib/regional-manager-signature"

function isSchemaIssue(error: any) {
  const code = error?.code || ""
  const message = String(error?.message || "").toLowerCase()
  return code === "PGRST205" || code === "PGRST108" || code === "42P01" || code === "42703" || message.includes("does not exist")
}

function schemaIssueResponse(error?: any) {
  const code = error?.code || "unknown"
  const message = String(error?.message || "Database schema error")
  return NextResponse.json(
    {
      error: `Leave approval database error (${code}): ${message}`,
      databaseCode: code,
      needsMigration: false,
      needsSchemaCacheRefresh: true,
    },
    { status: 503 },
  )
}

// Roles that act as HOD for non-regional leave. Staff are linked to these
// approvers through loan_hod_linkages, which is the scope check for them.
const HOD_REVIEWER_ROLES = ["department_head", "hod", "transport_manager", "accounts_executive", "managing_director"]

function normalizeDecision(action: string): LeavePlanReviewDecision | null {
  if (action === "approve" || action === "approve_adjusted") return "approved"
  if (action === "forward_to_regional_manager") return "recommend_change"
  if (action === "recommend_change") return "recommend_change"
  if (action === "reject") return "rejected"
  return null
}

function isValidIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function normalizeReviewerRole(role: string) {
  if (role === "regional_manager" || role === "regional_manager_officer") return "regional_manager"
  if (HOD_REVIEWER_ROLES.includes(role) || role === "manager_hr") return "department_head"
  if (["regional_hr", "regional_hr_head", "regional_hr_office", "regional_hr_officer", "regional_hr_leave_office", "regional_leave_office", "hr", "hr_office", "hr_leave_office", "leave_loan_officer", "hr_executive", "director_hr"].includes(role)) {
    return "regional_hr_office"
  }
  return role
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, assigned_location_id, region_id, department_id, first_name, last_name, position, signature_data_url, departments(name, code), geofence_locations!user_profiles_assigned_location_id_fkey(name)")
      .eq("id", user.id)
      .single()

    if (profileError && isSchemaIssue(profileError)) {
      return schemaIssueResponse(profileError)
    }

    if (profileError || !profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 })
    }

    const role = String(profile.role || "")
      .toLowerCase()
      .trim()
      .replace(/[-\s]+/g, "_")

    const isAdmin = role === "admin" || role === "administrator"
    const actorLocation = Array.isArray((profile as any).geofence_locations) ? (profile as any).geofence_locations[0] : (profile as any).geofence_locations
    const actorDepartment = Array.isArray((profile as any).departments) ? (profile as any).departments[0] : (profile as any).departments
    const isAccountsExecutiveHod = isAccountsExecutiveDepartmentHead({
      role,
      departmentName: actorDepartment?.name,
      departmentCode: actorDepartment?.code,
      locationName: actorLocation?.name,
    })

    if (!["admin", "administrator", "district_officer", "regional_manager", "regional_manager_officer", "department_head", "hod", "transport_manager", "accounts_executive", "managing_director", "hr", "hr_office", "hr_leave_office", "leave_loan_officer", "hr_executive", "manager_hr", "director_hr", "regional_hr", "regional_hr_head", "regional_hr_office", "regional_hr_officer", "regional_hr_leave_office", "regional_leave_office"].includes(role)) {
      return NextResponse.json({ error: "Only regional managers and department heads can review this request." }, { status: 403 })
    }

    const body = await request.json()
    const { leave_plan_request_id, action, recommendation, adjusted_preferred_start_date, adjusted_preferred_end_date, memo_reference, adjustment_breakdown, adjustment_reason } = body

    if (!leave_plan_request_id || !action) {
      return NextResponse.json({ error: "leave_plan_request_id and action are required." }, { status: 400 })
    }

    const isRegionalManagerReviewer = ["regional_manager", "regional_manager_officer"].includes(role)
    const isRegionalHr = ["hr", "hr_office", "hr_leave_office", "leave_loan_officer", "regional_hr", "regional_hr_head", "regional_hr_office", "regional_hr_officer", "regional_hr_leave_office", "regional_leave_office"].includes(role)
    const regionalOwnedLocationIds = isRegionalManagerReviewer
      ? await resolveOwnedLocationIdsForRegionalManager(admin, user.id, profile.assigned_location_id, profile.region_id)
      : isRegionalHr
        ? await resolveOwnedLocationIdsForRegionalOffice(admin, profile.assigned_location_id, profile.region_id)
        : []
  const isRegionalForward = action === "forward_to_regional_manager"
  const rawMemoThrough = isRegionalForward ? adjustment_breakdown?.memo_through : null
  const memoThrough = rawMemoThrough == null ? null : validateMemoThrough(rawMemoThrough)
  if (rawMemoThrough != null && !memoThrough) {
    return NextResponse.json({ error: "Complete all THRO fields and keep each value within the allowed length." }, { status: 400 })
  }
  const isRegionalManagerAdjustedApproval = action === "approve_adjusted"
    if (isRegionalForward && !isRegionalHr && !isAdmin) {
      return NextResponse.json({ error: "Only the assigned Regional HR Office can forward a regional leave request to the Regional Manager." }, { status: 403 })
    }
    const decision = isRegionalForward ? "approved" : normalizeDecision(action)
    if (!decision) {
      return NextResponse.json({ error: "Invalid action. Use approve, recommend_change, or reject." }, { status: 400 })
    }

    if ((decision !== "approved" || isRegionalManagerAdjustedApproval) && !recommendation) {
      return NextResponse.json({ error: "A note is required for this action." }, { status: 400 })
    }

    if (isRegionalForward && (!adjusted_preferred_start_date || !adjusted_preferred_end_date)) {
      return NextResponse.json({ error: "Adjusted start date and end date are required before forwarding to the Regional Manager." }, { status: 400 })
    }
    if (isRegionalForward) {
      const startDate = String(adjusted_preferred_start_date || "")
      const endDate = String(adjusted_preferred_end_date || "")
      if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || endDate < startDate) {
        return NextResponse.json({ error: "Enter valid adjusted start and end dates before forwarding to the Regional Manager." }, { status: 400 })
      }
    }

    const suppliedMemoReference = String(memo_reference || "").trim()

    // Resolve the workflow and the authoritative memo reference from the
    // persisted request. Recovered/older review cards may not carry the memo
    // field even though Regional HR already saved it on the request.

    // Resolve the workflow from the persisted request. The client payload is
    // not authoritative and older review cards do not include workflow_route.
    const { data: workflowRequest, error: workflowRequestError } = await admin
      .from("leave_plan_requests")
      .select("user_id, workflow_route, workflow_stage, leave_type_key, memo_reference, status, is_archived, hod_decision, preferred_start_date, adjusted_start_date, adjusted_end_date, staff_category, user_profiles:user_id(role, staff_category, position)")
      .eq("id", leave_plan_request_id)
      .maybeSingle()
    if (workflowRequestError && isSchemaIssue(workflowRequestError)) return schemaIssueResponse(workflowRequestError)
    if (workflowRequestError || !workflowRequest) return NextResponse.json({ error: "Leave request not found." }, { status: 404 })
    if ((workflowRequest as any).is_archived) {
      return NextResponse.json({ error: "This request was removed from active leave records and cannot be reviewed." }, { status: 409 })
    }

    const persistedMemoReference = getSavedRegionalReference(workflowRequest)
    let isExplicitlyLinkedRegionalManager = false
    if (isRegionalManagerReviewer) {
      const { data: regionalManagerLink, error: regionalManagerLinkError } = await admin
        .from("loan_hod_linkages")
        .select("id")
        .eq("hod_user_id", user.id)
        .eq("staff_user_id", String((workflowRequest as any).user_id || ""))
        .maybeSingle()
      if (regionalManagerLinkError) throw regionalManagerLinkError
      isExplicitlyLinkedRegionalManager = Boolean(regionalManagerLink)
    }

    const isRegionalManagerApproval = isRegionalManagerReviewer
    const isAdminApproval = isAdmin
    const isRegionalRequest = action === "forward_to_regional_manager"
      || String(workflowRequest.workflow_route || "").toLowerCase() === "regional"
    if (role === "accounts_executive") {
      if (isRegionalRequest) {
        return NextResponse.json({ error: "Accounts Executive HOD review is limited to nonregional leave requests." }, { status: 403 })
      }
      const { data: targetStaff, error: targetStaffError } = await admin
        .from("user_profiles")
        .select("department_id, geofence_locations!user_profiles_assigned_location_id_fkey(name)")
        .eq("id", workflowRequest.user_id)
        .maybeSingle()
      if (targetStaffError) throw targetStaffError
      const targetLocation = Array.isArray(targetStaff?.geofence_locations) ? targetStaff.geofence_locations[0] : targetStaff?.geofence_locations
      const inImplicitAccountsScope = isAccountsExecutiveHod
        && Boolean(profile.department_id && targetStaff?.department_id === profile.department_id)
        && isExcludedLocation(targetLocation?.name)
      if (!inImplicitAccountsScope) {
        const { data: explicitHodLink, error: explicitHodLinkError } = await admin
          .from("loan_hod_linkages")
          .select("id")
          .eq("hod_user_id", user.id)
          .eq("staff_user_id", workflowRequest.user_id)
          .maybeSingle()
        if (explicitHodLinkError) throw explicitHodLinkError
        if (!explicitHodLink) {
          return NextResponse.json({ error: "This request is outside your Accounts department HOD scope." }, { status: 403 })
        }
      }
    }
    const suppliedSavedReference = getSavedRegionalReference({ memo_reference: suppliedMemoReference })
    const normalizedMemoReference = isRegionalForward
      ? (suppliedSavedReference || persistedMemoReference)
      : isRegionalRequest
        ? persistedMemoReference
        : (persistedMemoReference || suppliedSavedReference)
    if (isRegionalForward && !normalizedMemoReference) {
      return NextResponse.json({ error: "The Regional HR Office reference number is required before forwarding this regional leave request to the Regional Manager." }, { status: 400 })
    }
    if ((isRegionalManagerReviewer || isAdmin) && isRegionalRequest && decision === "approved" && isAnnualLeave(String(workflowRequest.leave_type_key || "")) && !normalizedMemoReference) {
      return NextResponse.json({ error: "The Regional HR reference number is required before final Regional Manager approval." }, { status: 400 })
    }
    if (isRegionalManagerAdjustedApproval && (!isRegionalManagerReviewer || !isRegionalRequest)) {
      return NextResponse.json({ error: "Only a Regional Manager can approve regional annual leave with adjusted dates." }, { status: 403 })
    }
    if (isRegionalManagerAdjustedApproval && !isAnnualLeave(String(workflowRequest.leave_type_key || ""))) {
      return NextResponse.json({ error: "Adjusted-date final approval is available for annual leave only." }, { status: 400 })
    }
    const requestUserProfile = Array.isArray((workflowRequest as any).user_profiles) ? (workflowRequest as any).user_profiles[0] : (workflowRequest as any).user_profiles
    if (isHodExemptRole(requestUserProfile?.role) && !isAdmin && !isRegionalRequest && HOD_REVIEWER_ROLES.includes(role)) {
      return NextResponse.json({ error: "NSP and Intern leave requests do not require HOD review." }, { status: 403 })
    }
    // A staff member can be linked to more than one HOD/Regional HR/Regional
    // Manager. All of them see the request, but only the first one to act may
    // endorse or approve it — once any of them has already moved it past this
    // stage, every other linked supervisor must be blocked from acting on the
    // same request. Check the persisted status (not the client's stale copy)
    // right before doing anything else.
    const currentStatus = String((workflowRequest as any).status || "")
    const reviewerStageAlreadyActioned = !isRegionalForward && hasReviewerActedOnLeaveStage((workflowRequest as any).hod_decision)
    const stillActionableForThisStage = isRegionalForward
      ? ["pending_regional_hr_office_review", "pending_regional_hr_review", "regional_changes_requested"].includes(currentStatus)
        || (isRegionalRequest && ["pending_hod_review", "pending_hod", "submitted", "pending_review"].includes(currentStatus))
      : isRegionalManagerApproval
        ? currentStatus === "pending_regional_manager_approval"
          || (isRegionalRequest && String((workflowRequest as any).workflow_stage || "").toLowerCase() === "pending_regional_manager_approval")
        : ["pending_hod_review", "pending_manager_review"].includes(currentStatus)
    if (!stillActionableForThisStage || reviewerStageAlreadyActioned) {
      return NextResponse.json(
        { error: "This request has already been reviewed by another supervisor and no longer needs your action." },
        { status: 409 },
      )
    }
    if (isRegionalManagerApproval && isRegionalRequest && isAnnualLeave(String(workflowRequest.leave_type_key || "")) && !isRegionalManagerApprovalWindowOpen(workflowRequest)) {
      return NextResponse.json({ error: "Regional Manager actions open only when annual leave starts within the next two months.", code: "REGIONAL_APPROVAL_TOO_EARLY" }, { status: 409 })
    }
    let regionalManagerApprovalSignature: ReturnType<typeof resolveRegionalManagerSignature> = null
    if (isRegionalManagerApproval && !isAdminApproval && isRegionalRequest && decision === "approved" && !isRegionalForward) {
      const { data: leaveSignatures, error: signatureLookupError } = await admin
        .from("approval_signature_registry")
        .select("workflow_domain, approval_stage, signature_mode, signature_text, signature_data_url, is_active, updated_at")
        .eq("user_id", user.id)
        .eq("workflow_domain", "leave")
        .eq("is_active", true)
        .order("updated_at", { ascending: false })

      if (signatureLookupError) {
        console.error("[leave-review] Could not load the Regional Manager leave signature registry:", signatureLookupError.message)
        regionalManagerApprovalSignature = resolveRegionalManagerSignature((profile as any).signature_data_url, [])
        if (!regionalManagerApprovalSignature) {
          return NextResponse.json({ error: "Unable to verify your saved leave signature. Please try again." }, { status: 503 })
        }
      } else {
        regionalManagerApprovalSignature = resolveRegionalManagerSignature(
          (profile as any).signature_data_url,
          leaveSignatures || [],
        )
      }
      if (!regionalManagerApprovalSignature) {
        return NextResponse.json({ error: "Save a signature in Profile Settings or Leave Signature Settings before approving this regional leave request." }, { status: 400 })
      }
    }

    if (((decision === "recommend_change" && !isRegionalForward) || isRegionalManagerAdjustedApproval) && (!adjusted_preferred_start_date || !adjusted_preferred_end_date)) {
      return NextResponse.json(
        { error: "Adjusted start and end dates are required when recommending changes." },
        { status: 400 },
      )
    }

    const { data: reviews, error: reviewError } = await admin
      .from("leave_plan_reviews")
      .select("id, decision")
      .eq("leave_plan_request_id", leave_plan_request_id)
      .eq("reviewer_id", user.id)

    if (reviewError && isSchemaIssue(reviewError)) {
      return schemaIssueResponse(reviewError)
    }
    const regionalManagerStageOpen = isRegionalManagerReviewer && isRegionalManagerApprovalStageOpen(workflowRequest)
    if (!isRegionalForward && !regionalManagerStageOpen && (reviews || []).some((review: any) => hasReviewerActedOnLeaveStage(review.decision))) {
      return NextResponse.json({ error: "You have already acted on this request stage." }, { status: 409 })
    }

    if (reviewError || !reviews || reviews.length === 0) {
      const isRegionalHr = ["hr", "hr_office", "hr_leave_office", "leave_loan_officer", "regional_hr", "regional_hr_head", "regional_hr_office", "regional_hr_officer", "regional_hr_leave_office", "regional_leave_office"].includes(role)
      const isRegionalManager = isRegionalManagerReviewer
      const isDepartmentHeadReviewer = HOD_REVIEWER_ROLES.includes(role)
      const isHrExecutiveReviewer = ["hr_executive", "manager_hr", "director_hr"].includes(role)
      const isAdminReviewer = isAdmin
      // Older/forwarded requests can be visible in a manager's queue without
      // a matching leave_plan_reviews row yet (regional hand-off, or a
      // department head reached via loan_hod_linkages rather than a
      // pre-seeded review row). Validate the request scope below, then
      // create this manager's own assignment before applying the decision.
      if (!isAdminReviewer && !isRegionalHr && !isRegionalManager && !isDepartmentHeadReviewer && !isHrExecutiveReviewer) {
        return NextResponse.json({ error: "Review assignment not found for this manager." }, { status: 404 })
      }

      const { data: targetRequest, error: targetRequestError } = await admin
        .from("leave_plan_requests")
        .select("id, user_id, leave_type_key, workflow_route, workflow_stage, status, regional_hr_office_user_id, user_profiles:user_id(assigned_location_id, region_id, department_id, departments(name, code), geofence_locations!user_profiles_assigned_location_id_fkey(name))")
        .eq("id", leave_plan_request_id)
        .maybeSingle()

      if (targetRequestError || !targetRequest) {
        return NextResponse.json({ error: "Leave request not found." }, { status: 404 })
      }
      if (isSelfLeaveWorkflowRoute((targetRequest as any).workflow_route)) {
        return NextResponse.json({ error: "Self-leave requests do not require HOD, Regional HR, or Regional Manager endorsement." }, { status: 403 })
      }
      if (isRegionalManagerReviewer && String((targetRequest as any).workflow_route || "").toLowerCase() !== "regional") {
        return NextResponse.json({ error: "Regional Managers can review only regional leave requests." }, { status: 403 })
      }

      if (isAdminReviewer) {
        // Admin is a nationwide leave reviewer and may act on any current stage.
      } else if (isDepartmentHeadReviewer) {
        // Explicit HOD links remain authoritative; qualifying Accounts Executives
        // also receive an implicit department scope for nonregional staff.
        const { data: hodLinkage } = await admin
          .from("loan_hod_linkages")
          .select("id")
          .eq("hod_user_id", user.id)
          .eq("staff_user_id", (targetRequest as any).user_id)
          .maybeSingle()
        const targetProfile = Array.isArray(targetRequest.user_profiles) ? targetRequest.user_profiles[0] : targetRequest.user_profiles
        const targetLocation = Array.isArray(targetProfile?.geofence_locations) ? targetProfile.geofence_locations[0] : targetProfile?.geofence_locations
        const implicitAccountsHodScope = isAccountsExecutiveHod
          && !isRegionalRequest
          && Boolean(profile.department_id && targetProfile?.department_id === profile.department_id)
          && isExcludedLocation(targetLocation?.name)
        if (!hodLinkage && !implicitAccountsHodScope) {
          return NextResponse.json({ error: "This staff member is not linked to you as HOD." }, { status: 403 })
        }
      } else if (isHrExecutiveReviewer) {
        const targetProfile = Array.isArray(targetRequest.user_profiles) ? targetRequest.user_profiles[0] : targetRequest.user_profiles
        if (!profile.department_id || !targetProfile?.department_id || profile.department_id !== targetProfile.department_id) {
          return NextResponse.json({ error: "HR Executives can review only requests from their department." }, { status: 403 })
        }
      } else {
        const targetProfile = Array.isArray(targetRequest.user_profiles) ? targetRequest.user_profiles[0] : targetRequest.user_profiles
        const sameScope = isRegionalManagerScopeMatch(
          profile.region_id,
          regionalOwnedLocationIds,
          targetProfile?.assigned_location_id,
          targetProfile?.region_id,
        )
        if (!sameScope && !isExplicitlyLinkedRegionalManager) {
          return NextResponse.json({ error: "This request is outside your assigned location or Regional Manager assignment." }, { status: 403 })
        }
      }

      if (!isRegionalForward) {
        const { error: assignmentError } = await admin.from("leave_plan_reviews").insert({
          leave_plan_request_id,
          reviewer_id: user.id,
  reviewer_role: normalizeReviewerRole(role),
  decision: "pending",
        })
        if (assignmentError) throw assignmentError
      }
    }

    const { data: leavePlan, error: leavePlanError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, leave_year_period, preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date, adjusted_days, entitlement_days, workflow_route, leave_type_key, requested_days, holiday_days_deducted, prior_leave_days_deducted, travelling_days_added, outstanding_leave_days_added, adjustment_reason, adjustment_breakdown, memo_reference, user_profiles:user_id(assigned_location_id, region_id, staff_category, position, date_of_appointment, hire_date, years_of_service, annual_leave_days)")
      .eq("id", leave_plan_request_id)
      .single()

    if (leavePlanError && isSchemaIssue(leavePlanError)) {
      return schemaIssueResponse(leavePlanError)
    }

    if (leavePlanError || !leavePlan) {
      return NextResponse.json({ error: "Leave plan request not found." }, { status: 404 })
    }

    const currentBreakdown = leavePlan.adjustment_breakdown && typeof leavePlan.adjustment_breakdown === "object" && !Array.isArray(leavePlan.adjustment_breakdown)
      ? leavePlan.adjustment_breakdown as Record<string, any>
      : {}
    const submittedBreakdown = adjustment_breakdown && typeof adjustment_breakdown === "object" && !Array.isArray(adjustment_breakdown)
      ? adjustment_breakdown as Record<string, any>
      : {}
    const memoThroughRecord = memoThrough
      ? { ...memoThrough, updated_by: user.id, updated_role: role, updated_at: new Date().toISOString() }
      : currentBreakdown.memo_through || null
    const nextBreakdown = {
      ...currentBreakdown,
      ...submittedBreakdown,
      ...(memoThroughRecord ? { memo_through: memoThroughRecord } : {}),
    }

    if (isSelfLeaveWorkflowRoute((leavePlan as any).workflow_route)) {
      return NextResponse.json({ error: "Self-leave requests do not require HOD, Regional HR, or Regional Manager endorsement." }, { status: 403 })
    }

    const isRegionalWorkflow = String((leavePlan as any).workflow_route || "").toLowerCase() === "regional"
    if (isRegionalForward && !isRegionalWorkflow) {
      return NextResponse.json({ error: "This leave request is not marked for the regional workflow." }, { status: 400 })
    }
    // Cross-route guard: HOD Review, HR Leave Office, and HR Executive never
    // touch regional requests, and Regional HR/Regional Manager actions never
    // touch non-regional requests. Each route runs its own separate pipeline.
    if (!isAdmin && HOD_REVIEWER_ROLES.includes(role) && !canNonRegionalPipelineAct((leavePlan as any).workflow_route)) {
      return NextResponse.json({ error: "Regional leave requests do not go through HOD Review." }, { status: 403 })
    }
    if (!isAdmin && (isRegionalForward || isRegionalManagerApproval) && !canRegionalPipelineAct((leavePlan as any).workflow_route)) {
      return NextResponse.json({ error: "Regional HR Office and Regional Manager actions only apply to regional leave requests." }, { status: 403 })
    }

    if (!isAdmin && isRegionalManagerApproval && isRegionalRequest) {
      const staffProfile = Array.isArray((leavePlan as any).user_profiles) ? (leavePlan as any).user_profiles[0] : (leavePlan as any).user_profiles
      const sameScope = isRegionalManagerScopeMatch(
        profile.region_id,
        regionalOwnedLocationIds,
        staffProfile?.assigned_location_id,
        staffProfile?.region_id,
      )
      if (!sameScope && !isExplicitlyLinkedRegionalManager) {
        return NextResponse.json({ error: "This regional request is outside your assigned region, location, or explicit reviewer assignment." }, { status: 403 })
      }
    }

    let nextStartDate = leavePlan.adjusted_start_date || leavePlan.preferred_start_date
    let nextEndDate = leavePlan.adjusted_end_date || leavePlan.preferred_end_date
    let nextRequestedDays = Number(leavePlan.adjusted_days || calculateRequestedDays(nextStartDate, nextEndDate))
    let effectiveEntitlement = Number(leavePlan.entitlement_days || 0)
    let regionalAnnualBreakdown: ReturnType<typeof calculateAnnualLeaveMemoBreakdown> | null = null
    let regionalHolidayDates: string[] = []
    let regionalHolidaysLoaded = false
    let entitlementExceededWarning: string | null = null

    if (isRegionalForward || decision === "recommend_change" || isRegionalManagerAdjustedApproval) {
      nextStartDate = adjusted_preferred_start_date
      nextEndDate = adjusted_preferred_end_date
      if (isRegionalManagerAdjustedApproval) {
        const startDate = String(nextStartDate || "")
        const endDate = String(nextEndDate || "")
        if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || endDate < startDate) {
          return NextResponse.json({ error: "Enter a valid final start and end date." }, { status: 400 })
        }
        const leaveYear = String((leavePlan as any).leave_year_period || leavePlan.preferred_start_date || "").slice(0, 4)
        if (leaveYear && startDate.slice(0, 4) !== leaveYear) {
          return NextResponse.json({ error: `The final start date must be within the ${leaveYear} annual leave year.` }, { status: 400 })
        }
        if (!isRegionalManagerApprovalWindowOpen({ ...workflowRequest, adjusted_start_date: startDate })) {
          return NextResponse.json({ error: "The final adjusted annual leave must also start within the next two months for Regional Manager approval." }, { status: 409 })
        }
      }
      if ((isRegionalForward || isRegionalManagerAdjustedApproval) && isAnnualLeave(String(leavePlan.leave_type_key || ""))) {
        const staffProfile = Array.isArray((leavePlan as any).user_profiles) ? (leavePlan as any).user_profiles[0] : (leavePlan as any).user_profiles
        const { data: holidayRows } = await admin.from("ghana_public_holidays").select("holiday_date")
        regionalHolidayDates = (holidayRows || []).map((row: any) => String(row.holiday_date).slice(0, 10))
        regionalHolidaysLoaded = true
        const publicHolidayDaysAdded = countPublicHolidayDaysInRange(nextStartDate, nextEndDate, regionalHolidayDates)
        const priorLeaveDays = Math.max(0, Number(submittedBreakdown.prior_leave_days ?? leavePlan.prior_leave_days_deducted ?? currentBreakdown.prior_leave_days ?? 0))
        const hasStoredPriorLeaveDays = submittedBreakdown.prior_leave_days != null
          || leavePlan.prior_leave_days_deducted != null || currentBreakdown.prior_leave_days != null
        const daysAlreadyEnjoyed = hasStoredPriorLeaveDays
          ? priorLeaveDays
          : Math.max(0, Number(extractAlreadyEnjoyedDays(leavePlan.adjustment_reason || adjustment_reason || recommendation) || 0))
        const outstandingDays = Math.max(0, Number(submittedBreakdown.outstanding_days ?? leavePlan.outstanding_leave_days_added ?? currentBreakdown.outstanding_days ?? 0))
        const travellingDays = Math.max(0, Number(submittedBreakdown.travelling_days ?? leavePlan.travelling_days_added ?? currentBreakdown.travelling_days ?? 2))
        const profileEntitlement = staffProfile ? resolveEntitlementFromProfile(staffProfile).annualLeaveDays : 0
        const baseEntitlementDays = Math.max(0, Number(profileEntitlement || leavePlan.entitlement_days || leavePlan.requested_days || 0))
        regionalAnnualBreakdown = calculateAnnualLeaveMemoBreakdown({
          baseEntitlementDays,
          daysAlreadyEnjoyed,
          outstandingDays,
          travellingDays,
        })
        regionalAnnualBreakdown.grantedDays += publicHolidayDaysAdded
        nextRequestedDays = regionalAnnualBreakdown.grantedDays
        effectiveEntitlement = baseEntitlementDays + outstandingDays
      } else {
        nextRequestedDays = calculateRequestedDays(nextStartDate, nextEndDate)
      }

      if (nextRequestedDays <= 0) {
        return NextResponse.json({ error: "Adjusted leave date range is invalid." }, { status: 400 })
      }

  const entitlementDays = regionalAnnualBreakdown
    ? regionalAnnualBreakdown.baseEntitlementDays + regionalAnnualBreakdown.daysAlreadyEnjoyed
    : Number(leavePlan.entitlement_days || 0)
  const outstandingDays = regionalAnnualBreakdown?.outstandingDays ?? Number(adjustment_breakdown?.outstanding_days || 0)
  const allowedGrantDays = regionalAnnualBreakdown?.grantedDays ?? (entitlementDays + outstandingDays)
  effectiveEntitlement = entitlementDays + outstandingDays
  // HR Leave Office and the Regional HR Office are the ones adjusting this
  // request and are trusted to decide the final adjusted period — an
  // over-entitlement adjustment is common (outstanding carryover, approved
  // exception, etc.) and must never block them from pushing the request to
  // the next stage. Flag it as a warning on the response instead of a hard
  // 400 so the office can still see and document the excess.
  if (allowedGrantDays > 0 && nextRequestedDays > allowedGrantDays) {
    entitlementExceededWarning = regionalAnnualBreakdown
      ? `Adjusted request (${nextRequestedDays} day(s)) exceeds the calculated annual grant (${allowedGrantDays} day(s)).`
      : `Adjusted request (${nextRequestedDays} day(s)) exceeds entitlement (${entitlementDays}${outstandingDays > 0 ? ` + ${outstandingDays} outstanding` : ""} day(s)).`
  }
    }

    // The first reviewer who claims this request decides the stage outcome.
    // Other linked reviewers remain assigned for visibility, but their pending
    // records must not influence this reviewer’s outcome or be able to double-act.
    const nextStatus = isRegionalForward ? "pending_hod_review" : summarizeManagerReviewStatus([decision])
    const mergedRecommendations = String(recommendation || "").trim() || ""

    const isRegionalManagerApprovalComplete = isRegionalWorkflow && isRegionalManagerApproval && decision === "approved" && !isRegionalForward
    const requiresMdApproval = isRegionalManagerApprovalComplete && isManagerLeaveCategory(
      String((workflowRequest as any).staff_category || requestUserProfile?.staff_category || ""),
      String(requestUserProfile?.position || ""),
    )
    if (isRegionalManagerApprovalComplete && isAnnualLeave(String(leavePlan.leave_type_key || "")) && !regionalAnnualBreakdown) {
      const staffProfile = Array.isArray((leavePlan as any).user_profiles) ? (leavePlan as any).user_profiles[0] : (leavePlan as any).user_profiles
      if (!regionalHolidaysLoaded) {
        const { data: holidayRows } = await admin.from("ghana_public_holidays").select("holiday_date")
        regionalHolidayDates = (holidayRows || []).map((row: any) => String(row.holiday_date).slice(0, 10))
        regionalHolidaysLoaded = true
      }
      const publicHolidayDaysAdded = countPublicHolidayDaysInRange(nextStartDate, nextEndDate, regionalHolidayDates)
      const priorDays = Math.max(0, Number(leavePlan.prior_leave_days_deducted ?? currentBreakdown.prior_leave_days ?? 0))
      const hasStoredPriorDays = leavePlan.prior_leave_days_deducted != null || currentBreakdown.prior_leave_days != null
      const daysAlreadyEnjoyed = hasStoredPriorDays
        ? priorDays
        : Math.max(0, Number(extractAlreadyEnjoyedDays(leavePlan.adjustment_reason || recommendation) || 0))
      const outstandingDays = Math.max(0, Number(leavePlan.outstanding_leave_days_added ?? currentBreakdown.outstanding_days ?? 0))
      const travellingDays = Math.max(0, Number(leavePlan.travelling_days_added ?? currentBreakdown.travelling_days ?? 2))
      const profileEntitlement = staffProfile ? resolveEntitlementFromProfile(staffProfile).annualLeaveDays : 0
      const baseEntitlementDays = Math.max(0, Number(profileEntitlement || leavePlan.entitlement_days || leavePlan.requested_days || 0))
      regionalAnnualBreakdown = calculateAnnualLeaveMemoBreakdown({
        baseEntitlementDays,
        daysAlreadyEnjoyed,
        outstandingDays,
        travellingDays,
      })
      regionalAnnualBreakdown.grantedDays += publicHolidayDaysAdded
      nextRequestedDays = regionalAnnualBreakdown.grantedDays
    }
    const shouldCountRegionalAnnualHolidays = (isRegionalForward || isRegionalManagerApprovalComplete || isRegionalManagerAdjustedApproval)
      && isAnnualLeave(String(leavePlan.leave_type_key || ""))
    if (shouldCountRegionalAnnualHolidays) {
      if (!regionalHolidaysLoaded) {
        const { data: holidayRows } = await admin.from("ghana_public_holidays").select("holiday_date")
        regionalHolidayDates = (holidayRows || []).map((row: any) => String(row.holiday_date).slice(0, 10))
        regionalHolidaysLoaded = true
      }
      nextBreakdown.public_holiday_days = 0
    }
    const savedRegionalMemoTable = isRegionalManagerApprovalComplete && isAnnualLeave(String(leavePlan.leave_type_key || ""))
      ? (leavePlan.adjustment_breakdown as any)?.regional_manager_memo_table || null
      : null
    if (savedRegionalMemoTable && !isRegionalManagerMemoTableSourceCurrent(leavePlan)) {
      return NextResponse.json({ error: "Regional HR changed the leave dates after this memo draft was saved. Reopen and save the memo again before approving." }, { status: 409 })
    }
    if (savedRegionalMemoTable) {
      const tableStart = String(isRegionalManagerAdjustedApproval ? nextStartDate : savedRegionalMemoTable.start_date || nextStartDate || "")
      const tableEnd = String(isRegionalManagerAdjustedApproval ? nextEndDate : savedRegionalMemoTable.end_date || nextEndDate || "")
      const tableGrantedDays = Number(isRegionalManagerAdjustedApproval ? nextRequestedDays : savedRegionalMemoTable.granted_days)
      const tableEntitledDays = Number(savedRegionalMemoTable.entitled_days)
      if (!isValidIsoDate(tableStart) || !isValidIsoDate(tableEnd) || tableEnd < tableStart
        || !Number.isInteger(tableGrantedDays) || tableGrantedDays < 1 || tableGrantedDays > 365
        || !Number.isInteger(tableEntitledDays) || tableEntitledDays < 0 || tableEntitledDays > 365) {
        return NextResponse.json({ error: "The saved memo table figures or date range are invalid. Reopen the memo and save valid values." }, { status: 400 })
      }
      if (!isRegionalManagerApprovalWindowOpen({ ...workflowRequest, adjusted_start_date: tableStart })) {
        return NextResponse.json({ error: "Regional Manager approval is available only when the final annual leave starts within the next two months." }, { status: 409 })
      }
      if (savedRegionalMemoTable.manual_granted_days_override !== true && tableGrantedDays !== regionalAnnualBreakdown?.grantedDays) {
        return NextResponse.json({ error: `The saved memo total is stale. Reopen the memo and save the calculated ${regionalAnnualBreakdown?.grantedDays ?? 0} granted days, or mark a documented manual exception.` }, { status: 409 })
      }
      nextStartDate = tableStart
      nextEndDate = tableEnd
      nextRequestedDays = tableGrantedDays
      effectiveEntitlement = tableEntitledDays
      entitlementExceededWarning = tableEntitledDays > 0 && tableGrantedDays > tableEntitledDays
        ? `The saved memo grants ${tableGrantedDays} day(s), exceeding the memo entitlement of ${tableEntitledDays} day(s).`
        : null
    }
    if (shouldCountRegionalAnnualHolidays) {
      nextBreakdown.public_holiday_days_added = countPublicHolidayDaysInRange(nextStartDate, nextEndDate, regionalHolidayDates)
    }
    const isDepartmentHeadApproval = decision === "approved" && !isRegionalForward && !isRegionalManagerApproval
    const regionalManagerReviewers = isRegionalForward
      ? await findRegionalManagerReviewersForStaff(admin, String((leavePlan as any).user_id || ""))
      : []
    if (isRegionalForward && regionalManagerReviewers.length === 0) {
      return NextResponse.json(
        { error: "No Regional Manager is mapped to this staff member's location. Ask an admin to configure the regional office mapping before forwarding." },
        { status: 400 },
      )
    }

    // HR Records only steps in at the end of the non-regional pipeline, after
    // HR Executive approval — HOD approval must never hold a request for an
    // early reference. It always proceeds straight to nextStatus (hod_approved),
    // handing off to HR Leave Office immediately.
    const requestUpdatePayload: Record<string, any> = {
      // Older deployments still enforce the original leave status constraint,
      // which accepts manager_rejected but not the newer hod_rejected value.
      // Keep rejection compatible while the review decision remains rejected.
      // Do not write a new status for rejection. Some deployed databases still
      // have the original status CHECK constraint, while the rejected decision
      // is already persisted in leave_plan_reviews and hod_decision below.
      // Keeping the current status makes denial work safely on both schemas.
      status: decision === "rejected"
        ? String((leavePlan as any).status || "pending_manager_review")
        : isRegionalForward
          ? "pending_regional_manager_approval"
          : isRegionalManagerApprovalComplete
            ? "approved"
            : nextStatus,
      ...(isRegionalForward ? {
        workflow_stage: "pending_regional_manager_approval",
        hod_decision: null,
        regional_hr_office_user_id: user.id,
        hr_office_reviewer_id: user.id,
        hr_office_reviewer_name: `${String((profile as any).first_name || "").trim()} ${String((profile as any).last_name || "").trim()}`.trim() || "Regional HR Office",
        hr_office_reviewed_at: new Date().toISOString(),
        regional_manager_user_id: regionalManagerReviewers[0]?.id || null,
      } : {}),
      ...(isRegionalManagerApprovalComplete ? { workflow_stage: requiresMdApproval ? "md_approval_pending" : "completed", memo_generated: true, memo_generated_at: new Date().toISOString(), hr_approver_id: user.id } : {}),
      ...(isRegionalManagerApprovalComplete && isAnnualLeave(String(leavePlan.leave_type_key || "")) && !savedRegionalMemoTable && regionalAnnualBreakdown
        ? { adjusted_days: regionalAnnualBreakdown.grantedDays }
        : {}),
      manager_recommendation: mergedRecommendations || null,
      ...(isRegionalForward ? { adjustment_breakdown: nextBreakdown } : {}),
      ...(isAnnualLeave(String(leavePlan.leave_type_key || "")) && (isRegionalForward || isRegionalManagerApprovalComplete)
        ? { holiday_days_deducted: 0, adjustment_breakdown: nextBreakdown }
        : {}),
      ...(isRegionalForward && isAnnualLeave((leavePlan as any).leave_type_key) ? {
        entitlement_days: effectiveEntitlement,
        outstanding_leave_days_added: Number(adjustment_breakdown?.outstanding_days || 0),
        travelling_days_added: Number(adjustment_breakdown?.travelling_days || 0),
        adjustment_reason: String(recommendation || "").trim() || null,
      } : {}),
      ...((isRegionalForward || isRegionalManagerApprovalComplete) && normalizedMemoReference ? { memo_reference: normalizedMemoReference } : {}),
      ...(isRegionalManagerApprovalComplete ? {
        regional_manager_id: user.id,
        regional_manager_name: `${String((profile as any).first_name || "").trim()} ${String((profile as any).last_name || "").trim()}`.trim() || "Regional Manager",
        regional_manager_approved_at: new Date().toISOString(),
        regional_manager_approval_note: String(recommendation || "Approved by the Regional Manager.").trim(),
      } : {}),
      updated_at: new Date().toISOString(),
    }

    // Only send columns that are part of the leave-planning table contract.
    // Approval must not fail because optional memo/signature columns are absent.
    const leavePlanColumns = new Set([
      "status", "workflow_stage", "manager_recommendation", "memo_reference", "updated_at", "entitlement_days", "outstanding_leave_days_added", "travelling_days_added", "holiday_days_deducted", "adjustment_breakdown", "adjustment_reason",
      "memo_generated", "memo_generated_at", "hr_approver_id", "hod_reviewer_id", "hod_reviewed_at",
      "hod_decision", "preferred_start_date", "preferred_end_date", "requested_days", "adjusted_start_date", "adjusted_end_date", "adjusted_days",
      "hr_approver_name", "hr_signature_data_url", "hr_approved_at", "hr_approval_note",
      "regional_hr_office_user_id", "hr_office_reviewer_id", "hr_office_reviewer_name", "hr_office_reviewed_at", "regional_manager_user_id",
      "regional_manager_id", "regional_manager_name", "regional_manager_signature_data_url", "regional_manager_signature_text", "regional_manager_approved_at", "regional_manager_approval_note",
    ])
    for (const key of Object.keys(requestUpdatePayload)) {
      if (!leavePlanColumns.has(key)) delete requestUpdatePayload[key]
    }

    if (isRegionalManagerApprovalComplete) {
      if (!regionalManagerApprovalSignature) {
        return NextResponse.json({ error: "A saved Regional Manager leave signature is required before approval." }, { status: 400 })
      }

      const signerName = `${String((profile as any).first_name || "").trim()} ${String((profile as any).last_name || "").trim()}`.trim()
      requestUpdatePayload.hr_approver_name = signerName || "Regional Manager"
      requestUpdatePayload.hr_signature_data_url = regionalManagerApprovalSignature.signatureDataUrl
      requestUpdatePayload.regional_manager_signature_data_url = regionalManagerApprovalSignature.signatureDataUrl
      requestUpdatePayload.regional_manager_signature_text = regionalManagerApprovalSignature.signatureText
      requestUpdatePayload.hr_approver_id = user.id
      requestUpdatePayload.hr_approved_at = new Date().toISOString()
      requestUpdatePayload.hr_approval_note = "Approved by the Regional Manager under the regional non-annual leave workflow."
    }

    if (decision === "approved" && (nextStatus === "hod_approved" || nextStatus === "manager_confirmed")) {
      requestUpdatePayload.hod_reviewer_id = user.id
      requestUpdatePayload.hod_reviewed_at = new Date().toISOString()
      requestUpdatePayload.hod_decision = "approved"
    } else if (decision === "rejected") {
      requestUpdatePayload.hod_decision = "rejected"
    } else if (decision === "recommend_change") {
      requestUpdatePayload.hod_decision = "changes_requested"
    }

  if (isRegionalForward) {
    requestUpdatePayload.adjusted_start_date = nextStartDate
    requestUpdatePayload.adjusted_end_date = nextEndDate
    requestUpdatePayload.adjusted_days = nextRequestedDays
  } else if (decision === "recommend_change") {
    requestUpdatePayload.preferred_start_date = nextStartDate
    requestUpdatePayload.preferred_end_date = nextEndDate
    requestUpdatePayload.requested_days = nextRequestedDays
  } else if (isRegionalManagerAdjustedApproval) {
    const existingBreakdown = (leavePlan as any).adjustment_breakdown && typeof (leavePlan as any).adjustment_breakdown === "object"
      ? (leavePlan as any).adjustment_breakdown
      : {}
    const savedMemoTable = savedRegionalMemoTable && typeof savedRegionalMemoTable === "object"
      ? {
          ...savedRegionalMemoTable,
          granted_days: nextRequestedDays,
          start_date: nextStartDate,
          end_date: nextEndDate,
          source_start_date: nextStartDate,
          source_end_date: nextEndDate,
        }
      : null
    requestUpdatePayload.adjusted_start_date = nextStartDate
    requestUpdatePayload.adjusted_end_date = nextEndDate
    requestUpdatePayload.adjusted_days = nextRequestedDays
    requestUpdatePayload.adjustment_reason = mergedRecommendations
    requestUpdatePayload.adjustment_breakdown = {
      ...existingBreakdown,
      public_holiday_days: 0,
      public_holiday_days_added: countPublicHolidayDaysInRange(nextStartDate, nextEndDate, regionalHolidayDates),
      regional_manager_adjustment: {
        previous_start_date: leavePlan.adjusted_start_date || leavePlan.preferred_start_date,
        previous_end_date: leavePlan.adjusted_end_date || leavePlan.preferred_end_date,
        start_date: nextStartDate,
        end_date: nextEndDate,
        days: nextRequestedDays,
        reason: mergedRecommendations,
        changed_by: user.id,
        changed_at: new Date().toISOString(),
      },
      ...(savedMemoTable ? { regional_manager_memo_table: savedMemoTable } : {}),
    }
  } else if (isRegionalManagerApprovalComplete && savedRegionalMemoTable) {
    const existingBreakdown = (leavePlan as any).adjustment_breakdown && typeof (leavePlan as any).adjustment_breakdown === "object"
      ? (leavePlan as any).adjustment_breakdown
      : {}
    const finalMemoTable = {
      ...savedRegionalMemoTable,
      start_date: nextStartDate,
      end_date: nextEndDate,
      granted_days: nextRequestedDays,
      source_start_date: nextStartDate,
      source_end_date: nextEndDate,
    }
    requestUpdatePayload.adjusted_start_date = nextStartDate
    requestUpdatePayload.adjusted_end_date = nextEndDate
    requestUpdatePayload.adjusted_days = nextRequestedDays
    requestUpdatePayload.adjustment_breakdown = {
      ...existingBreakdown,
      public_holiday_days: 0,
      public_holiday_days_added: countPublicHolidayDaysInRange(nextStartDate, nextEndDate, regionalHolidayDates),
      regional_manager_memo_table: finalMemoTable,
    }
  }

    // Apply the allow-list after all role-specific fields have been added.
    // This prevents optional Regional Manager fields from bypassing the
    // schema guard when they are appended later in the approval flow.
    for (const key of Object.keys(requestUpdatePayload)) {
      if (!leavePlanColumns.has(key)) delete requestUpdatePayload[key]
    }

    const updateRequestWithStageLock = () => {
      let query = admin
        .from("leave_plan_requests")
        .update(requestUpdatePayload)
        .eq("id", leave_plan_request_id)
        .eq("status", currentStatus)
      if (!isRegionalForward) query = query.or("hod_decision.is.null,hod_decision.eq.pending")
      return query.select("id").maybeSingle()
    }

    let requestUpdateResult = await updateRequestWithStageLock()
    if (requestUpdateResult.error && isSchemaIssue(requestUpdateResult.error)) {
      const missingColumn = String((requestUpdateResult.error as any).message || "").match(/column [^.]*\.([^ ]+) does not exist/i)?.[1]
        || String((requestUpdateResult.error as any).message || "").match(/column ([^ ]+) does not exist/i)?.[1]
      if (missingColumn && Object.prototype.hasOwnProperty.call(requestUpdatePayload, missingColumn)) {
        delete requestUpdatePayload[missingColumn]
        requestUpdateResult = await updateRequestWithStageLock()
      }
    }

    if (requestUpdateResult.error) {
      if (isSchemaIssue(requestUpdateResult.error)) return schemaIssueResponse(requestUpdateResult.error)
      throw requestUpdateResult.error
    }
    if (!requestUpdateResult.data?.id) {
      return NextResponse.json({ error: "Another linked reviewer has already acted on this request stage." }, { status: 409 })
    }

    if (!isRegionalForward) {
      const { error: reviewUpdateError } = await admin
        .from("leave_plan_reviews")
        .update({
          decision,
          recommendation: recommendation || null,
          reviewed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("leave_plan_request_id", leave_plan_request_id)
        .eq("reviewer_id", user.id)
      if (reviewUpdateError) {
        console.warn("[leave-review] Request advanced but reviewer decision could not be recorded:", reviewUpdateError.message)
      }
    }

    // Regional HR Office forwarding a request must hand it off to the Regional
    // Manager's own review queue. That queue is driven entirely by
    // leave_plan_reviews rows keyed on reviewer_id, so without this insert the
    // request would update status but never appear as an assigned review for
    // the Regional Manager — it would silently vanish from every queue.
    if (isRegionalForward) {
      const { error: regionalAdjustmentAuditError } = await admin.from("leave_workflow_audit_events").insert({
        request_id: leave_plan_request_id,
        actor_user_id: user.id,
        event_type: "regional_hr_adjusted_and_forwarded",
        from_status: currentStatus,
        to_status: "pending_regional_manager_approval",
        metadata: {
          original_start_date: leavePlan.preferred_start_date,
          original_end_date: leavePlan.preferred_end_date,
          adjusted_start_date: nextStartDate,
          adjusted_end_date: nextEndDate,
          adjusted_days: nextRequestedDays,
          recommendation: String(recommendation || "").trim() || null,
        memo_reference: normalizedMemoReference || null,
        memo_through: memoThroughRecord || null,
      },
      })
      if (regionalAdjustmentAuditError) console.warn("[leave-review] Regional HR adjustment audit failed:", regionalAdjustmentAuditError.message)

      const managerReviewRows = regionalManagerReviewers.map((reviewer) => ({
        leave_plan_request_id,
        reviewer_id: reviewer.id,
        reviewer_role: "regional_manager",
        decision: "pending",
        recommendation: null,
        reviewed_at: null,
      }))
      const { error: assignManagerError } = await admin
        .from("leave_plan_reviews")
        .upsert(managerReviewRows, { onConflict: "leave_plan_request_id,reviewer_id" })
      if (assignManagerError) {
        if (isSchemaIssue(assignManagerError)) {
          return schemaIssueResponse(assignManagerError)
        }
        throw assignManagerError
      }

      const { data: staffProfile } = await admin
        .from("user_profiles")
        .select("first_name, last_name")
        .eq("id", (leavePlan as any).user_id)
        .maybeSingle()
      const staffName = `${staffProfile?.first_name || ""} ${staffProfile?.last_name || ""}`.trim() || "Staff member"
      const forwardedMessages = regionalManagerReviewers.map((reviewer) => ({
        recipient_id: reviewer.id,
        sender_id: user.id,
        sender_role: role,
        sender_label: "Regional HR Office",
        notification_type: "regional_leave_manager_review_required",
        message: `${staffName}'s regional annual leave request has been reviewed by Regional HR and is awaiting Regional Manager approval.`,
        action_url: "/dashboard/leave-management?tab=leave-planning",
        data: { leave_plan_request_id, workflow_stage: "pending_regional_manager_approval" },
        is_read: false,
      }))
      if (forwardedMessages.length > 0) {
        const { error: notificationError } = await admin.from("staff_notifications").insert(forwardedMessages)
        if (notificationError) console.warn("[leave-review] Regional Manager notifications failed:", notificationError.message)
      }
    }

    if ((decision === "recommend_change" || decision === "rejected") && !isRegionalForward) {
      const title = decision === "recommend_change" ? "Leave Plan Changes Requested" : "Leave Plan Rejected"
      const message =
        decision === "recommend_change"
          ? `${isRegionalManagerReviewer ? "Regional Manager" : "Department Head"} requested updates to your leave plan (${nextStartDate} to ${nextEndDate}). Reason: ${recommendation}`
          : `${isRegionalManagerReviewer ? "Regional Manager" : "Department Head"} rejected your leave plan request. Reason: ${recommendation}`

      // In-app notification
      await admin.from("staff_notifications").insert({
        recipient_id: leavePlan.user_id,
        type: "leave_plan_manager_review",
        title,
        message,
        data: {
          leave_plan_request_id,
          decision,
          adjusted_preferred_start_date: decision === "recommend_change" ? nextStartDate : null,
          adjusted_preferred_end_date: decision === "recommend_change" ? nextEndDate : null,
          recommendation: recommendation || null,
        },
        is_read: false,
      })

      // Email notification to staff
      const hodName = `${(profile as any).first_name || ""} ${(profile as any).last_name || ""}`.trim() || (profile as any).role || "HOD"
      notifyLeaveHodDecision(admin, {
        staffUserId: leavePlan.user_id,
        staffName: "Staff Member",
        decision: decision as "rejected" | "recommend_change",
        hodName,
        reason: recommendation || "",
        leavePlanRequestId: leave_plan_request_id,
      }).catch(() => {})
    }

    // If fully approved by all HODs → notify HR Leave Office
    if (!isRegionalManagerApprovalComplete && (nextStatus === "hod_approved" || nextStatus === "manager_confirmed")) {
      const hodName = `${(profile as any).first_name || ""} ${(profile as any).last_name || ""}`.trim() || "HOD"
      void Promise.resolve(notifyLeaveHodApproved(admin, {
        leavePlanRequestId: leave_plan_request_id,
        staffName: "Staff Member",
        leaveType: String((leavePlan as any).leave_type_key || "annual"),
        startDate: String((leavePlan as any).preferred_start_date || ""),
        endDate: String((leavePlan as any).preferred_end_date || ""),
        requestedDays: Number((leavePlan as any).requested_days || 0),
        hodName,
      })).catch(() => {})
    }

    if (requiresMdApproval) {
      const approvalAt = new Date().toISOString()
      const { error: regionalMdAuditError } = await admin.from("leave_workflow_audit_events").insert({
        request_id: leave_plan_request_id,
        actor_user_id: user.id,
        event_type: "manager_leave_regional_manager_approved_pending_md",
        from_status: currentStatus,
        to_status: "md_approval_pending",
        metadata: { regional_manager_approved_at: approvalAt },
      })
      if (regionalMdAuditError) console.warn("[leave-review] MD handoff audit failed:", regionalMdAuditError.message)
      const [{ data: staff }, { data: managingDirectors }] = await Promise.all([
        admin.from("user_profiles").select("first_name, last_name").eq("id", (leavePlan as any).user_id).maybeSingle(),
        admin.from("user_profiles").select("id").eq("role", "managing_director").eq("is_active", true),
      ])
      const staffName = `${staff?.first_name || ""} ${staff?.last_name || ""}`.trim() || "Staff member"
      const notifications = [
        {
          recipient_id: (leavePlan as any).user_id,
          sender_id: user.id,
          sender_role: role,
          sender_label: "Regional Manager",
          notification_type: "manager_leave_pending_md_approval",
          message: "Your Regional Manager has approved your manager-category leave request. It is now awaiting final Managing Director approval.",
          action_url: "/dashboard/loan-app",
          data: { leave_plan_request_id, workflow_stage: "md_approval_pending" },
          is_read: false,
        },
        ...(managingDirectors || []).map((director: any) => ({
          recipient_id: director.id,
          sender_id: user.id,
          sender_role: role,
          sender_label: "Regional Manager",
          notification_type: "manager_leave_md_approval_required",
          message: `${staffName} has a Regional Manager-approved manager-category leave request awaiting your final approval.`,
          action_url: "/dashboard/md-approvals",
          data: { leave_plan_request_id, workflow_stage: "md_approval_pending" },
          is_read: false,
        })),
      ]
      const { error: managerNotificationsError } = await admin.from("staff_notifications").insert(notifications)
      if (managerNotificationsError) console.warn("[leave-review] MD notifications failed:", managerNotificationsError.message)
    }

    return NextResponse.json({
  success: true,
  status: isRegionalManagerApprovalComplete ? "approved" : nextStatus,
  ...(entitlementExceededWarning ? { warning: entitlementExceededWarning } : {}),
  })
  } catch (error) {
    if (isSchemaIssue(error)) {
      return schemaIssueResponse(error)
    }
    console.error("[v0] Leave planning manager review error:", error)
    return NextResponse.json({
      error: `Leave approval failed: ${String((error as any)?.message || error || "Unknown database error")}`,
      databaseCode: (error as any)?.code || null,
      hint: (error as any)?.hint || null,
      details: (error as any)?.details || null,
    }, { status: 500 })
  }
}
