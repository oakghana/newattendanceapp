import { isAdminRole, isHrExecutiveRole, normalizeAppRole } from "./role-capabilities"

export const ANNIVERSARY_PATH = "/dashboard/anniversary-theme"
export const ANNIVERSARY_STATUS_KEY = "/api/anniversary/status"
export const ANNIVERSARY_CHECK_IN_EVENT = "qcc:anniversary-check-in-success"

export const ANNIVERSARY_ROUTE_ROLES = [
  "district_officer",
  "regional_hr",
  "regional_manager",
  "department_head",
  "accounts_executive",
  "transport_manager",
  "research_manager",
  "deputy_research_manager",
  "research_deputy_manager",
  "deputy_manager_research",
  "hr",
  "hr_executive",
  "hr_executive_officer",
  "manager_hr",
  "director_hr",
  "hr_manager",
  "hr_director",
  "managing_director",
  "secretary",
  "anniversary_secretariat",
  "anniv_secretariat",
  "anniversary_committee",
  "admin",
  "super_admin",
  "god",
]

export const SUCCESS_MESSAGE = "✅ YOUR ANNIVERSARY THEME HAS BEEN SUBMITTED SUCCESSFULLY!"
export const SUCCESS_DETAIL = "Thank you for contributing to COCOBOD's 80th Anniversary celebration. 🎉"
export const PARTICIPATION_DISABLED_MESSAGE =
  "The 80th Anniversary Secretariat has turned off theme submissions for your account. Please contact the Secretariat if you believe this is a mistake."
export const CLOSED_TITLE = "THE ANNIVERSARY THEME SUBMISSION PERIOD HAS CLOSED."
export const CLOSED_DETAIL =
  "Thank you for participating in the COCOBOD 80th Anniversary Theme Submission exercise."

export type AnniversaryKind = "district" | "regional_hr" | "regional_manager" | "department"
export type ThemeStatus = "draft" | "submitted" | "shortlisted" | "forwarded" | "recommended" | "final"
export type WindowState = "unscheduled" | "scheduled" | "open" | "closed"

export const STATUS_LABELS: Record<ThemeStatus, string> = {
  draft: "✏️ Draft",
  submitted: "📨 Submitted",
  shortlisted: "⭐ Regional shortlist",
  forwarded: "🚀 With Secretariat",
  recommended: "🏅 Recommended",
  final: "🏆 Official theme",
}

export interface AnniversaryCapabilities {
  authorised: boolean
  kind: Exclude<AnniversaryKind, "department"> | null
  departmentHod: boolean
  departmentContentRestricted: boolean
  canShortlist: boolean
  canApproveRegion: boolean
  isSecretariat: boolean
  canManagePeriod: boolean
  isCommittee: boolean
  canFinalApprove: boolean
}

export function getAnniversaryCapabilities(
  role?: string | null,
  departmentName?: string | null,
  assignedLocationName?: string | null,
): AnniversaryCapabilities {
  const normalized = normalizeAppRole(role)
  const department = String(departmentName || "").toLowerCase()
  const location = String(assignedLocationName || "").toLowerCase()
  const departmentHod =
    normalized === "department_head" ||
    (normalized === "accounts_executive" && department.includes("account")) ||
    (["hr_executive", "hr_executive_officer", "manager_hr", "director_hr"].includes(normalized) &&
      (department === "hr" || department.includes("human resource"))) ||
    (normalized === "transport_manager" && department.includes("transport")) ||
    (["research_manager", "deputy_research_manager", "research_deputy_manager", "deputy_manager_research"].includes(normalized) &&
      department.includes("research")) ||
    (normalized === "regional_manager" && (
      department.includes("research") || department.includes("training school") || location.includes("training school")
    ))
  const kind: Exclude<AnniversaryKind, "department"> | null =
    normalized === "district_officer"
      ? "district"
      : normalized === "regional_hr"
        ? "regional_hr"
        : normalized === "regional_manager"
          ? "regional_manager"
          : null
  const isCommittee = normalized === "anniversary_committee"
  const isSecretariat =
    isAdminRole(normalized) ||
    isHrExecutiveRole(normalized) ||
    normalized === "managing_director" ||
    normalized === "secretary" ||
    normalized === "anniversary_secretariat"
  const seesAllDepartmentContent =
    isAdminRole(normalized) ||
    normalized === "managing_director" ||
    normalized === "secretary" ||
    normalized === "anniversary_secretariat"
  const isHrDepartmentRole = isHrExecutiveRole(normalized) &&
    (department === "hr" || department.includes("human resource"))

  return {
    authorised: kind !== null || departmentHod || isSecretariat || isCommittee,
    kind,
    departmentHod,
    departmentContentRestricted: (departmentHod || isHrDepartmentRole) && !seesAllDepartmentContent,
    canShortlist: normalized === "regional_hr",
    canApproveRegion: normalized === "regional_manager",
    isSecretariat,
    canManagePeriod: normalized === "admin",
    isCommittee,
    canFinalApprove: isCommittee,
  }
}

