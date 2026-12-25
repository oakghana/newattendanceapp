import { describe, expect, it, vi } from "vitest"
import { canItAdminCreateRole, isDistrictOfficerLocation } from "./it-admin-policy"
import { normalizeAppRole } from "./role-capabilities"
import { canAccessDepartmentThemeContent, canAdminDeleteRegionalTheme, getAnniversaryCapabilities } from "./anniversary"

type QueryResult = { data: unknown; error: null }

function query(result: QueryResult) {
  const chain: Record<string, unknown> = {}
  chain.select = vi.fn(() => chain)
  chain.eq = vi.fn(() => chain)
  chain.limit = vi.fn(async () => result)
  chain.maybeSingle = vi.fn(async () => result)
  return chain
}

function makeAdminDb(location: unknown, mappings: unknown[]) {
  const locationQuery = query({ data: location, error: null })
  const mappingQuery = query({ data: mappings, error: null })
  return {
    from: vi.fn((table: string) =>
      table === "geofence_locations" ? locationQuery : mappingQuery,
    ),
  }
}

describe("Anniversary department theme privacy", () => {
  it("lets a department head see their own content but only submission status for others", () => {
    const capabilities = getAnniversaryCapabilities("hr", "HR")
    expect(capabilities.isSecretariat).toBe(true)
    expect(capabilities.departmentHod).toBe(false)
    expect(capabilities.departmentContentRestricted).toBe(true)
    expect(canAccessDepartmentThemeContent(capabilities.departmentContentRestricted, "hr-id", "hr-id")).toBe(true)
    expect(canAccessDepartmentThemeContent(capabilities.departmentContentRestricted, "hr-id", "it-id")).toBe(false)
    expect(canAccessDepartmentThemeContent(capabilities.departmentContentRestricted, null, "it-id")).toBe(false)
  })

  it("preserves full theme access for Admin and explicitly assigned Secretariat roles", () => {
    const admin = getAnniversaryCapabilities("admin", "HR")
    const secretariat = getAnniversaryCapabilities("anniv_secretariat", "HR")
    expect(canAccessDepartmentThemeContent(admin.departmentContentRestricted, "hr-id", "it-id")).toBe(true)
    expect(canAccessDepartmentThemeContent(secretariat.departmentContentRestricted, "hr-id", "it-id")).toBe(true)
  })
})

describe("Admin regional theme deletion", () => {
  it("allows deletion only before a regional theme is forwarded", () => {
    expect(canAdminDeleteRegionalTheme(true, "district", "submitted")).toBe(true)
    expect(canAdminDeleteRegionalTheme(true, "regional_manager", "shortlisted")).toBe(true)
    expect(canAdminDeleteRegionalTheme(true, "regional_hr", "forwarded")).toBe(false)
    expect(canAdminDeleteRegionalTheme(true, "department", "submitted")).toBe(false)
    expect(canAdminDeleteRegionalTheme(false, "district", "submitted")).toBe(false)
  })
})

describe("IT Admin District Officer assignments", () => {
  it("normalizes the shorter Secretariat storage alias", () => {
    expect(normalizeAppRole("anniv_secretariat")).toBe("anniversary_secretariat")
  })

  it("allows District Officer as an IT Admin role", () => {
    expect(canItAdminCreateRole("district_officer")).toBe(true)
    expect(canItAdminCreateRole("admin")).toBe(false)
  })

  it("accepts locations linked through region_location_mappings", async () => {
    const adminDb = makeAdminDb(
      { name: "Kaase Inland Port", location_type: "facility", district_id: null },
      [{ id: "mapping-1" }],
    )

    await expect(isDistrictOfficerLocation(adminDb as never, "location-1")).resolves.toBe(true)
  })

  it("rejects an unrelated facility with no district mapping", async () => {
    const adminDb = makeAdminDb(
      { name: "Stores Facility", location_type: "facility", district_id: null },
      [],
    )

    await expect(isDistrictOfficerLocation(adminDb as never, "location-2")).resolves.toBe(false)
  })
})
