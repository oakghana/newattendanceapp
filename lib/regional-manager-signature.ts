export interface RegionalManagerSignatureCandidate {
  workflow_domain?: unknown
  approval_stage?: unknown
  signature_mode?: unknown
  signature_text?: unknown
  signature_data_url?: unknown
  is_active?: unknown
  updated_at?: unknown
}

export interface ResolvedRegionalManagerSignature {
  signatureDataUrl: string | null
  signatureText: string | null
  signatureMode: string | null
  source: "leave_registry" | "profile"
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function isRenderableImage(value: unknown): value is string {
  const image = clean(value)
  if (/^https:\/\//i.test(image)) return true
  const dataUrlMatch = image.match(/^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=]+)$/i)
  return Boolean(dataUrlMatch && dataUrlMatch[1].length >= 32)
}

function canRenderCandidate(candidate: RegionalManagerSignatureCandidate): boolean {
  const mode = clean(candidate.signature_mode).toLowerCase()
  const hasImage = isRenderableImage(candidate.signature_data_url)
  const hasText = clean(candidate.signature_text).length > 0

  if (mode === "typed") return hasText
  if (mode === "draw" || mode === "upload") return hasImage
  return hasImage || hasText
}

export function resolveRegionalManagerSignature(
  profileSignatureDataUrl: unknown,
  candidates: RegionalManagerSignatureCandidate[] | null | undefined,
): ResolvedRegionalManagerSignature | null {
  const stagePriority = new Map([
    ["regional_manager", 0],
    ["hr_approver", 1],
    ["director_hr", 2],
    ["manager_hr", 3],
  ])

  const selected = (candidates || [])
    .filter((candidate) => {
      if (!candidate || candidate.is_active === false) return false
      const domain = clean(candidate.workflow_domain).toLowerCase()
      return domain === "leave" && canRenderCandidate(candidate)
    })
    .sort((left, right) => {
      const leftStage = stagePriority.get(clean(left.approval_stage).toLowerCase()) ?? 4
      const rightStage = stagePriority.get(clean(right.approval_stage).toLowerCase()) ?? 4
      if (leftStage !== rightStage) return leftStage - rightStage
      return clean(right.updated_at).localeCompare(clean(left.updated_at))
    })[0]

  if (selected) {
    return {
      signatureDataUrl: clean(selected.signature_data_url) || null,
      signatureText: clean(selected.signature_text) || null,
      signatureMode: clean(selected.signature_mode).toLowerCase() || null,
      source: "leave_registry",
    }
  }

  const profileDataUrl = clean(profileSignatureDataUrl)
  if (isRenderableImage(profileDataUrl)) {
    return {
      signatureDataUrl: profileDataUrl,
      signatureText: null,
      signatureMode: "draw",
      source: "profile",
    }
  }

  return null
}