export function canAccessDepartmentThemeContent(
  isRestricted: boolean,
  currentDepartmentId?: string | null,
  themeDepartmentId?: string | null,
): boolean {
  if (!isRestricted) return true
  return Boolean(currentDepartmentId && themeDepartmentId && currentDepartmentId === themeDepartmentId)
}

export interface PeriodSettings {
  opens_at: string | null
  closes_at: string | null
  regional_deadline: string | null
  department_deadline: string | null
  review_deadline: string | null
  manually_closed: boolean
}

export function submissionDeadline(settings: PeriodSettings, kind: AnniversaryKind | null) {
  if (kind === "department" || kind === "district") {
    return settings.department_deadline ?? settings.closes_at
  }
  if (kind === "regional_hr" || kind === "regional_manager") {
    return settings.regional_deadline ?? settings.closes_at
  }
  return settings.closes_at
}

export function windowState(
  settings: PeriodSettings,
  kind: AnniversaryKind | null,
  now = new Date(),
): WindowState {
  const closes = submissionDeadline(settings, kind)
  if (!settings.opens_at || !closes) return "unscheduled"
  if (settings.manually_closed) return "closed"
  if (now < new Date(settings.opens_at)) return "scheduled"
  return now <= new Date(closes) ? "open" : "closed"
}

export function isPast(value: string | null, now = new Date()) {
  return Boolean(value) && now > new Date(value as string)
}

export function formatAccra(value: string | null) {
  if (!value) return "Not yet set"
  return `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Accra",
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value))} GMT`
}

export interface AnniversaryTheme {
  id: string
  authorId?: string
  title: string
  description: string
  status: ThemeStatus
  category: AnniversaryKind
  regionScopeId: string | null
  submittedAt: string | null
  updatedAt: string
  authorName: string
  origin: string
  contentHidden?: boolean
  }
  
  export function canAdminDeleteRegionalTheme(
  canManagePeriod: boolean,
  category: AnniversaryTheme["category"],
  status: ThemeStatus,
): boolean {
  return canManagePeriod && category !== "department" && ["submitted", "shortlisted"].includes(status)
}

export interface AnniversaryStatus {
  shouldRemind: boolean
  state: WindowState
  deadline: string | null
  focus: "personal" | "department" | "regional" | null
  regionalNotice: string | null
}

export interface AnniversaryDashboard {
  me: {
    name: string
    employeeId: string
    position: string
    department: string
    region: string | null
  }
  capabilities: AnniversaryCapabilities
  period: PeriodSettings
  submission: {
    state: WindowState
    deadline: string | null
    canWrite: boolean
    blockedReason: string | null
  }
  departmentSubmission: {
    state: WindowState
    deadline: string | null
    canWrite: boolean
    blockedReason: string | null
  } | null
  myThemes: AnniversaryTheme[]
  departmentThemes: AnniversaryTheme[]
  departmentReviewThemes: AnniversaryTheme[]
  adminRegionalSubmissions: AnniversaryTheme[]
  regional: {
    regionName: string
    themes: AnniversaryTheme[]
    forwarded: boolean
    managerApproved: boolean
    decisionsOpen: boolean
  } | null
  secretariat: {
    themes: AnniversaryTheme[]
    reviewOpen: boolean
  } | null
  finalTheme: AnniversaryTheme | null
}

export interface AnniversaryParticipation {
  officers: Array<{
    id: string
    employeeId: string
    name: string
  kind: Exclude<AnniversaryKind, "department">
  region: string
  district: string
  department: string
  submitted: boolean
  participationDisabled: boolean
  }>
  departmentHeads: Array<{
    id: string
    employeeId: string
    name: string
    role: string
    position: string
  region: string
  department: string
  departmentForwarded: boolean
  participationDisabled: boolean
  }>
  departments: Array<{ id: string; name: string; hasHead: boolean; forwarded: boolean }>
  awaitingApproval: string[]
}

export async function anniversaryFetcher<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" })
  const json = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(json.error || "Something went wrong. Please try again.")
  return json as T
}

export async function anniversaryRequest(url: string, method: "POST" | "DELETE", body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(json.error || "Something went wrong. Please try again.")
  return json
}
