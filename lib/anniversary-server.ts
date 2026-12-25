import "server-only"
import { NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isNonRegionalLocation } from "@/lib/location-mappings"
import { normalizeAppRole } from "@/lib/role-capabilities"
import {
  getAnniversaryCapabilities,
  type AnniversaryTheme,
  type PeriodSettings,
} from "@/lib/anniversary"

type Admin = Awaited<ReturnType<typeof createAdminClient>>

export const THEME_COLUMNS =
  "id, author_id, category, region_location_id, region_scope_id, department_id, title, description, status, submitted_at, updated_at, approved_by, approved_at"

export function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status })
}

export async function getAnniversaryContext() {
  const sessionClient = await createClient()
  const {
    data: { user },
  } = await sessionClient.auth.getUser()
  if (!user) return { error: jsonError("Please sign in.", 401) }

  const admin = await createAdminClient()
  const { data: profile, error } = await admin
    .from("user_profiles")
    .select(
      "id, role, is_active, first_name, last_name, employee_id, position, department_id, assigned_location_id, departments(name)",
    )
    .eq("id", user.id)
    .maybeSingle()
  if (error) return { error: jsonError("Your staff profile could not be checked.", 500) }

  const department = Array.isArray(profile?.departments) ? profile.departments[0] : profile?.departments
  let departmentName = String((department as { name?: string } | null)?.name || "")
  let departmentId = (profile?.department_id as string | null) ?? null
  let locationName = ""
  if (profile?.assigned_location_id) {
    const { data: location, error: locationError } = await admin
      .from("geofence_locations")
      .select("name")
      .eq("id", profile.assigned_location_id)
      .maybeSingle()
    if (locationError) return { error: jsonError("Your assigned work location could not be checked.", 500) }
    locationName = String(location?.name || "")
  }
  const isTrainingSchoolManager = normalizeAppRole(profile?.role) === "regional_manager"
    && locationName.toLowerCase().includes("training school")
  if (isTrainingSchoolManager) {
    const { data: trainingSchool, error: trainingSchoolError } = await admin
      .from("departments")
      .select("id, name")
      .ilike("name", "Training School")
      .maybeSingle()
    if (trainingSchoolError) return { error: jsonError("The Training School department could not be checked.", 500) }
    departmentId = (trainingSchool?.id as string | null) ?? null
    departmentName = String(trainingSchool?.name || "Training School")
  }
  const capabilities = getAnniversaryCapabilities(profile?.role, departmentName, locationName)
  if (!profile || profile.is_active === false || !capabilities.authorised) {
    return { error: jsonError("You do not have access to the anniversary theme section.", 403) }
  }

  const { data: exclusion, error: exclusionError } = await admin
    .from("anniversary_participant_exclusions")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle()
  if (exclusionError) return { error: jsonError("Your participation status could not be checked.", 500) }

  return {
    admin,
    userId: user.id,
    participationDisabled: Boolean(exclusion),
    capabilities,
    profile: {
      name: `${profile.first_name || ""} ${profile.last_name || ""}`.trim(),
      employeeId: String(profile.employee_id || ""),
      position: String(profile.position || ""),
      departmentId,
      departmentName,
      locationId: (profile.assigned_location_id as string | null) ?? null,
      locationName,
    },
  }
}

export type AnniversaryContext = Exclude<
  Awaited<ReturnType<typeof getAnniversaryContext>>,
  { error: NextResponse }
>

