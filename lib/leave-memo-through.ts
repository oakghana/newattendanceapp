export type MemoThroughFields = {
  title: string
  organization: string
  office: string
}

export const DEFAULT_MEMO_THROUGH: MemoThroughFields = {
  title: "HR OFFICER",
  organization: "QUALITY CONTROL COMPANY LIMITED",
  office: "HR",
}

const MEMO_THROUGH_LIMITS = {
  title: 120,
  organization: 160,
  office: 120,
} as const

function cleanSingleLine(value: unknown) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function validateMemoThrough(value: unknown): MemoThroughFields | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null

  const fields = value as Record<string, unknown>
  const normalized = {
    title: cleanSingleLine(fields.title),
    organization: cleanSingleLine(fields.organization),
    office: cleanSingleLine(fields.office),
  }

  if (
    !normalized.title || normalized.title.length > MEMO_THROUGH_LIMITS.title ||
    !normalized.organization || normalized.organization.length > MEMO_THROUGH_LIMITS.organization ||
    !normalized.office || normalized.office.length > MEMO_THROUGH_LIMITS.office
  ) return null

  return normalized
}

export function normalizeMemoThrough(value: unknown, fallback = DEFAULT_MEMO_THROUGH): MemoThroughFields {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...fallback }

  const fields = value as Record<string, unknown>
  return {
    title: cleanSingleLine(fields.title).slice(0, MEMO_THROUGH_LIMITS.title) || fallback.title,
    organization: cleanSingleLine(fields.organization).slice(0, MEMO_THROUGH_LIMITS.organization) || fallback.organization,
    office: cleanSingleLine(fields.office).slice(0, MEMO_THROUGH_LIMITS.office) || fallback.office,
  }
}
