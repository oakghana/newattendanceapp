export const LEAVE_MEMO_CC_SETTINGS_KEY = "leaveMemoPermanentCc"

export const DEFAULT_PERMANENT_LEAVE_MEMO_CC = [
  "Managing Director",
  "Deputy Director-HR",
  "Deputy Director - Finance",
  "Audit Manager",
] as const

const LEGACY_PERMANENT_LEAVE_MEMO_CC = DEFAULT_PERMANENT_LEAVE_MEMO_CC

function normalizeRecipient(value: unknown) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim()
}

function parseRecipients(value: unknown): string[] {
  const entries = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\r\n,]+/)
      : []
  const seen = new Set<string>()
  return entries
    .map(normalizeRecipient)
    .filter((recipient) => {
      if (!recipient) return false
      const key = recipient.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

export function normalizePermanentLeaveMemoCc(value: unknown) {
  return parseRecipients(value)
}

export function getPermanentLeaveMemoCc(settings: unknown): string[] {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return [...DEFAULT_PERMANENT_LEAVE_MEMO_CC]
  }

  const setting = (settings as Record<string, unknown>)[LEAVE_MEMO_CC_SETTINGS_KEY]
  const recipients = Array.isArray(setting)
    ? setting
    : setting && typeof setting === "object" && !Array.isArray(setting)
      ? (setting as Record<string, unknown>).recipients
      : undefined

  return Array.isArray(recipients)
    ? parseRecipients(recipients)
    : [...DEFAULT_PERMANENT_LEAVE_MEMO_CC]
}

export function getAdditionalLeaveMemoCc(value: unknown, permanentCc: readonly string[] = DEFAULT_PERMANENT_LEAVE_MEMO_CC) {
  const excluded = new Set(
    [...LEGACY_PERMANENT_LEAVE_MEMO_CC, ...permanentCc]
.map((entry) => typeof entry === "string" ? normalizeRecipient(entry) : "")
      .filter(Boolean)
      .map((recipient) => recipient.toLowerCase()),
  )
  return parseRecipients(value).filter((recipient) => !excluded.has(recipient.toLowerCase()))
}

export function buildLeaveMemoCcList(value: unknown, permanentCc: readonly string[] = DEFAULT_PERMANENT_LEAVE_MEMO_CC) {
  return parseRecipients([...permanentCc, ...getAdditionalLeaveMemoCc(value, permanentCc)])
}