export async function loadRegionResolver(admin: Admin) {
  const [locationResult, mappingResult, districtResult, regionResult] = await Promise.all([
    admin.from("geofence_locations").select("id, name, location_type, parent_location_id, district_id"),
    admin.from("region_location_mappings").select("district_location_id, regional_location_id"),
    admin.from("districts").select("id, region_id"),
    admin.from("regions").select("id, name"),
  ])
  if (locationResult.error) throw locationResult.error
  if (mappingResult.error) throw mappingResult.error
  if (districtResult.error) throw districtResult.error
  if (regionResult.error) throw regionResult.error

  const locations = new Map((locationResult.data || []).map((row) => [String(row.id), row]))
  const mappings = new Map(
    (mappingResult.data || []).map((row) => [
      String(row.district_location_id),
      String(row.regional_location_id),
    ]),
  )
  const districtRegions = new Map((districtResult.data || []).map((row) => [String(row.id), String(row.region_id || "")]))
  const regionNames = new Map((regionResult.data || []).map((row) => [String(row.id), String(row.name).trim()]))

  return (locationId: string | null | undefined) => {
    if (!locationId) return null
    let current = locations.get(mappings.get(locationId) ?? locationId)
    for (let depth = 0; current && depth < 5; depth += 1) {
      if (current.location_type === "regional_office") {
        if (isNonRegionalLocation(current.name)) return null
        const canonicalRegionId = current.district_id ? districtRegions.get(String(current.district_id)) : null
        return {
          id: String(current.id),
          scopeId: canonicalRegionId ? `region:${canonicalRegionId}` : `office:${current.id}`,
          name: (canonicalRegionId && regionNames.get(canonicalRegionId)) || String(current.name).trim(),
        }
      }
      current = locations.get(String(current.parent_location_id))
    }
    return null
  }
}

export async function districtOfficerIdsForScope(
  admin: Admin,
  resolveRegion: (locationId: string | null | undefined) => { scopeId: string } | null,
  scopeId: string,
): Promise<string[]> {
  const { data, error } = await admin
    .from("user_profiles")
    .select("id, assigned_location_id")
    .eq("role", "district_officer")
    .eq("is_active", true)
  if (error) throw error
  return (data || [])
    .filter((profile) => resolveRegion(profile.assigned_location_id)?.scopeId === scopeId)
    .map((profile) => String(profile.id))
}

export async function loadPeriod(admin: Admin): Promise<PeriodSettings> {
  const { data, error } = await admin
    .from("anniversary_theme_settings")
    .select("opens_at, closes_at, regional_deadline, department_deadline, review_deadline, manually_closed")
    .eq("id", 1)
    .maybeSingle()
  if (error) throw error
  return (
    (data as PeriodSettings | null) ?? {
      opens_at: null,
      closes_at: null,
      regional_deadline: null,
      department_deadline: null,
      review_deadline: null,
      manually_closed: false,
    }
  )
}

export async function toThemes(admin: Admin, rows: any[]): Promise<AnniversaryTheme[]> {
  if (!rows.length) return []
  const authorIds = Array.from(new Set(rows.map((row) => String(row.author_id))))
  const departmentIds = Array.from(new Set(rows.map((row) => row.department_id).filter(Boolean)))

  const [authors, departments, resolveRegion] = await Promise.all([
    admin.from("user_profiles").select("id, first_name, last_name").in("id", authorIds),
    departmentIds.length
      ? admin.from("departments").select("id, name").in("id", departmentIds)
      : Promise.resolve({ data: [], error: null }),
    loadRegionResolver(admin),
  ])
  if (authors.error) throw authors.error
  if (departments.error) throw departments.error

  const authorNames = new Map(
    (authors.data || []).map((row) => [row.id, `${row.first_name || ""} ${row.last_name || ""}`.trim()]),
  )
  const departmentNames = new Map((departments.data || []).map((row) => [row.id, row.name]))

  return rows.map((row) => ({
    id: row.id,
    authorId: row.author_id,
    title: row.title,
    description: row.description,
    status: row.status,
    category: row.category,
    regionScopeId: row.region_scope_id ?? null,
    submittedAt: row.submitted_at,
    updatedAt: row.updated_at,
    authorName: authorNames.get(row.author_id) || "Staff member",
    origin:
      row.category === "department"
        ? `${departmentNames.get(row.department_id) || "Department"} Department`
        : resolveRegion(row.region_location_id)?.name || "Region",
  }))
}

export async function auditAnniversary(
  admin: Admin,
  userId: string,
  action: string,
  recordId: string | null,
  newValues: unknown,
  oldValues: unknown = null,
) {
  const { error } = await admin.from("audit_logs").insert({
    user_id: userId,
    action: `ANNIVERSARY_${action}`,
    table_name: recordId ? "anniversary_themes" : "anniversary_theme_settings",
    record_id: recordId,
    old_values: oldValues,
    new_values: newValues,
  })
  if (error) console.error("[anniversary] Audit log insert failed:", error.message)
}
