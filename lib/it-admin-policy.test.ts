import { describe, expect, it, vi } from "vitest"
import { canItAdminCreateRole, isDistrictOfficerLocation } from "./it-admin-policy"
import { getAnniversaryCapabilities } from "./anniversary"
import { normalizeAppRole } from "./role-capabilities"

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

describe("IT Admin District Officer assignments", () => {
  it("normalizes the shorter Secretariat storage alias to the Secretariat capability", () => {
    expect(normalizeAppRole("anniv_secretariat")).toBe("anniversary_secretariat")
    expect(getAnniversaryCapabilities("anniv_secretariat").isSecretariat).toBe(true)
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
