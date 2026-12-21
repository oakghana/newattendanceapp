import { describe, expect, it } from "vitest"
import { resolveRegionalManagerSignature } from "../lib/regional-manager-signature"

describe("resolveRegionalManagerSignature", () => {
  it("prefers a saved Regional Manager leave signature over other workflow signatures", () => {
    expect(resolveRegionalManagerSignature(null, [
      { workflow_domain: "loan", approval_stage: "director_hr", signature_mode: "draw", signature_data_url: "https://example.test/loan.png", is_active: true },
      { workflow_domain: "leave", approval_stage: "hr_approver", signature_mode: "typed", signature_text: "HR Signature", is_active: true },
      { workflow_domain: "leave", approval_stage: "regional_manager", signature_mode: "draw", signature_data_url: "https://example.test/regional.png", is_active: true },
    ])).toEqual({
      signatureDataUrl: "https://example.test/regional.png",
      signatureText: null,
      signatureMode: "draw",
      source: "leave_registry",
    })
  })

  it("supports a saved typed signature in the leave signature registry", () => {
    expect(resolveRegionalManagerSignature(null, [
      { workflow_domain: "leave", approval_stage: "hr_approver", signature_mode: "typed", signature_text: "Kwame Mensah", is_active: true },
    ])).toEqual({
      signatureDataUrl: null,
      signatureText: "Kwame Mensah",
      signatureMode: "typed",
      source: "leave_registry",
    })
  })

  it("ignores inactive and non-leave registry signatures", () => {
    expect(resolveRegionalManagerSignature(null, [
      { workflow_domain: "leave", approval_stage: "hr_approver", signature_mode: "draw", signature_data_url: "https://example.test/old.png", is_active: false },
      { workflow_domain: "leave", approval_stage: "director_hr", signature_mode: "draw", signature_data_url: "https://example.test/unknown-active.png", is_active: null },
      { workflow_domain: "loan", approval_stage: "director_hr", signature_mode: "draw", signature_data_url: "https://example.test/loan.png", is_active: true }
    ])).toBeNull()
  })

  it("uses the saved profile signature only when no active leave signature exists", () => {
    expect(resolveRegionalManagerSignature("https://example.test/profile.png", [
      { workflow_domain: "leave", approval_stage: "hr_approver", signature_mode: "typed", signature_text: "", is_active: true },
    ])).toEqual({
      signatureDataUrl: "https://example.test/profile.png",
      signatureText: null,
      signatureMode: "draw",
      source: "profile",
    })
  })

  it("rejects an empty image data URL instead of treating it as a saved signature", () => {
    expect(resolveRegionalManagerSignature(null, [
      { workflow_domain: "leave", approval_stage: "hr_approver", signature_mode: "draw", signature_data_url: "data:image/png;base64,", is_active: true },
    ])).toBeNull()
    expect(resolveRegionalManagerSignature("data:image/png;base64,", [])).toBeNull()
  })
})
