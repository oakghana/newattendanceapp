import type { SupabaseClient } from "@supabase/supabase-js"
import { isNonRegionalLocation } from "./location-mappings"

export type LocationHierarchyRow = {
  id: string
  name?: string | null
  location_type?: string | null
  parent_location_id?: string | null
  district_id?: string | null
}

export function isRegionalManagerScopeMatch(
  managerRegionId: string | null | undefined,
  ownedLocationIds: string[],
  staffLocationId: string | null | undefined,
  staffRegionId: string | null | undefined,
): boolean {
  const managerRegion = String(managerRegionId || "")
  const staffRegion = String(staffRegionId || "")
  const staffLocation = String(staffLocationId || "")
  return Boolean(
    (managerRegion && staffRegion && managerRegion === staffRegion) ||
    (staffLocation && ownedLocationIds.includes(staffLocation)),
  )
}

/**
 * Resolve the regional office that owns a staff work location.
 * District offices are linked via parent_location_id to their regional office.
 * Staff at the regional office itself resolve to that same location.
 */
export function resolveRegionalOfficeIdFromLocation(
  location: LocationHierarchyRow | null | undefined,
  locationsById?: Map<string, LocationHierarchyRow> | Record<string, LocationHierarchyRow> | null,
): string | null {
  if (!location?.id) return null
  if (isNonRegionalLocation(location.name)) return null

  const type = String(location.location_type || "").toLowerCase().trim()
  if (type === "regional_office") return location.id

  const parentId = location.parent_location_id ? String(location.parent_location_id) : null
  if (parentId) {
    if (!locationsById) return parentId
    const parent =
      locationsById instanceof Map ? locationsById.get(parentId) : locationsById[parentId]
    if (!parent) return parentId
    if (isNonRegionalLocation(parent.name)) return null
    const parentType = String(parent.location_type || "").toLowerCase().trim()
    if (parentType === "regional_office" || !parentType) return parent.id
    if (parent.parent_location_id) return String(parent.parent_location_id)
    return parent.id
  }

  // Already at a regional-named site without explicit type, or unknown type with no parent.
  if (type === "district_office" || type === "facility") return null
  return location.id
}

/** Locations where a Regional Manager for this staff location may legitimately sit. */
export function regionalManagerEligibleLocationIds(
  staffLocation: LocationHierarchyRow | null | undefined,
  locationsById?: Map<string, LocationHierarchyRow> | Record<string, LocationHierarchyRow> | null,
): string[] {
  if (!staffLocation?.id) return []
  if (isNonRegionalLocation(staffLocation.name)) return []

  const ids = new Set<string>()
  ids.add(String(staffLocation.id))

  const regionalOfficeId = resolveRegionalOfficeIdFromLocation(staffLocation, locationsById)
  if (regionalOfficeId) ids.add(String(regionalOfficeId))

  return Array.from(ids)
}

export function isRegionalManagerLocationMatch(
  staffLocationId: string | null | undefined,
  staffLocation: LocationHierarchyRow | null | undefined,
  managerLocationId: string | null | undefined,
  locationsById?: Map<string, LocationHierarchyRow> | Record<string, LocationHierarchyRow> | null,
): boolean {
  const managerLoc = String(managerLocationId || "")
  if (!managerLoc) return false
  const eligible = regionalManagerEligibleLocationIds(
    staffLocation || (staffLocationId ? { id: String(staffLocationId) } : null),
    locationsById,
  )
  return eligible.includes(managerLoc)
}

/**
 * Resolve the locations a Regional Manager may review using both their profile
 * scope and the admin-managed Regional HR Office assignment map.
 */
