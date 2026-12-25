import { NextResponse } from "next/server"
import { getAnniversaryCapabilities, type AnniversaryParticipation } from "@/lib/anniversary"
import { getAnniversaryContext, jsonError, loadRegionResolver } from "@/lib/anniversary-server"
import { isNonRegionalLocation } from "@/lib/location-mappings"

export const dynamic = "force-dynamic"

const PARTICIPANT_ROLES = [
  "district_officer",
  "regional_hr",
  "regional_hr_office",
  "regional_hr_officer",
  "regional_hr_leave_office",
  "regional_leave_office",
  "regional_manager",
  "department_head",
  "accounts_executive",
  "hr_executive",
  "hr_executive_officer",
  "manager_hr",
  "director_hr",
  "transport_manager",
  "research_manager",
  "deputy_research_manager",
  "research_deputy_manager",
  "deputy_manager_research",
]

export async function GET() {
  try {
    const context = await getAnniversaryContext()
    if ("error" in context) return context.error
    if (!context.capabilities.isSecretariat) return jsonError("Secretariat access is required.", 403)
    const { admin } = context

    const [profiles, departments, themes, exclusions, resolveRegion] = await Promise.all([
      admin
        .from("user_profiles")
        .select("id, employee_id, role, first_name, last_name, position, assigned_location_id, department_id, departments(name), geofence_locations!user_profiles_assigned_location_id_fkey(name)")
        .in("role", PARTICIPANT_ROLES)
        .eq("is_active", true),
      admin.from("departments").select("id, name").eq("is_active", true).order("name"),
      admin
        .from("anniversary_themes")
        .select("author_id, category, department_id, region_location_id, status")
        .neq("status", "draft"),
      admin.from("anniversary_participant_exclusions").select("user_id"),
      loadRegionResolver(admin),
    ])
    if (profiles.error) throw profiles.error
    if (departments.error) throw departments.error
    if (themes.error) throw themes.error
    if (exclusions.error) throw exclusions.error

    const disabledParticipants = new Set((exclusions.data || []).map((row) => String(row.user_id)))

    const departmentNames = new Map((departments.data || []).map((row) => [row.id, row.name]))
    const rows = themes.data || []
    const submittedAuthors = new Set(rows.filter((row) => row.category !== "department").map((row) => row.author_id))
    const forwardedDepartments = new Set(
      rows.filter((row) => row.category === "department" && ["forwarded", "recommended", "final"].includes(row.status)).map((row) => row.department_id),
    )
    const trainingSchoolId = (departments.data || []).find((row) => String(row.name).toLowerCase() === "training school")?.id
    const headedDepartments = new Set<string>()
    const officers: AnniversaryParticipation["officers"] = []
    const departmentHeads: AnniversaryParticipation["departmentHeads"] = []

    for (const person of profiles.data || []) {
      const joinedDepartment = Array.isArray(person.departments) ? person.departments[0] : person.departments
      const departmentName = departmentNames.get(person.department_id) || String(joinedDepartment?.name || "")
      const joinedLocation = Array.isArray(person.geofence_locations) ? person.geofence_locations[0] : person.geofence_locations
      const locationName = String(joinedLocation?.name || "")
      const isTrainingSchoolManager = String(person.role).toLowerCase() === "regional_manager"
        && locationName.toLowerCase().includes("training school")
      const capabilities = getAnniversaryCapabilities(person.role, departmentName, locationName)
      const departmentId = isTrainingSchoolManager ? trainingSchoolId : person.department_id
      const regionName = isNonRegionalLocation(locationName)
        ? "Greater Accra"
        : resolveRegion(person.assigned_location_id)?.name || "No regional office"
      const name = `${person.first_name || ""} ${person.last_name || ""}`.trim()
      const employeeId = String(person.employee_id || "")
      const resolvedDepartment = departmentNames.get(departmentId) || departmentName || "No department"

      if (capabilities.departmentHod && departmentId) {
        headedDepartments.add(departmentId)
        departmentHeads.push({
          id: person.id,
          employeeId,
          name,
          role: String(person.role || ""),
          position: String(person.position || ""),
          region: regionName,
          department: resolvedDepartment,
          departmentForwarded: forwardedDepartments.has(departmentId),
          participationDisabled: disabledParticipants.has(String(person.id)),
        })
      }

      const kind = capabilities.kind
      if (!kind) continue
      officers.push({
        id: person.id,
        employeeId,
        name,
        kind,
        region: regionName,
        district: kind === "district" ? locationName || "No district assigned" : "",
        department: resolvedDepartment,
        submitted: submittedAuthors.has(person.id),
        participationDisabled: disabledParticipants.has(String(person.id)),
      })
    }

    const awaitingApproval = Array.from(
      new Set(
        rows
          .filter((row) => row.status === "shortlisted")
          .map((row) => resolveRegion(row.region_location_id)?.name || "Region"),
      ),
    ).sort()

    const participation: AnniversaryParticipation = {
      officers: officers.sort((a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name)),
      departmentHeads: departmentHeads.sort((a, b) => a.region.localeCompare(b.region) || a.department.localeCompare(b.department) || a.name.localeCompare(b.name)),
      departments: (departments.data || []).map((row) => ({
        id: row.id,
        name: row.name,
        hasHead: headedDepartments.has(row.id),
        forwarded: forwardedDepartments.has(row.id),
      })),
      awaitingApproval,
    }
    return NextResponse.json(participation)
  } catch (error) {
    console.error("[anniversary] Participation load failed:", error)
    return jsonError("Participation figures could not be loaded.", 500)
  }
}
