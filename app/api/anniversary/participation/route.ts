import { NextResponse } from "next/server"
import { getAnniversaryCapabilities, type AnniversaryParticipation } from "@/lib/anniversary"
import { getAnniversaryContext, jsonError, loadRegionResolver } from "@/lib/anniversary-server"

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

    const [profiles, departments, themes, resolveRegion] = await Promise.all([
      admin
        .from("user_profiles")
        .select("id, role, first_name, last_name, assigned_location_id, department_id, departments(name)")
        .in("role", PARTICIPANT_ROLES)
        .eq("is_active", true),
      admin.from("departments").select("id, name").eq("is_active", true).order("name"),
      admin
        .from("anniversary_themes")
        .select("author_id, category, department_id, region_location_id, status")
        .neq("status", "draft"),
      loadRegionResolver(admin),
    ])
    if (profiles.error) throw profiles.error
    if (departments.error) throw departments.error
    if (themes.error) throw themes.error

    const departmentNames = new Map((departments.data || []).map((row) => [row.id, row.name]))
    const rows = themes.data || []
    const submittedAuthors = new Set(rows.filter((row) => row.category !== "department").map((row) => row.author_id))
    const forwardedDepartments = new Set(
      rows.filter((row) => row.category === "department" && row.status === "forwarded").map((row) => row.department_id),
    )
    const headedDepartments = new Set<string>()
    const officers: AnniversaryParticipation["officers"] = []

    for (const person of profiles.data || []) {
      const joinedDepartment = Array.isArray(person.departments) ? person.departments[0] : person.departments
      const departmentName = departmentNames.get(person.department_id) || String(joinedDepartment?.name || "")
      const kind = getAnniversaryCapabilities(person.role, departmentName).kind
      if (!kind) continue
      if (kind === "department") {
        if (person.department_id) headedDepartments.add(person.department_id)
        continue
      }
      const resolvedRegion = resolveRegion(person.assigned_location_id)
      officers.push({
        id: person.id,
        name: `${person.first_name || ""} ${person.last_name || ""}`.trim(),
        kind,
        region: resolvedRegion?.name || "No regional office",
        department: departmentNames.get(person.department_id) || "No department",
        submitted: submittedAuthors.has(person.id),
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