export async function resolveOwnedLocationIdsForRegionalManager(
  admin: SupabaseClient,
  regionalManagerUserId: string,
  assignedLocationId: string | null | undefined,
  regionId?: string | null,
): Promise<string[]> {
  const ids = new Set(await resolveOwnedLocationIdsForRegionalOffice(admin, assignedLocationId, regionId))
  const [officeAssignmentResult, managerAssignmentResult] = await Promise.all([
    admin
      .from("regional_hr_office_locations")
      .select("location_id, region_id")
      .eq("regional_manager_user_id", regionalManagerUserId)
      .eq("is_active", true),
    admin
      .from("regional_manager_locations")
      .select("location_id")
      .eq("regional_manager_id", regionalManagerUserId)
      .eq("is_active", true),
  ])
  if (officeAssignmentResult.error) throw officeAssignmentResult.error
  if (managerAssignmentResult.error) throw managerAssignmentResult.error

  const mappedAssignments = [
    ...(officeAssignmentResult.data || []),
    ...(managerAssignmentResult.data || []).map((row: any) => ({ location_id: row.location_id, region_id: null })),
  ]
  for (const assignment of mappedAssignments) {
    let assignedRegionId = assignment.region_id || regionId || null
    if (assignment.region_id) {
      const { data: district, error: districtError } = await admin
        .from("districts")
        .select("region_id")
        .eq("id", assignment.region_id)
        .maybeSingle()
      if (districtError) throw districtError
      assignedRegionId = district?.region_id || assignment.region_id
    }
    const assignedLocationIds = await resolveOwnedLocationIdsForRegionalOffice(
      admin,
      assignment.location_id,
      assignedRegionId,
    )
    for (const id of assignedLocationIds) ids.add(id)
  }

  return Array.from(ids)
}


export async function findRegionalManagerReviewersForStaff(
  admin: SupabaseClient,
  staffUserId: string,
): Promise<Array<{ id: string; role: string }>> {
  const { data: staff, error: staffError } = await admin
    .from("user_profiles")
    .select("assigned_location_id, region_id")
    .eq("id", staffUserId)
    .maybeSingle()
  if (staffError) throw staffError
  const staffLocationId = String(staff?.assigned_location_id || "")
  const staffRegionId = String(staff?.region_id || "")
  if (!staffLocationId && !staffRegionId) return []

  const locationMap = await loadLocationHierarchyMap(admin, staffLocationId ? [staffLocationId] : [])
  const staffLocation = locationMap.get(staffLocationId) || (staffLocationId ? { id: staffLocationId } : null)
  if (staffLocationId && isNonRegionalLocation(staffLocation?.name)) return []

  const eligibleLocationIdSet = new Set(staffLocation ? regionalManagerEligibleLocationIds(staffLocation, locationMap) : [])
  if (staffLocationId) {
    const { data: regionalMappings, error: regionalMappingsError } = await admin
      .from("region_location_mappings")
      .select("regional_location_id")
      .eq("district_location_id", staffLocationId)
    if (regionalMappingsError) throw regionalMappingsError
    for (const mapping of regionalMappings || []) {
      if (mapping.regional_location_id) eligibleLocationIdSet.add(String(mapping.regional_location_id))
    }
  }
  const eligibleLocationIds = Array.from(eligibleLocationIdSet)
  const regionIds = Array.from(new Set([
    staffRegionId,
    ...Array.from(locationMap.values()).map((location) => String(location.district_id || "")),
  ].filter(Boolean)))
  if (!eligibleLocationIds.length && !regionIds.length) return []

  const [linkedReviewers, officeAssignments, managerAssignments, locationProfiles, regionalProfiles] = await Promise.all([
    admin.from("loan_hod_linkages").select("hod_user_id").eq("staff_user_id", staffUserId),
    eligibleLocationIds.length
      ? admin.from("regional_hr_office_locations").select("regional_manager_user_id").in("location_id", eligibleLocationIds).eq("is_active", true)
      : Promise.resolve({ data: [], error: null }),
    eligibleLocationIds.length
      ? admin.from("regional_manager_locations").select("regional_manager_id").in("location_id", eligibleLocationIds).eq("is_active", true)
      : Promise.resolve({ data: [], error: null }),
    eligibleLocationIds.length
      ? admin.from("user_profiles").select("id, role").in("assigned_location_id", eligibleLocationIds).eq("is_active", true)
      : Promise.resolve({ data: [], error: null }),
    staffRegionId
      ? admin.from("user_profiles").select("id, role").eq("region_id", staffRegionId).eq("is_active", true)
      : Promise.resolve({ data: [], error: null }),
  ])
  for (const result of [linkedReviewers, officeAssignments, managerAssignments, locationProfiles, regionalProfiles]) {
    if (result.error) throw result.error
  }

  const mappedRegionIds = regionIds
  const regionalOfficeAssignments = mappedRegionIds.length
    ? await admin.from("regional_hr_office_locations").select("regional_manager_user_id").in("region_id", mappedRegionIds).eq("is_active", true)
    : { data: [], error: null }
  if (regionalOfficeAssignments.error) throw regionalOfficeAssignments.error

  const candidateIds = new Set<string>()
  for (const row of linkedReviewers.data || []) if (row.hod_user_id) candidateIds.add(String(row.hod_user_id))
  for (const row of officeAssignments.data || []) if (row.regional_manager_user_id) candidateIds.add(String(row.regional_manager_user_id))
  for (const row of managerAssignments.data || []) if (row.regional_manager_id) candidateIds.add(String(row.regional_manager_id))
  for (const row of regionalOfficeAssignments.data || []) if (row.regional_manager_user_id) candidateIds.add(String(row.regional_manager_user_id))
  const managerRole = (role: string | null | undefined) =>
    ["regional_manager", "regional_manager_officer", "regional_manager_office", "regionalmanager"].includes(
      String(role || "").toLowerCase().trim().replace(/[\s-]+/g, "_"),
    )
  for (const row of locationProfiles.data || []) {
    if (managerRole(row.role)) candidateIds.add(String(row.id))
  }
  for (const row of regionalProfiles.data || []) {
    if (managerRole(row.role)) candidateIds.add(String(row.id))
  }
  if (!candidateIds.size) return []

  const { data: profiles, error: profilesError } = await admin
    .from("user_profiles")
    .select("id, role, is_active")
    .in("id", Array.from(candidateIds))
  if (profilesError) throw profilesError

  return (profiles || [])
    .filter((profile: any) => profile.is_active && managerRole(profile.role))
    .map((profile: any) => ({ id: String(profile.id), role: String(profile.role || "regional_manager") }))
}

