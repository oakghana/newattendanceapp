export const ANNUAL_LEAVE_WINDOW_SETTINGS_KEY = "annualLeaveSubmissionWindow2027"
export const ANNUAL_LEAVE_WINDOW_YEAR = "2027"
export const ANNUAL_LEAVE_WINDOW_DEADLINE = "2026-12-14"

export type AnnualLeaveWindowOverride = {
  isOpen?: boolean
  changedAt?: string | null
  changedBy?: string | null
  changedByName?: string | null
  reason?: string | null
}

export type AnnualLeaveWindowState = {
  leaveYear: string
  deadline: string
  deadlinePassed: boolean
  isOpen: boolean
  overrideOpen: boolean
  changedAt: string | null
  changedByName: string | null
  reason: string | null
}

export async function readAnnualLeaveWindowSettings(admin: any): Promise<unknown> {
  const { data, error } = await admin
    .from("system_settings")
    .select("settings")
    .eq("id", 1)
    .maybeSingle()
  if (error) throw error
  return data?.settings || {}
}

export function getAnnualLeaveWindowOverride(settings: unknown): AnnualLeaveWindowOverride {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return {}
  const stored = (settings as Record<string, unknown>)[ANNUAL_LEAVE_WINDOW_SETTINGS_KEY]
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {}
  return stored as AnnualLeaveWindowOverride
}

export function isAnnualLeaveDeadlinePassed(now = new Date()): boolean {
  return now.toISOString().slice(0, 10) > ANNUAL_LEAVE_WINDOW_DEADLINE
}

export function getAnnualLeaveWindowState(settings: unknown, now = new Date()): AnnualLeaveWindowState {
  const override = getAnnualLeaveWindowOverride(settings)
  const deadlinePassed = isAnnualLeaveDeadlinePassed(now)
  const overrideOpen = override.isOpen === true

  return {
    leaveYear: ANNUAL_LEAVE_WINDOW_YEAR,
    deadline: ANNUAL_LEAVE_WINDOW_DEADLINE,
    deadlinePassed,
    isOpen: !deadlinePassed || overrideOpen,
    overrideOpen,
    changedAt: typeof override.changedAt === "string" ? override.changedAt : null,
    changedByName: typeof override.changedByName === "string" ? override.changedByName : null,
    reason: typeof override.reason === "string" ? override.reason : null,
  }
}

function normalizeLeaveYear(value: string | null | undefined): string {
  const match = String(value || "").trim().match(/^(\d{4})(?:\/\d{4})?$/)
  return match?.[1] || ""
}

export function isTargetAnnualLeaveSubmission(
  leaveYearPeriod: string | null | undefined,
  startDate: string | null | undefined,
): boolean {
  return normalizeLeaveYear(leaveYearPeriod) === ANNUAL_LEAVE_WINDOW_YEAR || String(startDate || "").slice(0, 4) === ANNUAL_LEAVE_WINDOW_YEAR
}

export function isAnnualLeaveSubmissionAllowed(
  settings: unknown,
  leaveYearPeriod: string | null | undefined,
  startDate: string | null | undefined,
  now = new Date(),
): boolean {
  if (!isTargetAnnualLeaveSubmission(leaveYearPeriod, startDate) || !isAnnualLeaveDeadlinePassed(now)) return true
  return getAnnualLeaveWindowOverride(settings).isOpen === true
}
