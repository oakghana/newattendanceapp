import { isRegionalHrOfficerRole } from "@/lib/leave-planning"
import { getNonRegionalAccountsDepartmentStaff, isAccountsExecutiveDepartmentHead } from "@/lib/hr-workflow"
import { resolveOwnedLocationIdsForRegionalOffice } from "@/lib/regional-manager-scope"

export type YetToApplyScope = "regional" | "hod" | "admin"

export function isYetToApplyScope(value: unknown): value is YetToApplyScope {
  return value === "regional" || value === "hod" || value === "admin"
}

export const ANNUAL_LEAVE_KEYS = ["annual", "annual_leave", "annual leave"]

// A staff member with a request in any of these statuses has already applied.
// Terminal HOD/Manager rejections remain absent; HR Executive returns stay active
// because the same request goes back to HR Leave Office for memo correction.
export const APPLIED_STATUSES = new Set([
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
  "hr_rejected",
])

const PROFILE_COLUMNS =
  "id, first_name, last_name, employee_id, position, role, staff_category, assigned_location_id, department_id, departments(name)"
const CHUNK_SIZE = 150
const PAGE_SIZE = 1000

export function defaultPlanningYear() {
  return String(new Date().getFullYear() + 1)
}

export function normalizeRole(role: unknown) {
  return String(role || "").toLowerCase().trim().replace(/[-\s]+/g, "_")
}

/** Interns, contract staff, and NSP personnel do not participate in annual leave. */
export function isAnnualLeaveEligible(profile: {
  role?: unknown
  position?: unknown
  staff_category?: unknown
}) {
  const values = [profile.role, profile.position, profile.staff_category]
    .map((value) => String(value || "").toLowerCase().trim())
    .filter(Boolean)
  return !values.some((value) => /(^|[ _-])(intern|internship|contract|contractor|nsp)(?=$|[ _-])/.test(value))
}

export function normalizeYear(value: unknown, fallback: string) {
  const match = String(value || "").trim().match(/^(\d{4})/)
  return match ? match[1] : fallback
}

export function chunk<T>(items: T[], size: number = CHUNK_SIZE): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

async function fetchProfilesByIds(admin: any, ids: string[]) {
  const rows: any[] = []
  for (const part of chunk(ids)) {
    const { data, error } = await admin
      .from("user_profiles")
      .select(PROFILE_COLUMNS)
      .in("id", part)
      .or("is_active.is.null,is_active.eq.true")
    if (error) throw error
    rows.push(...(data || []))
  }
  return rows
}

async function fetchProfilesByLocations(admin: any, locationIds: string[], selfId: string) {
  const rows: any[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from("user_profiles")
      .select(PROFILE_COLUMNS)
      .in("assigned_location_id", locationIds)
      .neq("id", selfId)
      .or("is_active.is.null,is_active.eq.true")
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) break
  }
  return rows
}

async function fetchAllActiveProfiles(admin: any, selfId: string) {
  const rows: any[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from("user_profiles")
      .select(PROFILE_COLUMNS)
      .neq("id", selfId)
      .or("is_active.is.null,is_active.eq.true")
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) break
  }
  return rows
}

async function fetchProfilesByRegion(admin: any, regionId: string, selfId: string) {
  const rows: any[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from("user_profiles")
      .select(PROFILE_COLUMNS)
      .eq("region_id", regionId)
      .neq("id", selfId)
      .or("is_active.is.null,is_active.eq.true")
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) break
  }
  return rows
}

export type YetToApplyResolution =
  | { ok: false; status: number; error: string }
  | {
      ok: true
      year: string
      senderProfile: any
      staffRows: any[]
      pending: any[]
      lastRejectedStatus: Map<string, string>
    }

/**
 * Resolves the staff a Regional HR Office (by assigned location family, falling
 * back to region) or a HOD / Regional Manager (by linkage) is responsible for,
 * and splits them into those who have and have not applied for annual leave.
 */