export async function loadLocationHierarchyMap(
  admin: SupabaseClient,
  locationIds: Array<string | null | undefined>,
): Promise<Map<string, LocationHierarchyRow>> {
  const ids = Array.from(new Set(locationIds.map((id) => String(id || "")).filter(Boolean)))
  const map = new Map<string, LocationHierarchyRow>()
  if (ids.length === 0) return map

  const { data, error } = await admin
    .from("geofence_locations")
    .select("id, name, location_type, parent_location_id, district_id")
    .in("id", ids)

  if (error) throw error
  for (const row of data || []) {
    map.set(String((row as any).id), row as LocationHierarchyRow)
  }

  // Also load parents so district → regional office resolution works in one pass.
  const parentIds = Array.from(
    new Set(
      (data || [])
        .map((row: any) => String(row.parent_location_id || ""))
        .filter((id: string) => id && !map.has(id)),
    ),
  )
  if (parentIds.length > 0) {
    const { data: parents, error: parentError } = await admin
      .from("geofence_locations")
      .select("id, name, location_type, parent_location_id, district_id")
      .in("id", parentIds)
    if (parentError) throw parentError
    for (const row of parents || []) {
      map.set(String((row as any).id), row as LocationHierarchyRow)
    }
  }

  return map
}

/**
 * Find active Regional Managers who cover a staff location:
 * same location OR the parent regional office for district staff.
 */
