import { NextRequest, NextResponse } from "next/server"
import { notifyLeaveSubmitted } from "@/lib/workflow-emails"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import {
  buildHologramCode,
  calculateRequestedDays,
  isHrPlanningRole,
  isHrApproverRole,
  isHrLeaveOfficeRole,
  isRegionalHrOfficerRole,
  isHodRole,
  isStaffRole,
  HR_OFFICE_PENDING_STATUSES,
} from "@/lib/leave-planning"
import { DEFAULT_LEAVE_TYPES, getMaternityEntitlementDays } from "@/lib/leave-policy"
import {
  resolveEntitlementFromProfile,
  buildAnnualLeaveEntitlementSummary,
} from "@/lib/annual-leave-entitlement"
import { getNonRegionalAccountsDepartmentStaff, isAccountsExecutiveDepartmentHead, isHodExemptRole, resolveRegionalHrOffice, resolveSelfLeaveRoute, routeLeave } from "@/lib/hr-workflow"
import { resolveOwnedLocationIdsForRegionalManager, resolveOwnedLocationIdsForRegionalOffice } from "@/lib/regional-manager-scope"
import { isRegionalAnnualAwaitingHrReference, isRegionalManagerApprovalStageOpen, isRegionalManagerForwardedRequest } from "@/lib/regional-leave-queue"
import { hasAssignedReviewer, REVIEWER_LINKAGE_REQUIRED_MESSAGE } from "@/lib/reviewer-linkage"
import { isManagerLeaveCategory } from "@/lib/leave-memo-access"
import { isAnnualLeaveDeadlinePassed, isAnnualLeaveSubmissionAllowed, isTargetAnnualLeaveSubmission, readAnnualLeaveWindowSettings } from "@/lib/annual-leave-window"

function getActiveLeaveYearPeriod(referenceDate: Date = new Date()) {
  return String(referenceDate.getFullYear())
}

function getAllowedLeaveYearPeriods(referenceDate: Date = new Date(), forwardCount = 10) {
  const startYear = Number(getActiveLeaveYearPeriod(referenceDate))
  const periods: string[] = []
  for (let i = 0; i <= forwardCount; i += 1) {
    periods.push(String(startYear + i))
  }
  return periods
}

function normalizeLeaveYearPeriod(value: string | null | undefined) {
  const input = String(value || "").trim()
  const singleYear = input.match(/^(\d{4})(?:\/\d{4})?$/)
  return singleYear ? singleYear[1] : getActiveLeaveYearPeriod()
}

const EDITABLE_STATUSES = [
  "pending_manager_review",
  "manager_changes_requested",
  "manager_rejected",
  "pending_hod_review",
  "hod_changes_requested",
  "hod_rejected",
  "hr_rejected",
] as const

const OVERLAP_BLOCKING_STATUSES = [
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
  "pending_hr_records_reference",
  "pending_hr_leave_processing",
  "pending_regional_hr_review",
  "pending_regional_hr_office_review",
  "pending_regional_manager_approval",
  "approved",
  "hr_approved",
] as const

const DUPLICATE_BLOCKING_STATUSES = OVERLAP_BLOCKING_STATUSES

async function findDuplicateLeaveRequestForYear(
  admin: any,
  userId: string,
  leaveTypeKey: string,
  leaveYearPeriod: string,
) {
  const normalizedYear = normalizeLeaveYearPeriod(leaveYearPeriod)
  const { data, error } = await admin
    .from("leave_plan_requests")
    .select("id, status, leave_type_key, leave_year_period")
    .eq("user_id", userId)
    .in("leave_type_key", leaveTypeKey === "annual" ? ["annual", "annual_leave"] : [leaveTypeKey])
    .in("status", DUPLICATE_BLOCKING_STATUSES)
    .limit(50)

  if (error) throw error
  return (data || []).find((request: any) => normalizeLeaveYearPeriod(request.leave_year_period) === normalizedYear) || null
}

/**
 * Fetch an existing user profile or create a minimal one on first access.
 * Staff signature is not mandatory — a user can exist in Supabase Auth without
 * a pre-seeded user_profiles row. This helper ensures they always get a row.
 */
async function getOrCreateProfile(admin: any, user: any, selectCols: string) {
  const { data: profile, error } = await admin
    .from("user_profiles")
    .select(selectCols)
    .eq("id", user.id)
    .single()

  if (profile) return profile

  // No profile found — create a minimal one from auth metadata so the user can proceed.
  const rawName: string = user.user_metadata?.full_name || user.user_metadata?.name || ""
  const parts = rawName.trim().split(/\s+/)
  const firstName = parts[0] || (user.email || "User").split("@")[0]
  const lastName  = parts.slice(1).join(" ") || "Staff"
  // employee_id must be unique; use a short deterministic prefix from the UUID
  const tempEmployeeId = `TMP-${user.id.replace(/-/g, "").substring(0, 7).toUpperCase()}`

  const { data: created, error: createErr } = await admin
    .from("user_profiles")
    .upsert(
      {
        id:          user.id,
        email:       user.email,
        role:        "staff",
        first_name:  firstName,
        last_name:   lastName,
        employee_id: tempEmployeeId,
      },
      { onConflict: "id" }   // no-op if row already exists (race condition safety)
    )
    .select(selectCols)
    .single()

  if (created) return created

  // Last-resort in-memory fallback — never block the user entirely
  console.error("[getOrCreateProfile] Could not create profile:", createErr?.message)
  return { id: user.id, role: "staff", department_id: null, departments: null } as any
}

function normalizeRoleValue(role: string | null | undefined) {
  return String(role || "")
    .toLowerCase()
    .trim()
    .replace(/[-\s]+/g, "_")
}
function getTodayIsoDate() {
  const today = new Date()
  const year = today.getFullYear()
  const month = String(today.getMonth() + 1).padStart(2, "0")
  const day = String(today.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function isPastIsoDate(value: string | null | undefined) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) && String(value) < getTodayIsoDate()
}

function canBackdateLeaveApplication(role: string | null | undefined) {
  const normalized = normalizeRoleValue(role)
  return isHrLeaveOfficeRole(normalized) || ["regional_hr_leave_office", "regional_leave_office"].includes(normalized)
}

const LEAVE_APPROVED_BY_HOD_OR_RM_STATUSES = [
  "hod_approved",
  "manager_confirmed",
  "hr_office_forwarded",
  "hr_approved",
  "approved",
]

  async function validateDependentLeaveEligibility(admin: any, userId: string, leaveTypeKey: string, leaveYearPeriod: string) {
  if (["annual", "annual_leave"].includes(leaveTypeKey)) return null

  const processingYear = Number(String(leaveYearPeriod || "").slice(0, 4))
  const annualRequestWindowOpen = new Date() >= new Date("2027-01-01T00:00:00") && processingYear >= 2027
  const eligibleAnnualStatuses = annualRequestWindowOpen
    ? [...LEAVE_APPROVED_BY_HOD_OR_RM_STATUSES, "pending", "pending_hod", "pending_hod_review", "pending_manager_review", "manager_changes_requested", "hod_changes_requested"]
    : LEAVE_APPROVED_BY_HOD_OR_RM_STATUSES
  const { data: annualRequests, error } = await admin
    .from("leave_plan_requests")
    .select("leave_type_key, status, requested_days, adjusted_days, entitlement_days, leave_year_period")
    .eq("user_id", userId)
    .eq("is_archived", false)
    .eq("leave_year_period", leaveYearPeriod)
    .in("status", eligibleAnnualStatuses)

  if (error) throw error

  const approvedAnnualRequests = (annualRequests || []).filter((request: any) =>
  ["annual", "annual_leave"].includes(String(request.leave_type_key || "").toLowerCase()),
  )

  if (approvedAnnualRequests.length === 0) {
  return {
  code: annualRequestWindowOpen ? "ANNUAL_LEAVE_REQUEST_REQUIRED" : "ANNUAL_LEAVE_APPROVAL_REQUIRED",
  error: annualRequestWindowOpen
    ? "Submit your Annual Leave request first. Once it is on file, other leave types can be requested from 1 January 2027."
    : "Annual Leave must be submitted and approved by your HOD or Regional Manager before you can request any other leave type.",
  }
  }

  return null
}

function isSchemaIssue(error: any) {
  const code = error?.code || ""
  const message = String(error?.message || "")
  return code === "PGRST205" || code === "PGRST108" || code === "42P01" || code === "42703" || message.toLowerCase().includes("does not exist")
}

function getSchemaIssueMessage(error: any) {
  const code = error?.code || ""
  const message = String(error?.message || "")
  if (code === "PGRST205") {
    return "Leave planning advanced tables are still initializing. The module is running in compatibility mode."
  }
  if (code === "PGRST108") {
    return `Leave planning relationship metadata is still initializing (${message}). The module is running in compatibility mode.`
  }
  return "Leave planning schema is initializing. The module is running in compatibility mode."
}

function buildDegradedModeResponse(mode: "staff" | "loan_office" | "manager" | "hr" | "hr_office", warning: string) {
  if (mode === "manager") {
    return NextResponse.json({ mode: "manager", reviews: [], staggerReviews: [], degraded: true, warning }, { status: 200 })
  }
  if (mode === "hr_office") {
    return NextResponse.json({ mode: "hr_office", requests: [], myRequests: [], degraded: true, warning }, { status: 200 })
  }
  if (mode === "hr") {
    return NextResponse.json({ mode: "hr", requests: [], staggerRequests: [], degraded: true, warning }, { status: 200 })
  }
  return NextResponse.json({ mode: "staff", requests: [], staggerRequests: [], degraded: true, warning }, { status: 200 })
}

function handleMissingSchema(error: any) {
  if (!isSchemaIssue(error)) return null
  return NextResponse.json(
    {
      error:
        "Leave planning tables are not visible in API schema cache. Run scripts 038_leave_planning_2026_2027_workflow.sql and 039_leave_policy_catalog.sql, then reload Supabase API schema cache.",
      needsMigration: true,
      needsSchemaCacheRefresh: true,
    },
    { status: 503 },
  )
}

async function resolveManagerReviewers(admin: any, userId: string, departmentId: string | null) {
  const linkedReviewerIds: string[] = []
  const { data: staffProfile } = await admin
    .from("user_profiles")
    .select("assigned_location_id, role")
    .eq("id", userId)
    .maybeSingle()
  if (isHodExemptRole(staffProfile?.role)) return []
  const assignedLocationId = String(staffProfile?.assigned_location_id || "")
  if (!assignedLocationId) {
    console.warn("[v0] Refusing legacy reviewer fallback because staff location is unresolved", { userId })
    return []
  }
  const { data: linkages } = await admin
    .from("loan_hod_linkages")
    .select("hod_user_id")
    .eq("staff_user_id", userId)
    .limit(5000)

  const linkedHodIds = (linkages || [])
    .map((row: any) => String(row?.hod_user_id || ""))
    .filter(Boolean)
  const { data: linkedHodProfiles } = linkedHodIds.length
    ? await admin.from("user_profiles").select("id, role, department_id, assigned_location_id").in("id", linkedHodIds).eq("is_active", true)
    : { data: [] }
  const HOD_ROLES = [
    "department_head",
    "hod",
    "hr",
    "hr_executive",
    "hr_executive_officer",
    "manager_hr",
    "hr_manager",
    "director_hr",
    "hr_director",
    "accounts_executive",
    "transport_manager",
  ]

  const eligibleLinkedHodIds = new Set(
    (linkedHodProfiles || [])
.filter((profile: any) => {
    const reviewerRole = normalizeRoleValue(profile.role)
    // An active explicit staff-to-HOD linkage is the authoritative assignment.
    // Department/location equality is only relevant to the fallback below;
    // linked heads may legitimately cover staff in another location.
    return HOD_ROLES.includes(reviewerRole)
  })
  .map((profile: any) => String(profile.id)),
  )

  for (const reviewerId of linkedHodIds) {
    if (eligibleLinkedHodIds.has(reviewerId) && !linkedReviewerIds.includes(reviewerId)) {
      linkedReviewerIds.push(reviewerId)
    }
  }

  // HR Leave Office is intentionally not included. An explicit, active
  // linkage is authoritative: it is the administrator's assignment of the
  // reviewer, so do not discard it because the reviewer has a different
  // department, assigned location, or a display-form role value.
  if (linkedReviewerIds.length > 0) {
    const reviewers = (linkedHodProfiles || [])
      .filter((reviewer: any) => eligibleLinkedHodIds.has(String(reviewer.id)))
      .map((reviewer: any) => ({
        id: String(reviewer.id),
        role: String(reviewer.role || ""),
      }))

    if (reviewers.length > 0) return reviewers
  }

  const { data: reviewers } = await admin
    .from("user_profiles")
    .select("id, role, department_id, departments(name, code), assigned_location_id, geofence_locations!user_profiles_assigned_location_id_fkey(name)")
    .in("role", HOD_ROLES)
    .eq("is_active", true)

  return (reviewers || []).filter((reviewer: any) => {
    const reviewerRole = normalizeRoleValue(reviewer.role)
    if (!HOD_ROLES.includes(reviewerRole) || !reviewer.department_id || !departmentId || reviewer.department_id !== departmentId) return false
    if (reviewerRole !== "accounts_executive") return true
    const department = Array.isArray(reviewer.departments) ? reviewer.departments[0] : reviewer.departments
    const locations = reviewer.geofence_locations
    const location = Array.isArray(locations) ? locations[0] : locations
    return isAccountsExecutiveDepartmentHead({
      role: reviewer.role,
      departmentName: department?.name,
      departmentCode: department?.code,
      locationName: location?.name,
    })
  }).map((reviewer: any) => ({ id: String(reviewer.id), role: String(reviewer.role || "") }))
}

