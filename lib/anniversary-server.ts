import "server-only"
import { NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isNonRegionalLocation } from "@/lib/location-mappings"
import {
  getAnniversaryCapabilities,
  type AnniversaryTheme,
  type PeriodSettings,
} from "@/lib/anniversary"

type Admin = Awaited<ReturnType<typeof createAdminClient>>

export const THEME_COLUMNS =
  "id, author_id, category, region_location_id, department_id, title, description, status, submitted_at, updated_at"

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

  const capabilities = getAnniversaryCapabilities(profile?.role)
  if (!profile || profile.is_active === false || !capabilities.authorised) {
    return { error: jsonError("You do not have access to the anniversary theme section.", 403) }
  }

  const department = Array.isArray(profile.departments) ? profile.departments[0] : profile.departments

  return {
    admin,
    userId: user.id,
    capabilities,
    profile: {
      name: `${profile.first_name || ""} ${profile.last_name || ""}`.trim(),
      employeeId: String(profile.employee_id || ""),
      position: String(profile.position || ""),
      departmentId: (profile.department_id as string | null) ?? null,
      departmentName: String((department as { name?: string } | null)?.name || ""),
      locationId: (profile.assigned_location_id as string | null) ?? null,
    },
  }
}

export type AnniversaryContext = Exclude<
  Awaited<ReturnType<typeof getAnniversaryContext>>,
  { error: NextResponse }
>

export async function loadRegionResolver(admin: Admin) {
  const [locationResult, mappingResult] = await Promise.all([
    admin.from("geofence_locations").select("id, name, location_type, parent_location_id"),
    admin.from("region_location_mappings").select("district_location_id, regional_location_id"),
  ])
  if (locationResult.error) throw locationResult.error
  if (mappingResult.error) throw mappingResult.error

  const locations = new Map((locationResult.data || []).map((row) => [String(row.id), row]))
  const mappings = new Map(
    (mappingResult.data || []).map((row) => [
      String(row.district_location_id),
      String(row.regional_location_id),
    ]),
  )

  return (locationId: string | null | undefined) => {
    if (!locationId) return null
    let current = locations.get(mappings.get(locationId) ?? locationId)
    for (let depth = 0; current && depth < 5; depth += 1) {
      if (current.location_type === "regional_office") {
        if (isNonRegionalLocation(current.name)) return null
        return { id: String(current.id), name: String(current.name).trim() }
      }
      current = locations.get(String(current.parent_location_id))
    }
    return null
  }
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
    title: row.title,
    description: row.description,
    status: row.status,
    category: row.category,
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