export async function findRegionalManagersForLocation(
  admin: SupabaseClient,
  locationId: string | null | undefined,
  options?: { limit?: number },
): Promise<Array<{ id: string; assigned_location_id?: string | null; role?: string | null; position?: string | null }>> {
  if (!locationId) return []
  const limit = options?.limit ?? 20
  const locations = await loadLocationHierarchyMap(admin, [locationId])
  const staffLocation = locations.get(String(locationId)) || { id: String(locationId) }
  const eligibleIds = new Set(regionalManagerEligibleLocationIds(staffLocation, locations))
  const { data: mappedOffices, error: mappingError } = await admin
    .from("region_location_mappings")
    .select("regional_location_id")
    .eq("district_location_id", locationId)
  if (mappingError) throw mappingError
  for (const mapping of mappedOffices || []) {
    if (mapping.regional_location_id) eligibleIds.add(String(mapping.regional_location_id))
  }
  const eligibleLocationIds = Array.from(eligibleIds)
  if (eligibleLocationIds.length === 0) return []

  const { data, error } = await admin
    .from("user_profiles")
    .select("id, role, assigned_location_id, position, created_at")
    .in("assigned_location_id", eligibleLocationIds)
    .eq("role", "regional_manager")
    .eq("is_active", true)
    .order("created_at", { ascending: true })
    .limit(limit)

  if (error) throw error
  return data || []
}

/**
 * Locations "owned" by a Regional Manager/Regional HR Office's own regional office:
 * the regional office itself plus district offices linked by parent_location_id,
 * region_location_mappings, or districts.region_id.
 */
export async function resolveOwnedLocationIdsForRegionalOffice(
  admin: SupabaseClient,
  regionalOfficeLocationId: string | null | undefined,
  regionId?: string | null,
): Promise<string[]> {
  if (!regionalOfficeLocationId && !regionId) return []
  const ids = new Set<string>()
  if (regionalOfficeLocationId) ids.add(String(regionalOfficeLocationId))

  // Regional HR profiles may have a location but no region_id. Derive the
  // region from the office location's district before resolving its districts.
  let resolvedRegionId = regionId || null
  if (!resolvedRegionId && regionalOfficeLocationId) {
    const { data: office, error: officeError } = await admin
      .from("geofence_locations")
      .select("district_id")
      .eq("id", regionalOfficeLocationId)
      .maybeSingle()
    if (officeError) throw officeError
    if (office?.district_id) {
      const { data: district, error: districtError } = await admin
        .from("districts")
        .select("region_id")
        .eq("id", office.district_id)
        .maybeSingle()
      if (districtError) throw districtError
      resolvedRegionId = district?.region_id || null
    }
  }

  if (regionalOfficeLocationId) {
    const { data, error } = await admin
      .from("geofence_locations")
      .select("id")
      .eq("parent_location_id", regionalOfficeLocationId)
    if (error) throw error
    for (const row of data || []) ids.add(String((row as any).id))

    // Some regional offices link district locations through this mapping table
    // instead of geofence_locations.parent_location_id or districts.region_id.
    const { data: mappings, error: mappingError } = await admin
      .from("region_location_mappings")
      .select("district_location_id")
      .eq("regional_location_id", regionalOfficeLocationId)
    if (mappingError) throw mappingError
    const mappedDistrictLocationIds = Array.from(new Set((mappings || [])
      .map((mapping: any) => String(mapping.district_location_id || ""))
      .filter(Boolean)))
    for (const id of mappedDistrictLocationIds) ids.add(id)

    if (mappedDistrictLocationIds.length > 0) {
      const { data: mappedChildren, error: mappedChildrenError } = await admin
        .from("geofence_locations")
        .select("id")
        .in("parent_location_id", mappedDistrictLocationIds)
      if (mappedChildrenError) throw mappedChildrenError
      for (const row of mappedChildren || []) ids.add(String((row as any).id))
    }
  }

  if (resolvedRegionId) {
    const { data: districts, error: districtsError } = await admin
      .from("districts")
      .select("id")
      .eq("region_id", resolvedRegionId)
    if (districtsError) throw districtsError
    const districtIds = (districts || []).map((district: any) => String(district.id))
    if (districtIds.length) {
      const { data, error } = await admin
        .from("geofence_locations")
        .select("id")
        .in("district_id", districtIds)
      if (error) throw error
      for (const row of data || []) ids.add(String((row as any).id))
    }
  }

  return Array.from(ids)
}