async function syncManagerReviews(admin: any, leavePlanRequestId: string, reviewers: Array<{ id: string; role: string }>) {
  const { error: deleteError } = await admin.from("leave_plan_reviews").delete().eq("leave_plan_request_id", leavePlanRequestId)
  if (deleteError) throw deleteError
  if (reviewers.length === 0) return

  const reviewRows = reviewers.map((reviewer) => ({
    leave_plan_request_id: leavePlanRequestId,
    reviewer_id: reviewer.id,
    reviewer_role: reviewer.role,
    decision: "pending",
  }))

  const { error: insertError } = await admin.from("leave_plan_reviews").insert(reviewRows)
  if (insertError) throw insertError
}

async function resolveEntitlementDays(admin: any, leaveTypeKey: string, leaveYearPeriod: string) {
  const normalizedLeaveTypeKey = String(leaveTypeKey || "annual").toLowerCase()
  try {
    const { data: policyRows, error: policyError } = await admin
      .from("leave_policy_catalog")
      .select("leave_type_key, entitlement_days, is_enabled")
      .eq("leave_year_period", leaveYearPeriod)
      .eq("leave_type_key", normalizedLeaveTypeKey)
      .limit(1)

    if (!policyError && policyRows && policyRows.length > 0) {
      const policy = policyRows[0] as any
      if (!policy.is_enabled) return { error: "Selected leave type is disabled by policy.", entitlementDays: null }
      return { entitlementDays: Number(policy.entitlement_days || 0), error: null }
    }
  } catch {
    // Use default fallback below.
  }

  const fallback = DEFAULT_LEAVE_TYPES.find((t) => t.leaveTypeKey === normalizedLeaveTypeKey)
  return { entitlementDays: fallback ? fallback.entitlementDays : null, error: null }
}

function formatMemoDate(value: string) {
  try {
    return new Date(value).toLocaleDateString("en-GH", {
      day: "2-digit",
      month: "long",
      year: "numeric",
    })
  } catch {
    return value
  }
}

function buildInitialLeaveMemoDraft(payload: {
  leaveTypeKey: string
  leaveYearPeriod: string
  preferredStartDate: string
  preferredEndDate: string
  requestedDays: number
  submittedAt: string
}) {
  const leaveTypeLabel = String(payload.leaveTypeKey || "annual")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase())

  const memoYear = leaveTypeLabel.toLowerCase() === "annual" ? String(new Date().getFullYear() + 1) : String(payload.leaveYearPeriod || "")
  const subject = `LEAVE REQUEST RECEIVED - ${leaveTypeLabel} (${memoYear})`
  const body = [
    "Your leave request has been received and is now in workflow review.",
    "",
    `Leave Type: ${leaveTypeLabel}`,
    `Requested Period: ${formatMemoDate(payload.preferredStartDate)} to ${formatMemoDate(payload.preferredEndDate)}`,
    `Requested Days: ${payload.requestedDays}`,
    `Submitted On: ${formatMemoDate(payload.submittedAt)}`,
    "",
    "Current Stage: Pending HOD/Manager Review",
    "",
    "This memo is generated automatically for your reference and for HR Leave Office records.",
  ].join("\n")

  return { subject, body }
}

function formatDateOnly(value: Date) {
  return value.toISOString().slice(0, 10)
}

function addDays(date: Date, days: number) {
  const copy = new Date(date)
  copy.setDate(copy.getDate() + days)
  return copy
}

function rangesOverlap(startA: Date, endA: Date, startB: Date, endB: Date) {
  return startA <= endB && startB <= endA
}

async function findOverlapSuggestion(
  admin: any,
  userId: string,
  requestedStartDate: string,
  requestedEndDate: string,
  durationDays: number,
  excludeRequestId?: string,
) {
  let query = admin
    .from("leave_plan_requests")
    .select("id, preferred_start_date, preferred_end_date, status")
    .eq("user_id", userId)
    .eq("is_archived", false)
    .in("status", [...OVERLAP_BLOCKING_STATUSES])
    .order("preferred_start_date", { ascending: true })

  if (excludeRequestId) {
    query = query.neq("id", excludeRequestId)
  }

  const { data: existingRows, error } = await query
  if (error) {
    throw error
  }

  const requestedStart = new Date(requestedStartDate)
  const requestedEnd = new Date(requestedEndDate)
  if (Number.isNaN(requestedStart.getTime()) || Number.isNaN(requestedEnd.getTime())) {
    return null
  }

  const ranges = (existingRows || [])
    .map((row: any) => ({
      id: String(row.id),
      status: String(row.status || ""),
      start: new Date(row.preferred_start_date),
      end: new Date(row.preferred_end_date),
    }))
    .filter((row: any) => !Number.isNaN(row.start.getTime()) && !Number.isNaN(row.end.getTime()))

  const firstConflict = ranges.find((row: any) => rangesOverlap(requestedStart, requestedEnd, row.start, row.end))
  if (!firstConflict) {
    return null
  }

  let candidateStart = addDays(firstConflict.end, 1)

  while (true) {
    const candidateEnd = addDays(candidateStart, Math.max(durationDays, 1) - 1)
    const blockingRange = ranges.find((row: any) => rangesOverlap(candidateStart, candidateEnd, row.start, row.end))
    if (!blockingRange) {
      return {
        conflict: {
          id: firstConflict.id,
          status: firstConflict.status,
          start_date: formatDateOnly(firstConflict.start),
          end_date: formatDateOnly(firstConflict.end),
        },
        suggested_start_date: formatDateOnly(candidateStart),
        suggested_end_date: formatDateOnly(candidateEnd),
      }
    }
    candidateStart = addDays(blockingRange.end, 1)
  }
}

async function findDuplicateLeaveRequest(
  admin: any,
  userId: string,
  leaveTypeKey: string,
  preferredStartDate: string,
  preferredEndDate: string,
  excludeRequestId?: string,
) {
  let query = admin
    .from("leave_plan_requests")
    .select("id, leave_type_key, preferred_start_date, preferred_end_date, status, submitted_at")
    .eq("user_id", userId)
    .eq("is_archived", false)
    .eq("leave_type_key", leaveTypeKey)
    .eq("preferred_start_date", preferredStartDate)
    .eq("preferred_end_date", preferredEndDate)
    .in("status", [...DUPLICATE_BLOCKING_STATUSES])
    .order("submitted_at", { ascending: false })
    .limit(1)

  if (excludeRequestId) {
    query = query.neq("id", excludeRequestId)
  }

  const { data, error } = await query
  if (error) throw error

  const existing = Array.isArray(data) ? data[0] : null
  if (!existing) return null

  return {
    id: String(existing.id),
    status: String(existing.status || ""),
    leave_type_key: String(existing.leave_type_key || leaveTypeKey),
    start_date: String(existing.preferred_start_date || preferredStartDate),
    end_date: String(existing.preferred_end_date || preferredEndDate),
    submitted_at: existing.submitted_at || null,
  }
}

async function findSameYearSameTypeRequest(
  admin: any,
  userId: string,
  leaveTypeKey: string,
  leaveYearPeriod: string,
  excludeRequestId?: string,
) {
  // Fetch all active requests of this leave type for this user in the same fiscal year
  let query = admin
    .from("leave_plan_requests")
    .select("id, leave_type_key, preferred_start_date, preferred_end_date, status, leave_year_period, submitted_at")
    .eq("user_id", userId)
    .eq("is_archived", false)
    .eq("leave_type_key", leaveTypeKey)
    .eq("leave_year_period", leaveYearPeriod)
    .in("status", [...DUPLICATE_BLOCKING_STATUSES])

  if (excludeRequestId) {
    query = query.neq("id", excludeRequestId)
  }

  const { data, error } = await query
  if (error) throw error

  if (!Array.isArray(data) || data.length === 0) return null

  // Return the first existing request (staff cannot have same leave type twice in same fiscal year)
  return {
    id: data[0].id,
    leave_type_key: data[0].leave_type_key,
    preferred_start_date: data[0].preferred_start_date,
    preferred_end_date: data[0].preferred_end_date,
    status: data[0].status,
  }
}

async function findSameMonthSameTypeRequest(
  admin: any,
  userId: string,
  leaveTypeKey: string,
  preferredStartDate: string,
  excludeRequestId?: string,
) {
  // Fetch all active requests of this leave type for this user (not archived)
  let query = admin
    .from("leave_plan_requests")
    .select("id, leave_type_key, preferred_start_date, preferred_end_date, status, submitted_at")
    .eq("user_id", userId)
    .eq("is_archived", false)
    .eq("leave_type_key", leaveTypeKey)
    .in("status", [...DUPLICATE_BLOCKING_STATUSES])
    .order("submitted_at", { ascending: false })

  if (excludeRequestId) {
    query = query.neq("id", excludeRequestId)
  }

  const { data, error } = await query
  if (error) throw error

  if (!Array.isArray(data) || data.length === 0) return null

  const newStart = new Date(preferredStartDate)
  if (Number.isNaN(newStart.getTime())) return null

  const newYear = newStart.getFullYear()
  const newMonth = newStart.getMonth()

  // Check if any existing request of the same type starts or ends in the same calendar month
  for (const row of data) {
    const rowStart = new Date(row.preferred_start_date)
    const rowEnd = new Date(row.preferred_end_date)
    if (Number.isNaN(rowStart.getTime())) continue

    const rowStartYear = rowStart.getFullYear()
    const rowStartMonth = rowStart.getMonth()
    const rowEndYear = rowEnd.getFullYear()
    const rowEndMonth = rowEnd.getMonth()

    // Conflict if the new request's month overlaps with any month the existing request spans
    const requestedYear = newStart.getFullYear()
    const requestedMonth = newStart.getMonth()

    // Build a set of months the existing request covers
    const existingStart = new Date(rowStart.getFullYear(), rowStart.getMonth(), 1)
    const existingEnd = new Date(rowEnd.getFullYear(), rowEnd.getMonth(), 1)
    let cursor = existingStart
    while (cursor <= existingEnd) {
      if (cursor.getFullYear() === requestedYear && cursor.getMonth() === requestedMonth) {
        return {
          id: String(row.id),
          status: String(row.status || ""),
          leave_type_key: String(row.leave_type_key || leaveTypeKey),
          start_date: String(row.preferred_start_date),
          end_date: String(row.preferred_end_date),
          submitted_at: row.submitted_at || null,
        }
      }
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1)
    }
  }

  return null
}

// PostgREST caps every response at 1000 rows, which silently truncated the
// All Requests list (1040+ annual leave requests showed as 1000). Page through
// the full result set instead of relying on a single response.
async function fetchAllPages(
  buildPage: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>,
  pageSize = 500,
): Promise<{ data: any[]; error: any }> {
  const rows: any[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildPage(from, from + pageSize - 1)
    if (error) return { data: rows, error }
    const page = data || []
    rows.push(...page)
    if (page.length < pageSize) break
  }
  return { data: rows, error: null }
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size))
  return chunks
}