export async function resolveYetToApply(
  admin: any,
  userId: string,
  scope: YetToApplyScope,
  yearInput?: unknown,
): Promise<YetToApplyResolution> {
  const { data: profile, error: profileError } = await admin
    .from("user_profiles")
    .select("id, role, first_name, last_name, assigned_location_id, region_id, department_id, departments(name, code), geofence_locations!user_profiles_assigned_location_id_fkey(name)")
    .eq("id", userId)
    .maybeSingle()
  if (profileError) throw profileError
  if (!profile) return { ok: false, status: 404, error: "Profile not found" }

  const year = normalizeYear(yearInput, defaultPlanningYear())
  let staffRows: any[] = []

  if (scope === "admin") {
    if (normalizeRole(profile.role) !== "admin") {
      return { ok: false, status: 403, error: "Forbidden — requires Admin role" }
    }
    staffRows = await fetchAllActiveProfiles(admin, userId)
  } else if (scope === "regional") {
    if (!isRegionalHrOfficerRole(profile.role)) {
      return { ok: false, status: 403, error: "Forbidden — requires Regional HR Office role" }
    }
    const ownedLocationIds = await resolveOwnedLocationIdsForRegionalOffice(
      admin,
      profile.assigned_location_id,
      profile.region_id,
    )
    if (ownedLocationIds.length > 0) {
      staffRows = await fetchProfilesByLocations(admin, ownedLocationIds, userId)
    } else if (profile.region_id) {
      staffRows = await fetchProfilesByRegion(admin, String(profile.region_id), userId)
    }
  } else {
    const [{ data: linkRows, error: linkError }, { data: hodIdRows, error: hodIdError }] = await Promise.all([
      admin.from("loan_hod_linkages").select("staff_user_id").eq("hod_user_id", userId),
      admin.from("user_profiles").select("id").eq("hod_id", userId),
    ])
    if (linkError) throw linkError
    if (hodIdError) throw hodIdError
    const staffIdSet = new Set(
      [...(linkRows || []).map((row: any) => row.staff_user_id), ...(hodIdRows || []).map((row: any) => row.id)]
        .filter(Boolean)
        .map(String)
        .filter((id) => id !== userId),
    )
    const actorLocation = Array.isArray(profile.geofence_locations) ? profile.geofence_locations[0] : profile.geofence_locations
    const actorDepartment = Array.isArray(profile.departments) ? profile.departments[0] : profile.departments
    const isAccountsExecutiveHod = isAccountsExecutiveDepartmentHead({
      role: profile.role,
      departmentName: actorDepartment?.name,
      departmentCode: actorDepartment?.code,
      locationName: actorLocation?.name,
    })
    if (isAccountsExecutiveHod) {
      const accountsDepartmentStaff = await getNonRegionalAccountsDepartmentStaff(admin, profile.department_id, userId)
      for (const staff of accountsDepartmentStaff) staffIdSet.add(String(staff.id))
    }
    const staffIds = Array.from(staffIdSet)
    staffRows = staffIds.length ? await fetchProfilesByIds(admin, staffIds) : []
  }

  const staffIds = staffRows.map((row) => String(row.id))
  const appliedUserIds = new Set<string>()
  const lastRejectedStatus = new Map<string, string>()
  const requestBatches = await Promise.all(chunk(staffIds).map(async (part) => {
    const { data, error } = await admin
      .from("leave_plan_requests")
      .select("user_id, status, leave_year_period, is_archived")
      .in("user_id", part)
      .in("leave_type_key", ANNUAL_LEAVE_KEYS)
      .eq("is_archived", false)
    if (error) throw error
    return data || []
  }))
  for (const requests of requestBatches) {
    for (const req of requests) {
      // Legacy rows may have no period; treat them as the planning year so
      // nobody who actually applied is wrongly reported as outstanding.
      const requestYear = req.leave_year_period ? normalizeYear(req.leave_year_period, "") : year
      if (requestYear !== year) continue
      const id = String(req.user_id)
      const status = String(req.status || "")
      if (APPLIED_STATUSES.has(status)) appliedUserIds.add(id)
      else lastRejectedStatus.set(id, status)
    }
  }

  const eligibleStaffRows = staffRows.filter(isAnnualLeaveEligible)
  const pending = eligibleStaffRows.filter((row) => !appliedUserIds.has(String(row.id)))
  return { ok: true, year, senderProfile: profile, staffRows: eligibleStaffRows, pending, lastRejectedStatus }
}

/** True when this staff member already has a live annual leave request for the planning year. */
export async function hasAppliedForYear(admin: any, userId: string, yearInput?: unknown) {
  const year = normalizeYear(yearInput, defaultPlanningYear())
  const { data, error } = await admin
    .from("leave_plan_requests")
    .select("status, leave_year_period")
    .eq("user_id", userId)
    .in("leave_type_key", ANNUAL_LEAVE_KEYS)
    .eq("is_archived", false)
  if (error) throw error
  return (data || []).some((req: any) => {
    const requestYear = req.leave_year_period ? normalizeYear(req.leave_year_period, "") : year
    return requestYear === year && APPLIED_STATUSES.has(String(req.status || ""))
  })
}
