import { describe, expect, it } from "vitest"
import {
  isRegionalManagerScopeMatch,
  isRegionalManagerLocationMatch,
  regionalManagerEligibleLocationIds,
  resolveOwnedLocationIdsForRegionalOffice,
  resolveRegionalOfficeIdFromLocation,
  type LocationHierarchyRow,
} from "../lib/regional-manager-scope"

const centralRo: LocationHierarchyRow = {
  id: "ro-central",
  name: "Central Regional Office",
  location_type: "regional_office",
  parent_location_id: null,
}

const agonaDistrict: LocationHierarchyRow = {
  id: "dist-agona",
  name: "Agona Swedru District",
  location_type: "district_office",
  parent_location_id: "ro-central",
}

const byId = new Map<string, LocationHierarchyRow>([
  [centralRo.id, centralRo],
  [agonaDistrict.id, agonaDistrict],
])

describe("regional manager scope", () => {
  it("resolves district staff to the parent regional office", () => {
    expect(resolveRegionalOfficeIdFromLocation(agonaDistrict, byId)).toBe("ro-central")
    expect(regionalManagerEligibleLocationIds(agonaDistrict, byId).sort()).toEqual(
      ["dist-agona", "ro-central"].sort(),
    )
  })

  it("keeps regional office staff on the regional office itself", () => {
    expect(resolveRegionalOfficeIdFromLocation(centralRo, byId)).toBe("ro-central")
    expect(regionalManagerEligibleLocationIds(centralRo, byId)).toEqual(["ro-central"])
  })

  it("matches a Regional Manager stationed at the parent regional office", () => {
    expect(isRegionalManagerLocationMatch("dist-agona", agonaDistrict, "ro-central", byId)).toBe(true)
    expect(isRegionalManagerLocationMatch("dist-agona", agonaDistrict, "dist-agona", byId)).toBe(true)
    expect(isRegionalManagerLocationMatch("dist-agona", agonaDistrict, "other-ro", byId)).toBe(false)
  })

  it("matches staff in an owned district or the same region without using department", () => {
    expect(isRegionalManagerScopeMatch("central", ["ro-central", "dist-agona"], "dist-agona", null)).toBe(true)
    expect(isRegionalManagerScopeMatch("central", ["ro-central"], "other-location", "central")).toBe(true)
    expect(isRegionalManagerScopeMatch("central", ["ro-central"], "other-location", "western")).toBe(false)
  })

  it("includes district locations linked through region_location_mappings", async () => {
    const resolveRows = (table: string, column: string, value: unknown) => {
      if (table === "geofence_locations" && column === "id") return { district_id: null }
      if (table === "geofence_locations" && column === "parent_location_id" && value === "regional-office") return [{ id: "direct-child" }]
      if (table === "region_location_mappings" && column === "regional_location_id") return [{ district_location_id: "mapped-district" }]
      if (table === "geofence_locations" && column === "parent_location_id" && Array.isArray(value) && value.includes("mapped-district")) return [{ id: "mapped-child" }]
      return []
    }
    const admin = {
      from(table: string) {
        let column = ""
        let value: unknown
        const query: any = {
          select: () => query,
          eq: (nextColumn: string, nextValue: unknown) => { column = nextColumn; value = nextValue; return query },
          in: (nextColumn: string, nextValue: unknown) => { column = nextColumn; value = nextValue; return query },
          maybeSingle: async () => ({ data: resolveRows(table, column, value), error: null }),
          then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
            Promise.resolve({ data: resolveRows(table, column, value), error: null }).then(resolve, reject),
        }
        return query
      },
    }

    await expect(resolveOwnedLocationIdsForRegionalOffice(admin as any, "regional-office")).resolves.toEqual([
      "regional-office",
      "direct-child",
      "mapped-district",
      "mapped-child",
    ])
  })

  it("does not treat non-regional sites as regional hierarchy", () => {
    const headOffice: LocationHierarchyRow = {
      id: "ho",
      name: "QCC Head Office",
      location_type: "facility",
      parent_location_id: null,
    }
    expect(resolveRegionalOfficeIdFromLocation(headOffice, byId)).toBeNull()
    expect(regionalManagerEligibleLocationIds(headOffice, byId)).toEqual([])
  })
})