async function fetchStaffLeaveHistory(admin: any, userIds: string[]) {
  const uniqueUserIds = [...new Set(userIds.filter(Boolean))]
  if (uniqueUserIds.length === 0) return {}

  // Chunk the id list so the PostgREST URL stays within length limits.
  const results = await Promise.all(
    chunkArray(uniqueUserIds, 150).map((ids) =>
      fetchAllPages((from, to) =>
        admin
          .from("leave_plan_requests")
          .select(`
      id,
      user_id,
      leave_type_key,
      preferred_start_date,
      preferred_end_date,
      adjusted_start_date,
      adjusted_end_date,
      requested_days,
      adjusted_days,
      entitlement_days,
      status,
      submitted_at,
      created_at,
      manager_recommendation,
      adjustment_reason,
      hr_approval_note,
      is_archived
    `)
          .in("user_id", ids)
          .order("submitted_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
      ),
    ),
  )
  const failed = results.find((r) => r.error)
  if (failed) throw failed.error
  const data = results.flatMap((r) => r.data)

  const historyByUser: Record<string, any[]> = {}
  for (const row of data || []) {
    const userId = String((row as any).user_id || "")
    if (!userId) continue
    if (!historyByUser[userId]) {
      historyByUser[userId] = []
    }
    if (historyByUser[userId].length < 8) {
      historyByUser[userId].push(row)
    }
  }

  return historyByUser
}

async function fetchHrOfficeAnalytics(admin: any) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const { data, error } = await fetchAllPages((from, to) =>
    admin
      .from("leave_plan_requests")
      .select(`
      id,
      status,
      workflow_stage,
      staff_category,
      leave_type_key,
      preferred_start_date,
      preferred_end_date,
      adjusted_start_date,
      adjusted_end_date,
      requested_days,
      adjusted_days,
      submitted_at,
      created_at,
      is_archived,
      user:user_profiles!leave_plan_requests_user_id_fkey (
  id,
  first_name,
  last_name,
  employee_id,
  position,
  departments(name, code),
        geofence_locations!user_profiles_assigned_location_id_fkey(name, address)
      )
    `)
      .eq("is_archived", false)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to),
  )

  if (error) throw error

  const rows = Array.isArray(data) ? data : []
  const outstanding = rows.filter((row: any) => (HR_OFFICE_PENDING_STATUSES as string[]).includes(String(row?.status || "")))
  const approved = rows.filter((row: any) => {
    if (String(row?.status || "") !== "hr_approved" && String(row?.status || "") !== "approved") return false
    return !isManagerLeaveCategory(row?.staff_category, row?.user?.position) || String(row?.workflow_stage || "") === "md_approved"
  })

  const onLeaveNow = approved.filter((row: any) => {
    const start = new Date(String(row?.adjusted_start_date || row?.preferred_start_date || ""))
    const end = new Date(String(row?.adjusted_end_date || row?.preferred_end_date || ""))
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false
    start.setHours(0, 0, 0, 0)
    end.setHours(23, 59, 59, 999)
    return start <= today && end >= today
  })

  const upcoming = approved.filter((row: any) => {
    const start = new Date(String(row?.adjusted_start_date || row?.preferred_start_date || ""))
    if (Number.isNaN(start.getTime())) return false
    start.setHours(0, 0, 0, 0)
    return start > today
  })

  const completed = approved.filter((row: any) => {
    const end = new Date(String(row?.adjusted_end_date || row?.preferred_end_date || ""))
    if (Number.isNaN(end.getTime())) return false
    end.setHours(23, 59, 59, 999)
    return end < today
  })

  const uniqueOnLeaveStaff = new Set(onLeaveNow.map((row: any) => String(row?.user?.id || "")).filter(Boolean)).size
  const uniqueUpcomingStaff = new Set(upcoming.map((row: any) => String(row?.user?.id || "")).filter(Boolean)).size
  const uniqueCompletedStaff = new Set(completed.map((row: any) => String(row?.user?.id || "")).filter(Boolean)).size

  const typeCountMap = new Map<string, { leave_type_key: string; total: number; on_leave_now: number; upcoming: number; completed: number }>()
  const locationCountMap = new Map<string, { name: string; total: number; on_leave_now: number; upcoming: number }>()

  for (const row of approved) {
    const typeKey = String(row?.leave_type_key || "annual")
    const typeEntry = typeCountMap.get(typeKey) || { leave_type_key: typeKey, total: 0, on_leave_now: 0, upcoming: 0, completed: 0 }
    typeEntry.total += 1
    if (onLeaveNow.some((item: any) => item.id === row.id)) typeEntry.on_leave_now += 1
    if (upcoming.some((item: any) => item.id === row.id)) typeEntry.upcoming += 1
    if (completed.some((item: any) => item.id === row.id)) typeEntry.completed += 1
    typeCountMap.set(typeKey, typeEntry)

    const locationName = String(
      row?.user?.geofence_locations?.name || row?.user?.departments?.name || "Unassigned Location",
    )
    const locationEntry = locationCountMap.get(locationName) || { name: locationName, total: 0, on_leave_now: 0, upcoming: 0 }
    locationEntry.total += 1
    if (onLeaveNow.some((item: any) => item.id === row.id)) locationEntry.on_leave_now += 1
    if (upcoming.some((item: any) => item.id === row.id)) locationEntry.upcoming += 1
    locationCountMap.set(locationName, locationEntry)
  }

  const currentLeaveRoster = onLeaveNow.slice(0, 8).map((row: any) => ({
    id: row.id,
    staff_name: [row?.user?.first_name, row?.user?.last_name].filter(Boolean).join(" ") || row?.user?.employee_id || "Staff",
    employee_id: row?.user?.employee_id || null,
    leave_type_key: row?.leave_type_key || "annual",
    start_date: row?.adjusted_start_date || row?.preferred_start_date || null,
    end_date: row?.adjusted_end_date || row?.preferred_end_date || null,
    days: Number(row?.adjusted_days || row?.requested_days || 0),
    location_name: row?.user?.geofence_locations?.name || row?.user?.departments?.name || "Unassigned Location",
  }))

  return {
    totals: {
      outstanding_requests: outstanding.length,
      approved_total: approved.length,
      staff_on_leave_now: uniqueOnLeaveStaff,
      staff_yet_to_enjoy: uniqueUpcomingStaff,
      staff_completed_leave: uniqueCompletedStaff,
      completed_leave_requests: completed.length,
    },
    outstanding_by_status: [
      {
        status: "hod_approved",
        total: outstanding.filter((row: any) => String(row?.status || "") === "hod_approved").length,
      },
      {
        status: "manager_confirmed",
        total: outstanding.filter((row: any) => String(row?.status || "") === "manager_confirmed").length,
      },
    ],
    leave_type_breakdown: Array.from(typeCountMap.values()).sort((a, b) => b.total - a.total),
    location_ranking: Array.from(locationCountMap.values()).sort((a, b) => b.total - a.total).slice(0, 8),
    current_leave_roster: currentLeaveRoster,
    records: [],
    daily_leave_counts: [],
    monthly_leave_counts: [],
  }
}

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const includeArchived = url.searchParams.get("includeArchived") === "true"

    const supabase = await createClient()
    const admin = await createAdminClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const profile = await getOrCreateProfile(admin, user, "id, role, department_id, departments(name, code), assigned_location_id, region_id, geofence_locations!user_profiles_assigned_location_id_fkey(name)")

    const role = normalizeRoleValue(profile.role)
    const departmentName = (profile as any)?.departments?.name || null
    const departmentCode = (profile as any)?.departments?.code || null
    const isAdmin = role === "admin" || role === "administrator"
    const isRegionalHr = isRegionalHrOfficerRole(role)
  const isHrOffice = isHrLeaveOfficeRole(role) || isRegionalHr || isAdmin
  const isHrApprover = isHrApproverRole(role, departmentName, departmentCode)
  const profileLocation = Array.isArray((profile as any).geofence_locations) ? (profile as any).geofence_locations[0] : (profile as any).geofence_locations
  const isAccountsExecutiveHod = isAccountsExecutiveDepartmentHead({ role, departmentName, departmentCode, locationName: profileLocation?.name })
  const isHr = isHrOffice || isHrApprover || isHrPlanningRole(role, departmentName, departmentCode)

    // Resolve HOD linkage early so HR users who are also linked as HODs can
    // receive the separate HOD review queue as well as their HR Office queue.
  const { data: earlyHodLinkRows } = await admin
    .from("loan_hod_linkages")
    .select("staff_user_id")
    .eq("hod_user_id", user.id)
    .limit(20)
  const linkedStaffIds = (earlyHodLinkRows || []).map((row: any) => String(row?.staff_user_id || "")).filter(Boolean)
  const { data: earlyHodProfile } = await admin
    .from("user_profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle()
  const isLinkedHodEarly =
    (["department_head", "hr_executive"].includes(normalizeRoleValue(earlyHodProfile?.role)) && linkedStaffIds.length > 0)
    || isAccountsExecutiveHod

    // ── HR Leave Office mode: sees HOD-approved requests, can adjust & forward ─
    // HR Leave Office users must always retain their office queue even when they
    // are also linked as a HOD. The HOD review queue is loaded separately; using
    // the linkage as a reason to skip this branch made their HR Office queue
    // appear empty while requests were still waiting at HR Leave Office.
    if (isHrOffice && (!isHrApprover || isAdmin)) {
      let officeQuery = admin
        .from("leave_plan_requests")
        .select(`
          *,
          user:user_profiles!leave_plan_requests_user_id_fkey (
            id, first_name, last_name, employee_id, position, staff_category, hod_id,
            date_of_appointment, hire_date, years_of_service, departments(name, code),
            assigned_location_id, region_id,
            geofence_locations!user_profiles_assigned_location_id_fkey(name, address)
          )
        `)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })

      if (!includeArchived) {
        officeQuery = officeQuery.eq("is_archived", false)
      }

      let regionalScopedStaffIds: string[] = []

      // Regional HR is the first stage for every regional leave type,
      // including Annual Leave. Resolve staff IDs first because PostgREST
      // nested relation predicates can silently return an empty queue.
      if (isRegionalHr) {
        officeQuery = officeQuery
          .eq("workflow_route", "regional")
          .in("status", ["pending_regional_hr_office_review", "pending_regional_hr_review", "pending_hod_review", "pending_hod", "submitted", "pending_review"])

        let scopedStaffQuery = admin.from("user_profiles").select("id").neq("id", user.id)
        const regionalOwnedLocationIds = isAdmin
          ? []
          : await resolveOwnedLocationIdsForRegionalOffice(admin, profile.assigned_location_id, profile.region_id)
        if (regionalOwnedLocationIds.length > 0) {
          scopedStaffQuery = scopedStaffQuery.in("assigned_location_id", regionalOwnedLocationIds)
        } else if (profile.region_id) {
          scopedStaffQuery = scopedStaffQuery.eq("region_id", profile.region_id)
        } else {
          scopedStaffQuery = scopedStaffQuery.eq("id", "00000000-0000-0000-0000-000000000000")
        }
        const { data: scopedStaff, error: scopedStaffError } = await scopedStaffQuery
        if (scopedStaffError) throw scopedStaffError
        regionalScopedStaffIds = (scopedStaff || []).map((row: any) => String(row.id)).filter(Boolean)
        officeQuery = officeQuery.in("user_id", regionalScopedStaffIds.length ? regionalScopedStaffIds : ["00000000-0000-0000-0000-000000000000"])
      }

      if (isAdmin && !includeArchived) {
        officeQuery = officeQuery.in("status", HR_OFFICE_PENDING_STATUSES as string[])
      }

      let requests: any[] | null = null
      let reqError: any = null
      try {
        const result = await fetchAllPages((from, to) =>
          officeQuery.order("id", { ascending: true }).range(from, to),
        )
        requests = result.data || []
        reqError = result.error
        if (reqError) {
          throw reqError
        }
      } catch (error) {
        // A large nested PostgREST response can surface as a generic
        // `TypeError: fetch failed` before Supabase returns a structured error.
        // Retry with the request rows only so Leave Center remains usable; the
        // reviewer queues still use the explicit user/location filters above.
        console.error("[v0] Leave planning nested query failed; retrying without profile embed", error)
        try {
          let fallbackQuery = admin
            .from("leave_plan_requests")
            .select("*")
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
          if (!includeArchived) fallbackQuery = fallbackQuery.eq("is_archived", false)
          if (isRegionalHr) {
            fallbackQuery = fallbackQuery
              .eq("workflow_route", "regional")
              .in("status", ["pending_regional_hr_office_review", "pending_regional_hr_review", "pending_hod_review", "pending_hod", "submitted", "pending_review"])
              .in("user_id", regionalScopedStaffIds.length ? regionalScopedStaffIds : ["00000000-0000-0000-0000-000000000000"])
          }
          const fallbackResult = await fetchAllPages((from, to) =>
            fallbackQuery.order("id", { ascending: true }).range(from, to),
          )
          requests = fallbackResult.data || []
          reqError = fallbackResult.error
          if (!reqError && requests.length > 0) {
            const fallbackUserIds = Array.from(new Set(requests.map((row: any) => String(row.user_id || "")).filter(Boolean)))
            if (fallbackUserIds.length > 0) {
              const { data: fallbackProfiles, error: fallbackProfilesError } = await admin
                .from("user_profiles")
                .select("id, first_name, last_name, employee_id, position, staff_category, date_of_appointment, hire_date, years_of_service, hod_id, departments(name, code)")
                .in("id", fallbackUserIds)
              if (!fallbackProfilesError && fallbackProfiles) {
                const fallbackProfilesById = Object.fromEntries(fallbackProfiles.map((profile: any) => [String(profile.id), profile]))
                requests = requests.map((row: any) => ({ ...row, user: fallbackProfilesById[String(row.user_id || "")] || null }))
              }
            }
          }
        } catch (fallbackError) {
          reqError = fallbackError
        }
      }

      // Admin All Requests is loaded separately by month and page after the
      // dashboard opens; keep the initial workflow response limited to queues.
      let allRegionalRequests: any[] = []
      if (!isAdmin && isRegionalHr && regionalScopedStaffIds.length > 0) {
        const regionalChunks = await Promise.all(
          chunkArray(regionalScopedStaffIds, 150).map((ids) =>
            fetchAllPages((from, to) =>
              admin
                .from("leave_plan_requests")
                .select(`
            *,
            user:user_profiles!leave_plan_requests_user_id_fkey (
              id, first_name, last_name, employee_id, position,
              departments(name, code),
              assigned_location_id, region_id,
              geofence_locations!user_profiles_assigned_location_id_fkey(name, address)
            )
          `)
                .eq("workflow_route", "regional")
                .or("is_archived.is.null,is_archived.eq.false")
                .in("user_id", ids)
                .order("created_at", { ascending: true })
                .order("id", { ascending: true })
                .range(from, to),
            ),
          ),
        )
        const regionalRowsError = regionalChunks.find((chunk) => chunk.error)?.error
        const regionalRows = regionalChunks
          .flatMap((chunk) => chunk.data)
.sort((a: any, b: any) => String(a.created_at || "").localeCompare(String(b.created_at || "")))

        if (regionalRowsError) throw regionalRowsError
        allRegionalRequests = regionalRows || []
      }

      if (reqError) {
        if (isSchemaIssue(reqError)) return buildDegradedModeResponse("hr_office", getSchemaIssueMessage(reqError))
        throw reqError
      }

      const officeRequests = requests || []
      const mainHodIds = Array.from(new Set(officeRequests
        .filter((row: any) => (HR_OFFICE_PENDING_STATUSES as string[]).includes(String(row?.status || "")) || String(row?.status || "") === "hr_office_forwarded")
        .map((row: any) => String(row?.hod_reviewer_id || row?.hod_user_id || row?.user?.hod_id || ""))
        .filter(Boolean)))
      const mainHodProfilesById: Record<string, any> = {}
      if (mainHodIds.length > 0) {
        try {
          const mainHodChunks = await Promise.all(
            chunkArray(mainHodIds, 150).map((ids) =>
              admin.from("user_profiles").select("id, first_name, last_name, position, departments(name, code), assigned_location_id, region_id, geofence_locations!user_profiles_assigned_location_id_fkey(name, address)").in("id", ids),
            ),
          )
          const mainHodError = mainHodChunks.find((chunk) => chunk.error)?.error
          if (mainHodError) throw mainHodError
          for (const hod of mainHodChunks.flatMap((chunk) => chunk.data || [])) {
            mainHodProfilesById[String(hod.id)] = hod
          }
        } catch (hodProfileError) {
          console.warn("[leave-planning] Unable to load primary HOD profiles for memo THRO defaults:", hodProfileError)
        }
      }
      requests = officeRequests.map((row: any) => {
        const mainHodId = String(row?.hod_reviewer_id || row?.hod_user_id || row?.user?.hod_id || "")
        return { ...row, primary_hod: mainHodProfilesById[mainHodId] || null }
      })

      const { data: myRequests } = await admin
        .from("leave_plan_requests")
        .select("*")
        .eq("user_id", user.id)
        .eq("is_archived", false)
        .order("created_at", { ascending: false })

      let analytics: any = {
        totals: { outstanding_requests: 0, approved_total: 0, staff_on_leave_now: 0, staff_yet_to_enjoy: 0, staff_completed_leave: 0, completed_leave_requests: 0 },
        outstanding_by_status: [],
        leave_type_breakdown: [],
        location_ranking: [],
        current_leave_roster: [],
        records: [],
        daily_leave_counts: [],
        monthly_leave_counts: [],
      }
      if (!isAdmin) {
        try {
          analytics = await fetchHrOfficeAnalytics(admin)
        } catch (analyticsError) {
          console.error("[v0] Leave planning analytics unavailable; continuing with empty analytics", analyticsError)
        }
      }

      // Fetch staff leave history so HR office can review prior leave taken
      const requestUserIds = Array.from(new Set((requests || []).map((r: any) => String(r.user_id || r.user?.id || "")).filter(Boolean)))
      let staffHistoryByUser: Record<string, any[]> = {}
      if (!isAdmin) {
        try {
          staffHistoryByUser = await fetchStaffLeaveHistory(admin, requestUserIds)
        } catch (historyError) {
          console.error("[v0] Leave planning staff history unavailable; continuing without history", historyError)
        }
      }

      // Fetch outstanding leave balances for all staff with pending requests
      // Get current and previous leave year periods
      const { data: policyData } = await admin
        .from("leave_policy_catalog")
        .select("leave_year_period")
        .eq("is_active_period", true)
        .limit(1)
        .single()
      
      const currentYearPeriod = policyData?.leave_year_period || "2026/2027"
      const staffIds = Array.from(new Set((requests || []).map((r: any) => r.user_id).filter(Boolean)))
      
      
      // Fetch outstanding balances for current AND previous year (in case staff data is from different periods)
      const outstandingChunks = await Promise.all(
        chunkArray(staffIds as string[], 150).map((ids) =>
          fetchAllPages((from, to) =>
            admin
              .from("outstanding_leave_balances")
              .select("user_id, carryover_to_next_year, leave_year_period, created_at")
              .in("user_id", ids)
              .order("created_at", { ascending: false })
              .order("user_id", { ascending: true })
              .range(from, to),
          ),
        ),
      )
      const outstandingRecords = outstandingChunks
        .flatMap((chunk) => chunk.data)
        .sort((a: any, b: any) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
      
      
      // Build map using most recent record for each user
      const outstandingLeaveMap = new Map<string, number>()
      const processedUsers = new Set<string>()
      ;(outstandingRecords || []).forEach((record: any) => {
        const userId = String(record.user_id)
        if (!processedUsers.has(userId)) {
          outstandingLeaveMap.set(userId, Number(record.carryover_to_next_year || 0))
          processedUsers.add(userId)
          console.log(`[v0] API: User ${userId.substring(0, 8)}... has ${record.carryover_to_next_year} carryover (period: ${record.leave_year_period})`)
        }
      })

      console.log("[v0] API: Outstanding map created with", outstandingLeaveMap.size, "users")

      return NextResponse.json({
        mode: "hr_office",
        requests: requests || [],
        allRequests: isAdmin || isRegionalHr ? allRegionalRequests : requests || [],
        myRequests: myRequests || [],
        analytics,
        outstandingLeaveMap: Object.fromEntries(outstandingLeaveMap),
        staffHistoryByUser,
      })
    }

    // ── Loan Office role: sees and manages their own leave requests ─────────────
    if (role === "loan_office" || (role === "hr_loan_office" || role === "leave_loan_officer") || role === "accounts_loan_office") {
      const { data: myReqs, error: myReqsErr } = await admin
        .from("leave_plan_requests")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })

      if (myReqsErr) {
        if (isSchemaIssue(myReqsErr)) return buildDegradedModeResponse("loan_office", getSchemaIssueMessage(myReqsErr))
        throw myReqsErr
      }

      const canViewNationwideAnnualLeave = ["loan_officer", "hr_loan_office"].includes(role)
      let nationwideRequests: any[] = []
      if (canViewNationwideAnnualLeave) {
        const result = await fetchAllPages((from, to) =>
          admin
            .from("leave_plan_requests")
            .select(`
              id, user_id, leave_type_key, status, workflow_route, workflow_stage,
              preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date,
              requested_days, adjusted_days, submitted_at, created_at, is_archived, memo_reference_locked,
              user:user_profiles!leave_plan_requests_user_id_fkey (
                id, first_name, last_name, employee_id, position,
                departments(name, code), assigned_location_id,
                geofence_locations!user_profiles_assigned_location_id_fkey(name, address)
              )
            `)
            .eq("is_archived", false)
            .order("created_at", { ascending: false })
            .range(from, to),
        )
        if (result.error) {
          if (isSchemaIssue(result.error)) return buildDegradedModeResponse("loan_office", getSchemaIssueMessage(result.error))
          throw result.error
        }
        nationwideRequests = result.data || []
      }

      return NextResponse.json({
        mode: "loan_office",
        myRequests: myReqs || [],
        requests: myReqs || [],
        allRequests: canViewNationwideAnnualLeave ? nationwideRequests : myReqs || [],
      })
    }

  // District Officers receive a read-only copy of every leave request filed
  // by staff assigned to their district, regardless of leave type or workflow.
  if (role === "district_officer") {
    let districtQuery = admin
      .from("leave_plan_requests")
      .select(`
        *,
        user:user_profiles!leave_plan_requests_user_id_fkey (
          id, first_name, last_name, employee_id, position,
          departments(name, code), assigned_location_id, region_id,
          geofence_locations!user_profiles_assigned_location_id_fkey(name, address)
        )
      `)
      .eq("is_archived", false)
      .order("created_at", { ascending: false })

    if (profile.assigned_location_id) {
      const { data: officerLocation, error: officerLocationError } = await admin
        .from("geofence_locations")
        .select("id, name")
        .eq("id", profile.assigned_location_id)
        .maybeSingle()
      if (officerLocationError) throw officerLocationError

      const locationIds = new Set<string>([String(profile.assigned_location_id)])
      const { data: childLocations, error: childLocationsError } = await admin
        .from("geofence_locations")
        .select("id")
        .eq("parent_location_id", profile.assigned_location_id)
      if (childLocationsError) throw childLocationsError
      for (const location of childLocations || []) locationIds.add(String(location.id))

      // Some legacy facility records (for example KAASE INLAND PORT) were
      // created as separate regional-office rows without parent_location_id.
      // Include only same-base-name locations so the DO sees that district's
      // staff without gaining access to unrelated locations.
      const baseName = String(officerLocation?.name || "")
        .replace(/\\b(district|district office)\\b/gi, "")
        .trim()
        .split(/\\s+/)[0]
        ?.toLowerCase()
      if (baseName) {
        const { data: relatedLocations, error: relatedLocationsError } = await admin
          .from("geofence_locations")
          .select("id, name")
          .ilike("name", `${baseName}%`)
        if (relatedLocationsError) throw relatedLocationsError
        for (const location of relatedLocations || []) {
          const normalized = String(location.name || "").toLowerCase()
          if (normalized.startsWith(`${baseName} `)) locationIds.add(String(location.id))
        }
      }

      const { data: districtStaff, error: districtStaffError } = await admin
        .from("user_profiles")
        .select("id")
        .in("assigned_location_id", Array.from(locationIds))
        .neq("id", user.id)
      if (districtStaffError) throw districtStaffError
      const ids = (districtStaff || []).map((row: any) => String(row.id)).filter(Boolean)
      districtQuery = districtQuery.in("user_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"])
    } else {
      districtQuery = districtQuery.in("user_id", ["00000000-0000-0000-0000-000000000000"])
    }

    const { data: districtRequests, error: districtRequestsError } = await districtQuery
    if (districtRequestsError) throw districtRequestsError
    return NextResponse.json({
      mode: "district_officer",
      requests: districtRequests || [],
      allRequests: districtRequests || [],
      myRequests: [],
    })
  }

  if (isStaffRole(role)) {
  const { data, error } = await admin
        .from("leave_plan_requests")
        .select("*")
        .eq("user_id", user.id)
        .eq("is_archived", false)
        .order("created_at", { ascending: false })

      if (error) {
        if (isSchemaIssue(error)) {
          return buildDegradedModeResponse("staff", getSchemaIssueMessage(error))
        }
        throw error
      }

      const { data: stagger, error: staggerError } = await admin
        .from("leave_plan_stagger_requests")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })

      if (staggerError) {
        if (isSchemaIssue(staggerError)) {
          return buildDegradedModeResponse("staff", getSchemaIssueMessage(staggerError))
        }
        throw staggerError
      }

      const staffRequests = data || []
      return NextResponse.json({
        mode: "staff",
        requests: staffRequests,
        myRequests: staffRequests,
        staggerRequests: stagger || [],
      })
    }

  // Admin sees ALL HOD reviews nationwide; regular managers see only their assigned reviews
  if ((isAdmin || isHodRole(role) || isLinkedHodEarly)) {
      let nonArchivedReviews: any[] = []
      const isRegionalManagerReviewer = ["regional_manager", "regional_manager_officer"].includes(role)
      const regionalManagerOwnedLocationIds = isRegionalManagerReviewer
        ? await resolveOwnedLocationIdsForRegionalManager(admin, user.id, profile.assigned_location_id, profile.region_id)
        : []
      const regionalManagerLinkedStaffIds = new Set<string>()
      if (isRegionalManagerReviewer) {
        const { data: linkedStaffRows, error: linkedStaffError } = await admin
          .from("loan_hod_linkages")
          .select("staff_user_id")
          .eq("hod_user_id", user.id)
        if (linkedStaffError) throw linkedStaffError
        for (const row of linkedStaffRows || []) {
          if (row.staff_user_id) regionalManagerLinkedStaffIds.add(String(row.staff_user_id))
        }
      }

      // Admin sees ALL pending HOD requests nationwide (directly from leave_plan_requests)
      if (isAdmin) {
        console.log("[v0] Admin HOD query: Fetching all pending requests...")
        const { data: allPendingRequests, error: allError } = await admin
          .from("leave_plan_requests")
          .select(`
            id,
            leave_year_period,
              preferred_start_date,
              preferred_end_date,
              adjusted_start_date,
              adjusted_end_date,
              adjusted_days,
              leave_type_key,
              workflow_route,
              workflow_stage,
              entitlement_days,
              requested_days,
              reason,
              status,
              hod_decision,
              memo_reference,
              is_archived,
              submitted_at,
              hod_reviewer_name,
            hod_reviewed_at,
            user:user_profiles!leave_plan_requests_user_id_fkey (
              id,
              first_name,
              last_name,
              employee_id,
              position,
              departments(name, code),
              geofence_locations!user_profiles_assigned_location_id_fkey(name)
            )
          `)
          .in("status", ["pending_hod_review", "hod_pending", "submitted", "pending"])
          .eq("is_archived", false)
          .order("submitted_at", { ascending: false })

        if (allError) {
          console.error("[v0] Error fetching all pending requests for admin:", allError)
        } else {
          console.log("[v0] Admin found pending requests:", allPendingRequests?.length || 0)
          // Transform to match the review structure expected by frontend
          nonArchivedReviews = (allPendingRequests || []).map((req: any) => ({
            id: `admin-view-${req.id}`,
            decision: null,
            recommendation: null,
            reviewed_at: null,
            reviewer_id: null,
            leave_plan_request: req,
          }))
        }
      } else {
        // Regular HOD/RM - only see their assigned reviews
        const reviewsQuery = admin
          .from("leave_plan_reviews")
          .select(`
            id,
            decision,
            recommendation,
            reviewed_at,
            reviewer_id,
            leave_plan_request:leave_plan_requests!leave_plan_reviews_leave_plan_request_id_fkey (
              id,
              leave_year_period,
              preferred_start_date,
              preferred_end_date,
              adjusted_start_date,
              adjusted_end_date,
              adjusted_days,
              leave_type_key,
              workflow_route,
              workflow_stage,
              regional_hr_office_user_id,
              hr_office_reviewer_id,
              hr_office_reviewer_name,
              hr_office_reviewed_at,
              hod_reviewer_id,
              hod_reviewer_name,
              hod_reviewed_at,
              regional_manager_user_id,
              regional_manager_id,
              regional_manager_name,
              regional_manager_approved_at,
              regional_manager_approval_note,
              memo_reference,
              memo_draft_subject,
              memo_draft_body,
              memo_draft_cc,
              memo_draft_last_edited_at,
              memo_draft_last_edited_by,
              memo_draft_last_edited_role,
              entitlement_days,
              requested_days,
              adjustment_reason,
              adjustment_breakdown,
              travelling_days_added,
              prior_leave_days_deducted,
              holiday_days_deducted,
              outstanding_leave_days_added,
              reason,
              status,
              hod_decision,
              is_archived,
              submitted_at,
              user:user_profiles!leave_plan_requests_user_id_fkey (
                id,
                first_name,
                last_name,
                employee_id,
                position,
                staff_category,
                date_of_appointment,
                years_of_service,
                assigned_location_id,
                region_id,
                departments(name, code),
                geofence_locations!user_profiles_assigned_location_id_fkey(name)
              )
            )
          `)
          .order("created_at", { ascending: false })
          .eq("reviewer_id", user.id)

        const { data, error } = await reviewsQuery

        if (error) {
          if (isSchemaIssue(error)) {
            return buildDegradedModeResponse("manager", getSchemaIssueMessage(error))
          }
          throw error
        }

        nonArchivedReviews = (data || [])
          .filter((row: any) => {
            const request = row?.leave_plan_request
            if (!request || request.is_archived) return false
            if (!isRegionalManagerReviewer) return true
            const staffLocationId = String(request.user?.assigned_location_id || "")
            const staffRegionId = String(request.user?.region_id || "")
            const staffId = String(request.user?.id || "")
            const explicitlyLinked = regionalManagerLinkedStaffIds.has(staffId)
            return String(request.workflow_route || "").toLowerCase() === "regional" && (
              explicitlyLinked ||
              (staffLocationId && regionalManagerOwnedLocationIds.includes(staffLocationId)) ||
              (profile.region_id && staffRegionId === String(profile.region_id))
            )
          })
          .map((row: any) => isRegionalManagerReviewer && isRegionalManagerApprovalStageOpen(row?.leave_plan_request)
            ? { ...row, decision: "pending", recommendation: null, reviewed_at: null }
            : row)

        // Regional HR may have forwarded older requests before the manager
        // review assignment row was created. Recover those requests directly
        // from the regional status so they do not disappear from the manager's
        // queue. New forwards still create the normal review row.
        if (["regional_manager", "regional_manager_officer"].includes(role)) {
          let regionalPendingQuery = admin
            .from("leave_plan_requests")
            .select(`
              id,
              leave_year_period,
              preferred_start_date,
              preferred_end_date,
              adjusted_start_date,
              adjusted_end_date,
              adjusted_days,
              leave_type_key,
              entitlement_days,
              requested_days,
              reason,
              status,
              workflow_route,
              workflow_stage,
              regional_hr_office_user_id,
              regional_manager_user_id,
              regional_manager_id,
              regional_manager_approved_at,
              memo_reference,
              memo_draft_subject,
              memo_draft_body,
              memo_draft_cc,
              memo_draft_last_edited_at,
              memo_draft_last_edited_by,
              memo_draft_last_edited_role,
              adjustment_reason,
              adjustment_breakdown,
              travelling_days_added,
              prior_leave_days_deducted,
              holiday_days_deducted,
              outstanding_leave_days_added,
              hod_decision,
              is_archived,
              submitted_at,
              manager_recommendation,
              user:user_profiles!leave_plan_requests_user_id_fkey (
                id,
                first_name,
                last_name,
                employee_id,
                position,
                staff_category,
                date_of_appointment,
                years_of_service,
                departments(name, code),
                assigned_location_id,
                region_id,
                geofence_locations!user_profiles_assigned_location_id_fkey(name)
              )
            `)
            .eq("workflow_route", "regional")
            .or("status.eq.pending_regional_manager_approval,workflow_stage.eq.pending_regional_manager_approval,status.eq.pending_regional_hr_review,status.eq.pending_regional_hr_office_review,status.eq.regional_hr_office_review,workflow_stage.eq.regional_hr_review,workflow_stage.eq.pending_regional_hr_office_review,status.eq.approved,status.eq.regional_manager_approved,status.eq.regional_rejected,status.eq.manager_rejected,status.eq.hod_changes_requested,status.eq.hod_rejected,regional_manager_approved_at.not.is.null")
            .eq("is_archived", false)

          const ownedLocationIds = regionalManagerOwnedLocationIds
          let scopedStaffIds: string[] = []
          if (ownedLocationIds.length > 0) {
            const { data: scopedStaff, error: scopedStaffError } = await admin
              .from("user_profiles")
              .select("id")
              .in("assigned_location_id", ownedLocationIds)
            if (scopedStaffError) throw scopedStaffError
            scopedStaffIds = (scopedStaff || []).map((row: any) => String(row.id)).filter(Boolean)
          } else if (profile.region_id) {
            const { data: scopedStaff, error: scopedStaffError } = await admin
              .from("user_profiles")
              .select("id")
              .eq("region_id", profile.region_id)
            if (scopedStaffError) throw scopedStaffError
            scopedStaffIds = (scopedStaff || []).map((row: any) => String(row.id)).filter(Boolean)
          }
          scopedStaffIds = Array.from(new Set([...scopedStaffIds, ...regionalManagerLinkedStaffIds]))
          regionalPendingQuery = regionalPendingQuery.in(
            "user_id",
            scopedStaffIds.length ? scopedStaffIds : ["00000000-0000-0000-0000-000000000000"],
          )

          const { data: regionalPending, error: regionalPendingError } = await regionalPendingQuery
          if (regionalPendingError) throw regionalPendingError
          const existingIds = new Set(nonArchivedReviews.map((row: any) => String(row?.leave_plan_request?.id || "")))
          const recoveredReviews = (regionalPending || [])
            .filter((request: any) => (
              isRegionalManagerForwardedRequest(request) || isRegionalAnnualAwaitingHrReference(request)
            ) && !existingIds.has(String(request.id)))
            .map((request: any) => {
              const status = String(request.status || "").toLowerCase().replace(/[-\s]+/g, "_")
              const storedDecision = String(request.hod_decision || "").toLowerCase()
              const decision = storedDecision || (
                ["approved", "regional_manager_approved"].includes(status) || request.regional_manager_approved_at
                  ? "approved"
                  : ["regional_rejected", "manager_rejected", "hod_rejected"].includes(status)
                    ? "rejected"
                    : status === "hod_changes_requested"
                      ? "changes_requested"
                      : "pending"
              )
              return {
                id: `recovered-regional-${request.id}`,
                decision,
                recommendation: request.manager_recommendation || null,
                reviewed_at: request.regional_manager_approved_at || null,
                reviewer_id: user.id,
                leave_plan_request: request,
              }
            })
          nonArchivedReviews = [...recoveredReviews, ...nonArchivedReviews]
        }

        // Recover legacy HOD requests whose review row was omitted by older
        // department/location matching. A direct active linkage grants visibility
        // only for the non-regional HOD stage; regional requests remain on their
        // assigned Regional HR -> Regional Manager route.
        if (!["regional_manager", "regional_manager_officer"].includes(role)) {
          const { data: linkedHodRows, error: linkedHodError } = await admin
            .from("loan_hod_linkages")
            .select("staff_user_id")
            .eq("hod_user_id", user.id)
            .limit(5000)
          if (linkedHodError) throw linkedHodError
          const linkedLegacyStaffIdSet = new Set((linkedHodRows || []).map((row: any) => String(row?.staff_user_id || "")).filter(Boolean))
          if (isAccountsExecutiveHod) {
            const accountsDepartmentStaff = await getNonRegionalAccountsDepartmentStaff(admin, (profile as any).department_id, user.id)
            for (const staff of accountsDepartmentStaff) linkedLegacyStaffIdSet.add(String(staff.id))
          }
          const linkedLegacyStaffIds = Array.from(linkedLegacyStaffIdSet)

          if (linkedLegacyStaffIds.length > 0) {
            const { data: linkedPendingRequests, error: linkedRequestsError } = await admin
              .from("leave_plan_requests")
              .select(`
                id, leave_year_period, preferred_start_date, preferred_end_date,
                adjusted_start_date, adjusted_end_date, adjusted_days, leave_type_key,
                workflow_route, workflow_stage, entitlement_days, requested_days,
                reason, status, memo_reference, is_archived, submitted_at,
                user:user_profiles!leave_plan_requests_user_id_fkey (
                  id, first_name, last_name, employee_id, position,
                  departments(name, code),
                  geofence_locations!user_profiles_assigned_location_id_fkey(name)
                )
              `)
              .in("user_id", linkedLegacyStaffIds)
              .eq("workflow_route", "legacy")
              .in("status", ["pending_hod_review", "pending_manager_review"])
              .eq("is_archived", false)
              .order("submitted_at", { ascending: false })
            if (linkedRequestsError) throw linkedRequestsError

            const assignedRequestIds = new Set(nonArchivedReviews.map((row: any) => String(row?.leave_plan_request?.id || "")))
            const recoveredLinkedReviews = (linkedPendingRequests || [])
              .filter((leaveRequest: any) => !assignedRequestIds.has(String(leaveRequest.id)))
              .map((leaveRequest: any) => ({
                id: `recovered-linked-hod-${leaveRequest.id}`,
                decision: "pending",
                recommendation: null,
                reviewed_at: null,
                reviewer_id: user.id,
                leave_plan_request: leaveRequest,
              }))
            nonArchivedReviews = [...recoveredLinkedReviews, ...nonArchivedReviews]
          }
        }
      }

      const { data: staggerReviews, error: staggerError } = await admin
        .from("leave_plan_stagger_reviews")
        .select(`
          id,
          decision,
          recommendation,
          reviewed_at,
          stagger_request:leave_plan_stagger_requests!leave_plan_stagger_reviews_leave_plan_stagger_request_id_fkey (
            id,
            leave_plan_request_id,
            leave_type_key,
            entitlement_days,
            requested_start_date,
            requested_end_date,
            reason,
            status,
            submitted_at,
            user:user_profiles!leave_plan_stagger_requests_user_id_fkey (
              id,
              first_name,
              last_name,
              employee_id,
              departments(name, code)
            )
          )
        `)
        .eq("reviewer_id", user.id)
        .order("created_at", { ascending: false })

      if (staggerError) {
        if (isSchemaIssue(staggerError)) {
          return buildDegradedModeResponse("manager", getSchemaIssueMessage(staggerError))
        }
        throw staggerError
      }

      // Also fetch this user's own leave plan requests (they can apply for themselves too)
      const { data: myRequests } = await admin
        .from("leave_plan_requests")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })

      const { data: myStaggerRequests } = await admin
        .from("leave_plan_stagger_requests")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })

      const reviewUserIds = (nonArchivedReviews || [])
        .map((row: any) => String(row?.leave_plan_request?.user?.id || ""))
        .filter(Boolean)
      const staffHistoryByUser = await fetchStaffLeaveHistory(admin, reviewUserIds)

      return NextResponse.json({
        mode: "manager",
        reviews: nonArchivedReviews,
        staggerReviews: staggerReviews || [],
        myRequests: myRequests || [],
        myStaggerRequests: myStaggerRequests || [],
        staffHistoryByUser,
      })
    }

    if (isHr) {
      const { data, error } = await fetchAllPages((from, to) =>
        admin
          .from("leave_plan_requests")
          .select(`
          *,
          user:user_profiles!leave_plan_requests_user_id_fkey (
            id,
            first_name,
            last_name,
            employee_id,
            departments(name, code)
          )
        `)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
      )

      if (error) {
        if (isSchemaIssue(error)) {
          return buildDegradedModeResponse("hr", getSchemaIssueMessage(error))
        }
        throw error
      }

      const { data: stagger, error: staggerError } = await admin
        .from("leave_plan_stagger_requests")
        .select(`
          id,
          leave_plan_request_id,
          user_id,
          leave_type_key,
          entitlement_days,
          requested_start_date,
          requested_end_date,
          reason,
          status,
          manager_recommendation,
          hr_response_letter,
          user_signature_mode,
          user_signature_text,
          user_signature_image_url,
          user_signature_data_url,
          user_signature_hologram_code,
          hr_signature_mode,
          hr_signature_text,
          hr_signature_image_url,
          hr_signature_data_url,
          hr_signature_hologram_code,
          submitted_at,
          created_at,
          updated_at,
          user:user_profiles!leave_plan_stagger_requests_user_id_fkey (
            id,
            first_name,
            last_name,
            employee_id,
            departments(name, code)
          )
        `)
        .order("created_at", { ascending: false })

      if (staggerError) {
        if (isSchemaIssue(staggerError)) {
          return buildDegradedModeResponse("hr", getSchemaIssueMessage(staggerError))
        }
        throw staggerError
      }

      // Also fetch this admin/HR user's own leave plan requests
      const { data: myRequests } = await admin
        .from("leave_plan_requests")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })

      const { data: myStaggerRequests } = await admin
        .from("leave_plan_stagger_requests")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })

      const requestUserIds = (data || []).map((row: any) => String(row?.user?.id || row?.user_id || "")).filter(Boolean)
      const staffHistoryByUser = await fetchStaffLeaveHistory(admin, requestUserIds)

      const analytics = await fetchHrOfficeAnalytics(admin)

      // Enrich each request with its assigned HOD reviewer names
      const requestIds = (data || []).map((r: any) => r.id).filter(Boolean)
      const hodReviewerMap: Map<string, string[]> = new Map()
      if (requestIds.length > 0) {
        const reviewChunks = await Promise.all(
          chunkArray(requestIds as string[], 150).map((ids) =>
            fetchAllPages((from, to) =>
              admin
                .from("leave_plan_reviews")
                .select("id, leave_plan_request_id, reviewer_id")
                .in("leave_plan_request_id", ids)
                .order("id", { ascending: true })
                .range(from, to),
            ),
          ),
        )
        const reviewRows = reviewChunks.flatMap((chunk) => chunk.data)

        const reviewerIds = [...new Set((reviewRows || []).map((r: any) => r.reviewer_id).filter(Boolean))] as string[]
        if (reviewerIds.length > 0) {
          const reviewerProfiles = (
            await Promise.all(
              chunkArray(reviewerIds, 150).map(async (ids) => {
                const { data: profiles } = await admin
                  .from("user_profiles")
                  .select("id, first_name, last_name")
                  .in("id", ids)
                return profiles || []
              }),
            )
          ).flat()

          const profileMap = new Map((reviewerProfiles || []).map((p: any) => [p.id, `${p.first_name || ""} ${p.last_name || ""}`.trim()]))
          for (const row of (reviewRows || [])) {
            const name = profileMap.get(row.reviewer_id) || ""
            if (!name) continue
            if (!hodReviewerMap.has(row.leave_plan_request_id)) hodReviewerMap.set(row.leave_plan_request_id, [])
            hodReviewerMap.get(row.leave_plan_request_id)!.push(name)
          }
        }
      }

      const enrichedData = (data || []).map((r: any) => ({
        ...r,
        hod_reviewers: hodReviewerMap.get(r.id) || [],
      }))

      return NextResponse.json({
        mode: "hr",
        requests: enrichedData,
        staggerRequests: stagger || [],
        myRequests: myRequests || [],
        myStaggerRequests: myStaggerRequests || [],
        staffHistoryByUser,
        analytics,
      })
    }

    const { data: myRequests, error: myRequestsError } = await admin
      .from("leave_plan_requests")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })

    if (myRequestsError) {
      if (isSchemaIssue(myRequestsError)) {
        return buildDegradedModeResponse("staff", getSchemaIssueMessage(myRequestsError))
      }
      throw myRequestsError
    }

    const { data: myStaggerRequests, error: myStaggerRequestsError } = await admin
      .from("leave_plan_stagger_requests")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })

    if (myStaggerRequestsError) {
      if (isSchemaIssue(myStaggerRequestsError)) {
        return buildDegradedModeResponse("staff", getSchemaIssueMessage(myStaggerRequestsError))
      }
      throw myStaggerRequestsError
    }

    return NextResponse.json({
      mode: "staff",
      requests: myRequests || [],
      myRequests: myRequests || [],
      myStaggerRequests: myStaggerRequests || [],
    })
  } catch (error) {
    const errMsg =
      error instanceof Error
        ? error.message
        : (() => {
            try {
              return JSON.stringify(error)
            } catch {
              return String(error)
            }
          })() || "Unknown error"
    console.error("[v0] Leave planning GET error:", error)
    return NextResponse.json({ error: `Failed to load leave planning data: ${errMsg}` }, { status: 500 })
  }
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

  const profile = await getOrCreateProfile(
  admin, user,
  "id, role, department_id, region_id, assigned_location_id, staff_category, date_of_appointment, years_of_service, first_name, last_name, employee_id, position, geofence_locations!user_profiles_assigned_location_id_fkey(name)"
  )

  if (normalizeRoleValue((profile as any)?.role) !== "admin") {
    try {
      if (!(await hasAssignedReviewer(admin, user.id))) {
        return NextResponse.json({ error: REVIEWER_LINKAGE_REQUIRED_MESSAGE, code: "REVIEWER_LINKAGE_REQUIRED" }, { status: 403 })
      }
    } catch (linkageError: any) {
      console.error("[v0] Unable to verify leave reviewer linkage:", linkageError?.message)
      return NextResponse.json({ error: "Reviewer assignment could not be verified. Please try again later." }, { status: 503 })
    }
  }

  // The request is accepted only after an HOD or Regional Manager linkage
  // has been verified. The profile and location then determine the route.

    const body = await request.json()
    const {
      leave_year_period,
      preferred_start_date,
      preferred_end_date,
      leave_type,
      reason,
      user_signature_mode,
      user_signature_text,
      user_signature_image_url,
      user_signature_data_url,
      maternity_delivery_type,
      delivery_date,
      medical_report_url,
    } = body

    if (!preferred_start_date || !preferred_end_date) {
      return NextResponse.json({ error: "Start and end dates are required." }, { status: 400 })
    }
    if (!canBackdateLeaveApplication((profile as any)?.role) && isPastIsoDate(preferred_start_date)) {
      return NextResponse.json({ error: "Staff cannot submit leave for past dates. Contact the HR Leave Office for backdated leave entry." }, { status: 400 })
    }

    const selectedLeaveYearPeriod = normalizeLeaveYearPeriod(leave_year_period)
    const allowedPeriods = getAllowedLeaveYearPeriods()
  if (!allowedPeriods.includes(selectedLeaveYearPeriod)) {
  return NextResponse.json(
  { error: `Unsupported leave year period. Choose one of: ${allowedPeriods.join(", ")}` },
  { status: 400 },
  )
  }
  
  const leaveTypeKey = String(leave_type || "annual").toLowerCase().replace(/[-\s]+/g, "_")
  const annualPlanningYear = new Date().getFullYear() + 1
  if (["annual", "annual_leave"].includes(leaveTypeKey) && isAnnualLeaveDeadlinePassed() && isTargetAnnualLeaveSubmission(selectedLeaveYearPeriod, preferred_start_date)) {
    try {
      const windowSettings = await readAnnualLeaveWindowSettings(admin)
      if (!isAnnualLeaveSubmissionAllowed(windowSettings, selectedLeaveYearPeriod, preferred_start_date)) {
        return NextResponse.json(
          { error: "The 2027 annual leave submission deadline has passed. An administrator must reopen the submission window before staff can submit this plan.", code: "ANNUAL_LEAVE_WINDOW_CLOSED", leaveYear: "2027" },
          { status: 423 },
        )
      }
    } catch (windowError) {
      console.error("[leave-planning] Annual submission window could not be verified:", windowError)
      return NextResponse.json({ error: "Annual leave submissions are temporarily unavailable while the submission window is verified." }, { status: 503 })
    }
  }
  if (leaveTypeKey === "annual") {
    const annualStart = `${annualPlanningYear}-01-01`
    const annualEnd = `${annualPlanningYear}-12-31`
    // Annual leave must begin within the selected planning year. The leave
    // period may finish in the following year when the return date crosses
    // 31 December (for example, 16 Dec 2027 through 18 Jan 2028).
    if (preferred_start_date < annualStart || preferred_start_date > annualEnd || preferred_end_date < preferred_start_date) {
      return NextResponse.json({ error: `Annual leave must start between 1 January and 31 December ${annualPlanningYear}; the return date may fall in the following year.` }, { status: 400 })
    }
  }
  const dependentLeaveEligibility = await validateDependentLeaveEligibility(
    admin,
    user.id,
    leaveTypeKey,
    selectedLeaveYearPeriod,
  )
  if (dependentLeaveEligibility) {
    return NextResponse.json(dependentLeaveEligibility, { status: 400 })
  }

  if (["maternity", "paternity"].includes(leaveTypeKey) && preferred_start_date !== delivery_date) {
      return NextResponse.json({ error: "For maternity leave, the start date must equal the date of delivery." }, { status: 400 })
    }
  if (["maternity", "paternity"].includes(leaveTypeKey) && !String(medical_report_url || "").trim()) {
  return NextResponse.json({ error: `A supporting medical attachment is mandatory for ${leaveTypeKey} leave.` }, { status: 400 })
  }
    const requestedDays = calculateRequestedDays(preferred_start_date, preferred_end_date)

    // ── Annual leave: use per-staff entitlement engine ─────────────────────
    // For all other leave types, fall back to policy catalog as before.
    let annualLeaveSnapshot: {
      annualLeaveDays: number | null
      travelDays: number | null
      staffCategory: string | null
      yearsOfServiceAtSubmission: number | null
      totalEntitlement: number | null
      tierLabel: string | null
      validationStatus: "Approved Entitlement" | "Exceeds Entitlement" | null
    } = {
      annualLeaveDays: null,
      travelDays: null,
      staffCategory: null,
      yearsOfServiceAtSubmission: null,
      totalEntitlement: null,
      tierLabel: null,
      validationStatus: null,
    }

    let entitlementDays: number | null

    if (leaveTypeKey === "annual" || leaveTypeKey === "annual_leave") {
      const perStaffEntitlement = resolveEntitlementFromProfile(profile as any)
      entitlementDays = perStaffEntitlement.totalEntitlement

      const staffName = [
        String((profile as any).first_name || ""),
        String((profile as any).last_name || ""),
      ].filter(Boolean).join(" ").trim() || "Staff"
      const employeeId = String((profile as any).employee_id || "N/A")

      const { validationStatus } = buildAnnualLeaveEntitlementSummary(
        staffName,
        employeeId,
        perStaffEntitlement,
        requestedDays,
      )

      annualLeaveSnapshot = {
        annualLeaveDays: perStaffEntitlement.annualLeaveDays,
        travelDays: perStaffEntitlement.travelDays,
        staffCategory: perStaffEntitlement.staffCategory,
        yearsOfServiceAtSubmission: perStaffEntitlement.yearsOfService,
        totalEntitlement: perStaffEntitlement.totalEntitlement,
        tierLabel: perStaffEntitlement.tierLabel,
        validationStatus,
      }
    } else if (leaveTypeKey === "maternity") {
      // Maternity entitlement is delivery-specific (normal, CS, or twins), never the
      // legacy fixed policy-catalog value. This overrides any stale catalog entry.
      if (!["normal", "cs", "twins", "regular", "cs_twins"].includes(String(maternity_delivery_type || ""))) {
        return NextResponse.json({ error: "Select normal delivery, Caesarean section, or twins delivery for maternity leave." }, { status: 400 })
      }
      if (!delivery_date) {
        return NextResponse.json({ error: "Delivery date is required for maternity leave." }, { status: 400 })
      }
      entitlementDays = getMaternityEntitlementDays(maternity_delivery_type)
    } else {
      const entitlementResult = await resolveEntitlementDays(admin, leaveTypeKey, selectedLeaveYearPeriod)
      if (entitlementResult.error) {
        return NextResponse.json({ error: entitlementResult.error }, { status: 400 })
      }
      entitlementDays = entitlementResult.entitlementDays
    }

    // Track if entitlement is exceeded — still allow save but flag for HR review
    const entitlementExceeded = entitlementDays !== null && requestedDays > entitlementDays
    const entitlementWarning = entitlementExceeded
      ? `ENTITLEMENT EXCEEDED: Requested ${requestedDays} day(s) exceeds entitlement of ${entitlementDays} day(s). HR Leave Office must adjust.`
      : null

    if (requestedDays <= 0) {
      return NextResponse.json({ error: "Invalid leave date range." }, { status: 400 })
    }

    const normalizedDuplicateType = ["annual", "annual_leave"].includes(leaveTypeKey) ? "annual" : leaveTypeKey
    const yearlyDuplicateRequest = await findDuplicateLeaveRequestForYear(
      admin,
      user.id,
      normalizedDuplicateType,
      selectedLeaveYearPeriod,
    )
    if (yearlyDuplicateRequest) {
      return NextResponse.json(
        {
          error: `You already have an active ${leaveTypeKey.replace(/_/g, " ")} request for the ${selectedLeaveYearPeriod} leave year. Staff cannot submit the same leave type more than once in the same leave year.`,
          code: "YEARLY_LEAVE_REQUEST",
          duplicate: yearlyDuplicateRequest,
        },
        { status: 409 },
      )
    }

    const duplicateRequest = await findDuplicateLeaveRequest(
      admin,
      user.id,
      normalizedDuplicateType,
      preferred_start_date,
      preferred_end_date,
    )
    if (duplicateRequest) {
      return NextResponse.json(
        {
          error: "This leave request has already been submitted with the same leave type and date range.",
          code: "DUPLICATE_LEAVE_REQUEST",
          duplicate: duplicateRequest,
        },
        { status: 409 },
      )
    }

    const sameMonthRequest = await findSameMonthSameTypeRequest(
      admin,
      user.id,
      leaveTypeKey,
      preferred_start_date,
    )
    if (sameMonthRequest) {
      const monthName = new Date(preferred_start_date).toLocaleString("default", { month: "long", year: "numeric" })
      return NextResponse.json(
        {
          error: `You already have an active ${leaveTypeKey.replace(/_/g, " ")} request for ${monthName} (${sameMonthRequest.start_date} to ${sameMonthRequest.end_date}). Only one request per leave type per month is allowed.`,
          code: "SAME_MONTH_LEAVE_REQUEST",
          existing: sameMonthRequest,
        },
        { status: 409 },
      )
    }

    // Check for same leave type in the same fiscal year
    const sameYearRequest = await findSameYearSameTypeRequest(
      admin,
      user.id,
      leaveTypeKey,
      selectedLeaveYearPeriod,
    )
    if (sameYearRequest) {
      return NextResponse.json(
        {
          error: `You cannot request ${leaveTypeKey.replace(/_/g, " ")} more than once in the fiscal year ${selectedLeaveYearPeriod}. You already have an active request from ${sameYearRequest.preferred_start_date} to ${sameYearRequest.preferred_end_date} (Status: ${sameYearRequest.status}).`,
          code: "SAME_YEAR_SAME_LEAVE_TYPE",
          existing: sameYearRequest,
        },
        { status: 409 },
      )
    }

    const overlapSuggestion = await findOverlapSuggestion(
      admin,
      user.id,
      preferred_start_date,
      preferred_end_date,
      requestedDays,
    )
    if (overlapSuggestion) {
      return NextResponse.json(
        {
          error: "The selected leave period overlaps with an existing leave request.",
          code: "LEAVE_DATE_OVERLAP",
          ...overlapSuggestion,
        },
        { status: 409 },
      )
    }

    // Regional staff non-annual leave must enter the Regional HR Leave Office
    // queue before any Regional Manager review is created. Resolve the office
    // from the requester's region, not from the manager linkage table.
    const assignedLocationId = (profile as any)?.assigned_location_id || null
    let locationName = String((profile as any)?.geofence_locations?.name || "")
    let resolvedRegionId = (profile as any).region_id || null
    if (assignedLocationId && !locationName) {
      const { data: assignedLocation } = await admin
        .from("geofence_locations")
        .select("name, address, districts (region_id)")
        .eq("id", assignedLocationId)
        .maybeSingle()
      locationName = String(assignedLocation?.name || assignedLocation?.address || "")
      resolvedRegionId = resolvedRegionId || (assignedLocation?.districts as any)?.region_id || null
    }
    let regionalHrOffice = await resolveRegionalHrOffice(admin, resolvedRegionId, assignedLocationId)
    if (!regionalHrOffice?.user_id) {
      const { data: fallbackRegionalHr } = await admin
        .from("user_profiles")
        .select("id, region_id")
        .eq("is_active", true)
        .in("role", ["regional_hr", "regional hr", "regional_hr_office", "regional hr office", "regional_hr_officer", "regional_hr_leave_office", "regional_leave_office"])
        .limit(1)
        .maybeSingle()
      if (fallbackRegionalHr?.id) regionalHrOffice = { user_id: fallbackRegionalHr.id, region_id: fallbackRegionalHr.region_id || resolvedRegionId || null, is_override: false }
    }
    const selfLeaveRoute = resolveSelfLeaveRoute({ role: (profile as any)?.role, locationName })
    const leaveRoute = selfLeaveRoute.isSelfLeave
      ? { route: "self_leave" as const, firstStage: selfLeaveRoute.firstStage }
      : routeLeave({
          leaveType: leaveTypeKey,
          locationName,
          hasRegionalOffice: Boolean(regionalHrOffice?.user_id),
        })
    const isSelfLeaveWorkflow = leaveRoute.route === "self_leave"
    const isRegionalWorkflow = leaveRoute.route === "regional"
    if (isRegionalWorkflow && !regionalHrOffice?.user_id) {
      return NextResponse.json(
        { error: "This regional leave request cannot be submitted until a Regional HR Office is assigned to the staff member's location.", code: "REGIONAL_HR_ASSIGNMENT_REQUIRED" },
        { status: 409 },
      )
    }

    // Staff signature is optional
    const initialMemo = buildInitialLeaveMemoDraft({
      leaveTypeKey,
      leaveYearPeriod: selectedLeaveYearPeriod,
      preferredStartDate: preferred_start_date,
      preferredEndDate: preferred_end_date,
      requestedDays,
      submittedAt: new Date().toISOString(),
    })

    const { data: requestRow, error: requestError } = await admin
      .from("leave_plan_requests")
      .insert({
        memo_subject: initialMemo.subject,
        memo_body: initialMemo.body,
        memo_draft_subject: initialMemo.subject,
        memo_draft_body: initialMemo.body,
        user_id: user.id,
        leave_year_period: selectedLeaveYearPeriod,
        preferred_start_date,
        preferred_end_date,
        leave_type_key: leaveTypeKey,
        entitlement_days: entitlementDays,
        requested_days: requestedDays,
        reason: reason || null,
        status: isSelfLeaveWorkflow ? "pending_hr_leave_processing" : isRegionalWorkflow ? "pending_regional_hr_review" : "pending_hod_review",
        workflow_route: isSelfLeaveWorkflow ? "self_leave" : isRegionalWorkflow ? "regional" : "legacy",
        workflow_stage: isSelfLeaveWorkflow ? "hr_leave_office" : isRegionalWorkflow ? "regional_hr_review" : "hod_review",
        regional_hr_office_user_id: isRegionalWorkflow ? regionalHrOffice?.user_id : null,
        // Annual leave entitlement snapshot — only columns that exist in the DB
        staff_category: annualLeaveSnapshot.staffCategory || null,
        user_signature_mode: user_signature_mode || "typed",
        user_signature_text: user_signature_text || null,
        user_signature_image_url: user_signature_image_url || null,
        user_signature_data_url: user_signature_data_url || null,
        user_signature_hologram_code: buildHologramCode("USR"),
        memo_generated: true,
        memo_generated_at: new Date().toISOString(),
        // Do not write a synthetic warning into the HR remarks field. The HR Leave
        // Office owns this field and its exact text must be preserved in the memo.
        adjustment_reason: null,
        maternity_delivery_type: leaveTypeKey === "maternity" ? String(maternity_delivery_type) : null,
        delivery_date: ["maternity", "paternity"].includes(leaveTypeKey) ? delivery_date : null,
        medical_report_url: ["maternity", "paternity"].includes(leaveTypeKey) ? String(medical_report_url) : null,
      })
      .select("*")
      .single()

    if (requestError || !requestRow) {
      const migrationError = handleMissingSchema(requestError)
      if (migrationError) return migrationError
      throw requestError
    }

    if (!isRegionalWorkflow && !isSelfLeaveWorkflow) {
      const nonHrReviewers = await resolveManagerReviewers(admin, user.id, (profile as any).department_id || null)

      if (nonHrReviewers.length === 0) {
        return NextResponse.json(
          {
            error: "No regional manager or department head is configured for this workflow.",
          },
          { status: 400 },
        )
      }

      await syncManagerReviews(admin, requestRow.id, nonHrReviewers as any)
    }

    // Fire-and-forget email to the first workflow owner. Regional non-annual
    // requests are owned by Regional HR at intake; legacy requests use HOD.
    // Fire-and-forget email to HOD reviewers
    const staffProfile = await admin
      .from("user_profiles")
      .select("first_name, last_name")
      .eq("id", user.id)
      .maybeSingle()
    const staffName = staffProfile.data
      ? `${staffProfile.data.first_name || ""} ${staffProfile.data.last_name || ""}`.trim()
      : "Staff Member"
  const submissionRecipientUserIds = isRegionalWorkflow && regionalHrOffice?.user_id
    ? [regionalHrOffice.user_id]
    : isSelfLeaveWorkflow
      ? ((await admin.from("user_profiles").select("id").eq("is_active", true).in("role", ["hr_leave_office", "leave_loan_officer", "hr_officer", "hr_office", "manager_hr", "admin"])).data || []).map((profile) => profile.id)
      : undefined
  void Promise.resolve(notifyLeaveSubmitted(admin, {
  leavePlanRequestId: requestRow.id,
  staffName,
  leaveType: leaveTypeKey,
  startDate: preferred_start_date,
  endDate: preferred_end_date,
  requestedDays,
  recipientUserIds: submissionRecipientUserIds,
  })).catch((error) => console.warn("[v0] Leave submission email failed:", error))

  if (leaveTypeKey === "annual" || leaveTypeKey === "annual_leave") {
  const regionalHrRecipient = regionalHrOffice?.user_id
  if (regionalHrRecipient) {
  void Promise.resolve(admin.from("staff_notifications").insert({
  recipient_id: regionalHrRecipient,
  type: "annual_leave_submitted_regional_hr",
  title: "Annual Leave Submitted",
  message: `${staffName} submitted Annual Leave for ${preferred_start_date}. Please receive and notify the requester that annual-leave memo adjustment and forwarding will begin in December 2026 for January 2027 leave.`,
  data: { leave_plan_request_id: requestRow.id, leave_type: leaveTypeKey, start_date: preferred_start_date, effective_date: "2027-01-01" },
  is_read: false,
  })).catch(() => {})
  }
  }

  return NextResponse.json({ success: true, request: requestRow }, { status: 201 })
  } catch (error) {
    console.error("[v0] Leave planning POST error:", error)
    const errMsg =
      error instanceof Error
        ? error.message
        : (() => {
            try {
              return JSON.stringify(error)
            } catch {
              return String(error)
            }
          })() || "Unknown error"
    return NextResponse.json({ error: `Failed to submit leave planning request: ${errMsg}` }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const profile = await getOrCreateProfile(admin, user, "id, role, department_id, assigned_location_id, region_id")

  // Any authenticated profile may update its own eligible leave plan. Reviewer
  // and administrative actions remain protected by their dedicated routes.
  const body = await request.json()
    const {
      id,
      leave_year_period,
      preferred_start_date,
      preferred_end_date,
      leave_type,
      reason,
      user_signature_mode,
      user_signature_text,
      user_signature_image_url,
      user_signature_data_url,
      maternity_delivery_type,
      delivery_date,
      medical_report_url,
    } = body

    if (!id || !preferred_start_date || !preferred_end_date) {
      return NextResponse.json({ error: "id, start date, and end date are required." }, { status: 400 })
    }
    if (!canBackdateLeaveApplication((profile as any)?.role) && isPastIsoDate(preferred_start_date)) {
      return NextResponse.json({ error: "Staff cannot submit leave for past dates. Contact the HR Leave Office for backdated leave entry." }, { status: 400 })
    }

    const selectedLeaveYearPeriod = normalizeLeaveYearPeriod(leave_year_period)
    const allowedPeriods = getAllowedLeaveYearPeriods()
    if (!allowedPeriods.includes(selectedLeaveYearPeriod)) {
      return NextResponse.json(
        { error: `Unsupported leave year period. Choose one of: ${allowedPeriods.join(", ")}` },
        { status: 400 },
      )
    }

    const { data: existing, error: existingError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, status, workflow_route, regional_hr_office_user_id")
      .eq("id", id)
      .single()

    if (existingError || !existing) {
      return NextResponse.json({ error: "Leave plan request not found." }, { status: 404 })
    }

    if (existing.user_id !== user.id) {
      return NextResponse.json({ error: "You can only update your own leave request." }, { status: 403 })
    }

    if (!EDITABLE_STATUSES.includes(String(existing.status || "") as any)) {
      return NextResponse.json({ error: "This leave request cannot be edited at its current stage." }, { status: 400 })
    }

    const leaveTypeKey = String(leave_type || "annual").toLowerCase()
    if (["maternity", "paternity"].includes(leaveTypeKey) && preferred_start_date !== delivery_date) {
      return NextResponse.json({ error: "For maternity leave, the start date must equal the date of delivery." }, { status: 400 })
    }
  if (["maternity", "paternity"].includes(leaveTypeKey) && !String(medical_report_url || "").trim()) {
  return NextResponse.json({ error: `A supporting medical attachment is mandatory for ${leaveTypeKey} leave.` }, { status: 400 })
  }
    const requestedDays = calculateRequestedDays(preferred_start_date, preferred_end_date)
    if (requestedDays <= 0) {
      return NextResponse.json({ error: "Invalid leave date range." }, { status: 400 })
    }

    const overlapSuggestion = await findOverlapSuggestion(
      admin,
      user.id,
      preferred_start_date,
      preferred_end_date,
      requestedDays,
      id,
    )
    if (overlapSuggestion) {
      return NextResponse.json(
        {
          error: "The selected leave period overlaps with an existing leave request.",
          code: "LEAVE_DATE_OVERLAP",
          ...overlapSuggestion,
        },
        { status: 409 },
      )
    }

    let entitlementDays: number | null
    if (leaveTypeKey === "maternity") {
      if (!["normal", "cs", "twins", "regular", "cs_twins"].includes(String(maternity_delivery_type || ""))) {
        return NextResponse.json({ error: "Select normal delivery, Caesarean section, or twins delivery for maternity leave." }, { status: 400 })
      }
      if (!delivery_date) {
        return NextResponse.json({ error: "Delivery date is required for maternity leave." }, { status: 400 })
      }
      entitlementDays = getMaternityEntitlementDays(maternity_delivery_type)
    } else {
      const entitlementResult = await resolveEntitlementDays(admin, leaveTypeKey, selectedLeaveYearPeriod)
      if (entitlementResult.error) {
        return NextResponse.json({ error: entitlementResult.error }, { status: 400 })
      }
      entitlementDays = entitlementResult.entitlementDays
    }

    // Track if entitlement is exceeded - still allow save but flag for HR review
    const entitlementExceededOnUpdate = entitlementDays !== null && requestedDays > entitlementDays
    const entitlementWarningOnUpdate = entitlementExceededOnUpdate
      ? `ENTITLEMENT EXCEEDED: Requested ${requestedDays} day(s) exceeds entitlement of ${entitlementDays} day(s). HR Leave Office must adjust.`
      : null

    const duplicateRequest = await findDuplicateLeaveRequest(
      admin,
      user.id,
      leaveTypeKey,
      preferred_start_date,
      preferred_end_date,
      id,
    )
    if (duplicateRequest) {
      return NextResponse.json(
        {
          error: "This leave request has already been submitted with the same leave type and date range.",
          code: "DUPLICATE_LEAVE_REQUEST",
          duplicate: duplicateRequest,
        },
        { status: 409 },
      )
    }

    const sameMonthRequestEdit = await findSameMonthSameTypeRequest(
      admin,
      user.id,
      leaveTypeKey,
      preferred_start_date,
      id,
    )
    if (sameMonthRequestEdit) {
      const monthName = new Date(preferred_start_date).toLocaleString("default", { month: "long", year: "numeric" })
      return NextResponse.json(
        {
          error: `You already have an active ${leaveTypeKey.replace(/_/g, " ")} request for ${monthName} (${sameMonthRequestEdit.start_date} to ${sameMonthRequestEdit.end_date}). Only one request per leave type per month is allowed.`,
          code: "SAME_MONTH_LEAVE_REQUEST",
          existing: sameMonthRequestEdit,
        },
        { status: 409 },
      )
    }

    // Check for same leave type in the same fiscal year (excluding current request being edited)
    const sameYearRequestEdit = await findSameYearSameTypeRequest(
      admin,
      user.id,
      leaveTypeKey,
      selectedLeaveYearPeriod,
      id,
    )
    if (sameYearRequestEdit) {
      return NextResponse.json(
        {
          error: `You cannot request ${leaveTypeKey.replace(/_/g, " ")} more than once in the fiscal year ${selectedLeaveYearPeriod}. You already have an active request from ${sameYearRequestEdit.preferred_start_date} to ${sameYearRequestEdit.preferred_end_date} (Status: ${sameYearRequestEdit.status}).`,
          code: "SAME_YEAR_SAME_LEAVE_TYPE",
          existing: sameYearRequestEdit,
        },
        { status: 409 },
      )
    }

    const exemptHodRole = isHodExemptRole((profile as any)?.role)
    let exemptWorkflowRoute: "self_leave" | "regional" | null = null
    let exemptRegionalHrOfficeId: string | null = null
    if (exemptHodRole) {
      const assignedLocationId = String((profile as any)?.assigned_location_id || "")
      const { data: assignedLocation } = assignedLocationId
        ? await admin.from("geofence_locations").select("name").eq("id", assignedLocationId).maybeSingle()
        : { data: null }
      const selfLeaveRoute = resolveSelfLeaveRoute({ role: profile.role, locationName: assignedLocation?.name })
      if (selfLeaveRoute.isSelfLeave) {
        exemptWorkflowRoute = "self_leave"
      } else {
        exemptWorkflowRoute = "regional"
        const regionalOffice = await resolveRegionalHrOffice(admin, (profile as any)?.region_id || null, assignedLocationId || null)
        exemptRegionalHrOfficeId = existing.regional_hr_office_user_id || regionalOffice?.user_id || null
        if (!exemptRegionalHrOfficeId) {
          return NextResponse.json({ error: "This regional leave request cannot be resubmitted until a Regional HR Office is assigned." }, { status: 409 })
        }
      }
    }

    const updatePayload: Record<string, any> = {
      leave_year_period: selectedLeaveYearPeriod,
      preferred_start_date,
      preferred_end_date,
      leave_type_key: leaveTypeKey,
      entitlement_days: entitlementDays,
      requested_days: requestedDays,
      reason: reason || null,
      status: exemptHodRole
        ? exemptWorkflowRoute === "regional" ? "pending_regional_hr_review" : "pending_hr_leave_processing"
        : "pending_manager_review",
      manager_recommendation: null,
      hod_decision: null,
      ...(exemptHodRole ? {
        workflow_route: exemptWorkflowRoute,
        workflow_stage: exemptWorkflowRoute === "regional" ? "regional_hr_review" : "hr_leave_office",
        regional_hr_office_user_id: exemptRegionalHrOfficeId,
      } : {}),
      updated_at: new Date().toISOString(),
  // Keep the HR remarks field reserved for HR Leave Office-entered text.
  adjustment_reason: null,
  outstanding_leave_days_added: 0,
      maternity_delivery_type: leaveTypeKey === "maternity" ? String(maternity_delivery_type) : null,
      delivery_date: ["maternity", "paternity"].includes(leaveTypeKey) ? delivery_date : null,
      medical_report_url: ["maternity", "paternity"].includes(leaveTypeKey) ? String(medical_report_url) : null,
    }

    if (user_signature_mode !== undefined) updatePayload.user_signature_mode = user_signature_mode || "typed"
    if (user_signature_text !== undefined) updatePayload.user_signature_text = user_signature_text || null
    if (user_signature_image_url !== undefined) updatePayload.user_signature_image_url = user_signature_image_url || null
    if (user_signature_data_url !== undefined) updatePayload.user_signature_data_url = user_signature_data_url || null

    const { data: updated, error: updateError } = await admin
      .from("leave_plan_requests")
      .update(updatePayload)
      .eq("id", id)
      .select("*")
      .single()

    if (updateError || !updated) {
      return NextResponse.json({ error: "Failed to update leave request." }, { status: 500 })
    }

    if (exemptHodRole) return NextResponse.json({ success: true, request: updated })

    const reviewers = await resolveManagerReviewers(admin, user.id, (profile as any).department_id || null)
    if (reviewers.length === 0) {
      return NextResponse.json(
        {
          error: "No regional manager or department head is configured for this workflow.",
        },
        { status: 400 },
      )
    }

    await syncManagerReviews(admin, id, reviewers)

    return NextResponse.json({ success: true, request: updated })
  } catch (error: any) {
    console.error("[v0] Leave planning PUT error:", error)
    return NextResponse.json({ error: error?.message || "Failed to update leave planning request." }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json()
    const id = String(body?.id || "")
    if (!id) {
      return NextResponse.json({ error: "id is required." }, { status: 400 })
    }

    const { data: existing, error: existingError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, status")
      .eq("id", id)
      .single()

    if (existingError || !existing) {
      return NextResponse.json({ error: "Leave plan request not found." }, { status: 404 })
    }

    if (existing.user_id !== user.id) {
      return NextResponse.json({ error: "You can only delete your own leave request." }, { status: 403 })
    }

    if (!EDITABLE_STATUSES.includes(String(existing.status || "") as any)) {
      return NextResponse.json({ error: "This leave request cannot be deleted at its current stage." }, { status: 400 })
    }

    await admin.from("leave_plan_reviews").delete().eq("leave_plan_request_id", id)
    const { error: deleteError } = await admin.from("leave_plan_requests").delete().eq("id", id)
    if (deleteError) throw deleteError

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error("[v0] Leave planning DELETE error:", error)
    return NextResponse.json({ error: error?.message || "Failed to delete leave planning request." }, { status: 500 })
  }
}
