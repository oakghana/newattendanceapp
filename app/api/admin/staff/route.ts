import { type NextRequest, NextResponse } from "next/server"
import { createClient as createSupabaseClient } from "@supabase/supabase-js"
import { isNonRegionalLocation } from "@/lib/location-mappings"
import { isHodExemptRole } from "@/lib/hr-workflow"
import { resolveOwnedLocationIdsForRegionalOffice } from "@/lib/regional-manager-scope"
import { canItAdminCreateRole, canUpdateStaffByITAdmin, getEffectiveItAdminScope, IT_ADMIN_CREATABLE_ROLES, resolveItAdminRegionId } from "@/lib/it-admin-policy"

function createJsonResponse(data: any, status = 200) {
  return new NextResponse(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache, no-store, must-revalidate, private",
      Pragma: "no-cache",
      Expires: "0",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  })
}

export async function GET(request: NextRequest) {
  try {
    console.log("[v0] Staff API - Starting GET request")

    const startTime = Date.now()

    let createClient
    try {
      const supabaseModule = await import("@/lib/supabase/server")
      createClient = supabaseModule.createClient
    } catch (importError) {
      console.error("[v0] Staff API - Import error:", importError)
      return createJsonResponse(
        {
          success: false,
          error: "Server configuration error",
          data: [],
        },
        500,
      )
    }

    let supabase
    try {
      supabase = await createClient()
    } catch (clientError) {
      console.error("[v0] Staff API - Client creation error:", clientError)
      return createJsonResponse(
        {
          success: false,
          error: "Database connection error",
          data: [],
        },
        500,
      )
    }

    // Get authenticated user
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      console.error("[v0] Staff API - Auth error:", authError)
      return createJsonResponse({ success: false, error: "Authentication required", data: [] }, 401)
    }

    console.log("[v0] Staff API - User authenticated:", user.id)

    const urlParams = request.nextUrl.searchParams
    const searchTerm = urlParams.get("search")
    const departmentFilter = urlParams.get("department")
    const roleFilter = urlParams.get("role")
    const sortBy = urlParams.get("sortBy") || "created_at"
    const sortOrder = urlParams.get("sortOrder") || "desc"
    const page = parseInt(urlParams.get("page") || "1", 10)
    const trimmedSearchTerm = searchTerm?.trim() || ""
    const requestedLimit = parseInt(urlParams.get("limit") || "50", 10)
    const limit = trimmedSearchTerm ? Math.min(requestedLimit || 2000, 5000) : Math.min(requestedLimit || 50, 200)

    console.log("[v0] Staff API - Filters:", { searchTerm: trimmedSearchTerm, departmentFilter, roleFilter, sortBy, sortOrder, page, limit })

    // Build a direct service-role admin client to bypass RLS entirely
    const supabaseUrl =
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      "https://vgtajtqxgczhjboatvol.supabase.co"
    const serviceKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY
    const adminDb = createSupabaseClient(supabaseUrl, serviceKey!)

    // Fetch the requesting user's profile to check role and location (use admin client)
    const { data: requestingProfile } = await adminDb
      .from("user_profiles")
      .select("role, it_admin_scope, assigned_location_id, region_id, geofence_locations!user_profiles_assigned_location_id_fkey(name)")
      .eq("id", user.id)
      .single()

    // Build a server-side query with pagination and optional filters (returns count)
    let query = adminDb
      .from("user_profiles")
      .select(`
        id,
        employee_id,
        first_name,
        last_name,
        email,
        phone,
        department_id,
        position,
        role,
        it_admin_scope,
        it_admin_update_restricted,
        staff_category,
        hire_date,
        is_active,
        assigned_location_id,
        profile_image_url,
        region_id,
        is_on_leave,
        leave_status,
        annual_leave_days,
        sick_leave_days,
        date_of_appointment,
        years_of_service,
        contact_number,
        created_at,
        updated_at
      `, { count: 'exact' })

    const requestingRole = String(requestingProfile?.role || "").trim().toLowerCase().replace(/[\s-]+/g, "_")
    const requestingLocationName = String((requestingProfile as any)?.geofence_locations?.name || "")
    const itAdminScope = requestingRole === "it_admin"
      ? (isNonRegionalLocation(requestingLocationName) ? "head_office_it_admin" : getEffectiveItAdminScope(requestingProfile || {}))
      : null
    if (requestingRole === "it_admin" && !itAdminScope) {
      return createJsonResponse({ success: false, error: "An Administrator must assign an explicit IT Admin scope before staff access is granted." }, 403)
    }
    const isRegionalStaffAdministrator = requestingProfile?.assigned_location_id && (
      requestingRole === "regional_manager" ||
      (requestingRole === "it_admin" && itAdminScope === "regional_it_admin")
    )

    if (urlParams.get("lookup") === "hod_candidates") {
      if (!["admin", "administrator", "it_admin", "department_head", "manager_hr", "regional_manager"].includes(requestingRole)) {
        return createJsonResponse({ success: false, error: "Insufficient permissions", data: [] }, 403)
      }
      const { data: candidates, error: candidatesError } = await adminDb
        .from("user_profiles")
        .select("id, employee_id, first_name, last_name, email, position, role, department_id, assigned_location_id, is_active, departments(id, name, code), geofence_locations!user_profiles_assigned_location_id_fkey(id, name, location_type, parent_location_id, district_id)")
        .in("role", ["department_head", "manager_hr", "transport_manager", "regional_manager", "managing_director", "director_hr", "hr_executive", "hr_executive_officer", "accounts_executive"])
        .eq("is_active", true)
        .order("first_name", { ascending: true })
        .order("last_name", { ascending: true })
      if (candidatesError) return createJsonResponse({ success: false, error: candidatesError.message, data: [] }, 500)
      const compactCandidates = (candidates || []).filter((candidate: any) => {
        if (requestingRole !== "it_admin" || itAdminScope !== "head_office_it_admin") return true
        return isNonRegionalLocation(candidate?.geofence_locations?.name)
      })
      return createJsonResponse({ success: true, data: compactCandidates, total: compactCandidates.length })
    }

    if (isRegionalStaffAdministrator) {
      let scopeLocationIds: string[] = []
      let requestingRegionId: string | null = null
      try {
        requestingRegionId = await resolveItAdminRegionId(adminDb, requestingProfile)
        // Resolve owned locations from the assigned regional-office location even when no
        // region could be derived (e.g. the regional-office row has no district_id, which is
        // normal for top-level regional offices). resolveOwnedLocationIdsForRegionalOffice can
        // still find every district office linked via parent_location_id in that case.
        scopeLocationIds = await resolveOwnedLocationIdsForRegionalOffice(
          adminDb,
          requestingProfile.assigned_location_id,
          requestingRegionId,
        )
      } catch {
        scopeLocationIds = requestingProfile.assigned_location_id ? [requestingProfile.assigned_location_id] : []
      }
      if (scopeLocationIds.length === 0) {
        return createJsonResponse({ success: false, error: "No regional staff locations are assigned to this account." }, 403)
      }
      // Regional IT Admins may be assigned directly to a region rather than to
      // the regional-office location row. Include both representations so the
      // directory does not incorrectly report an empty scope.
      if (requestingRegionId) {
        query = query.or(
          `assigned_location_id.in.(${scopeLocationIds.join(",")}),region_id.eq.${requestingRegionId}`,
        )
      } else {
        query = query.in("assigned_location_id", scopeLocationIds)
      }
    }

    if (departmentFilter && departmentFilter !== "all") {
      query = query.eq("department_id", departmentFilter)
    }

    if (requestingRole === "it_admin" && roleFilter && roleFilter !== "all" && !canItAdminCreateRole(roleFilter)) {
      return createJsonResponse({ success: false, error: "IT Admins may filter only roles they are permitted to create." }, 403)
    }

    if (roleFilter && roleFilter !== "all") {
      if (roleFilter === "hr_leave_office") {
        query = query.in("role", ["hr_leave_office", "leave_loan_officer", "hr_office"])
      } else {
        query = query.eq("role", roleFilter)
      }
    }

    // Server-side search (use ILIKE for case-insensitive partial match)
    if (trimmedSearchTerm) {
      const pattern = `%${trimmedSearchTerm.replace(/%/g, '\\%')}%`
      // Search across first_name, last_name, email, employee_id, and position
      query = query.or(
        `first_name.ilike.${pattern},last_name.ilike.${pattern},email.ilike.${pattern},employee_id.ilike.${pattern},position.ilike.${pattern}`,
      )
    }

    const orderColumn = sortBy === "department" ? "department_id" : sortBy === "role" ? "role" : "created_at"
    const ascending = sortOrder === "asc"

    // Apply ordering and pagination
    const from = (page - 1) * limit
    const to = from + limit - 1
    query = query.order(orderColumn, { ascending }).range(from, to)

    // Execute paginated query with exact count
    const { data: staffPage, error: staffError, count: totalCount } = await query

    if (staffError) {
      console.error("[v0] Staff API - Query error:", staffError)
      return createJsonResponse({ success: false, error: "Failed to fetch staff", data: [], pagination: null }, 500)
    }

    const filteredStaff = staffPage || []

    const departmentIds = [...new Set(filteredStaff?.map((s) => s.department_id).filter(Boolean))]
    const locationIds = [...new Set(filteredStaff?.map((s) => s.assigned_location_id).filter(Boolean))]

    const [departmentsResult, locationsResult] = await Promise.all([
      departmentIds.length > 0
        ? adminDb.from("departments").select("id, name, code").in("id", departmentIds)
        : { data: [], error: null },
      locationIds.length > 0
        ? adminDb.from("geofence_locations").select("id, name, address").in("id", locationIds)
        : { data: [], error: null },
    ])

    const departmentsMap = new Map(departmentsResult.data?.map((d) => [d.id, d]) || [])
    const locationsMap = new Map(locationsResult.data?.map((l) => [l.id, l]) || [])

    let enrichedStaff =
      filteredStaff?.map((staffMember) => ({
        ...staffMember,
        departments: staffMember.department_id ? departmentsMap.get(staffMember.department_id) || null : null,
        geofence_locations: staffMember.assigned_location_id
          ? locationsMap.get(staffMember.assigned_location_id) || null
          : null,
      })) || []

    // Attach last modifier (who last changed the staff record) using audit_logs if available
    try {
      const staffIds = enrichedStaff.map((s) => s.id)
      if (staffIds.length > 0) {
        const { data: audits } = await adminDb
          .from("audit_logs")
          .select("user_id, action, record_id, created_at")
          .in("record_id", staffIds)
          .in("action", ["update_staff", "deactivate_staff", "create_staff"])
          .order("created_at", { ascending: false })

        const latestByRecord = new Map<string, any>()
        ;(audits || []).forEach((a: any) => {
          if (!latestByRecord.has(a.record_id)) latestByRecord.set(a.record_id, a)
        })

        const actorIds = [...new Set((audits || []).map((a: any) => a.user_id).filter(Boolean))]
        let actors: any[] = []
        if (actorIds.length > 0) {
          const { data: actorProfiles } = await adminDb.from("user_profiles").select("id, first_name, last_name, role").in("id", actorIds)
          actors = actorProfiles || []
        }

        const actorMap = new Map((actors || []).map((p: any) => [p.id, p]))

        enrichedStaff = enrichedStaff.map((s) => {
          const latest = latestByRecord.get(s.id)
          if (latest) {
            const actor = actorMap.get(latest.user_id)
            return {
              ...s,
              last_modified_by: actor
                ? { id: actor.id, name: `${actor.first_name} ${actor.last_name}`, role: actor.role, at: latest.created_at }
                : { id: latest.user_id, name: "Unknown", role: "unknown", at: latest.created_at },
            }
          }
          return s
        })
      }
    } catch (err) {
      console.error("[v0] Staff API - Failed to attach last_modified_by:", err)
    }

    // Attach HOD (Head of Department) information
    try {
      const staffIds = enrichedStaff.map((s) => s.id)
      if (staffIds.length > 0) {
        const { data: hodLinkages } = await adminDb
          .from("loan_hod_linkages")
          .select("staff_user_id, hod_user_id")
          .in("staff_user_id", staffIds)

        const { data: hodProfiles } = await adminDb
          .from("user_profiles")
          .select("id, first_name, last_name, role")
          .in("id", (hodLinkages || []).map((l: any) => l.hod_user_id).filter(Boolean))

        // Build map of staff_user_id → array of linked HODs
        const hodMap = new Map<string, any[]>()
        ;(hodLinkages || []).forEach((link: any) => {
          const hod = (hodProfiles || []).find((h: any) => h.id === link.hod_user_id)
          if (hod) {
            if (!hodMap.has(link.staff_user_id)) {
              hodMap.set(link.staff_user_id, [])
            }
            ;(hodMap.get(link.staff_user_id) as any[]).push({
              id: hod.id,
              name: `${hod.first_name} ${hod.last_name}`.trim(),
              role: hod.role,
            })
          }
        })

        enrichedStaff = enrichedStaff.map((s: any) => ({
          ...s,
          hod_links: hodMap.get(String(s.id)) || [],
        }))
      }
    } catch (err) {
      console.error("[v0] Staff API - Failed to attach HOD information:", err)
    }

    console.log("[v0] Staff API - Fetched page", page, "count", (enrichedStaff || []).length)
    console.log("[v0] Staff API - Response time:", Date.now() - startTime, "ms")

    return createJsonResponse({
      success: true,
      data: enrichedStaff,
      pagination: {
        page,
        limit,
        total: totalCount || 0,
        totalPages: Math.ceil((totalCount || 0) / limit),
      },
      message: "Staff fetched successfully",
    })
  } catch (error) {
    console.error("[v0] Staff API - Unexpected error:", error)
    return createJsonResponse(
      {
        success: false,
        error: "Internal server error",
        data: [],
        details: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    console.log("[v0] Staff API - Starting POST request")

    let supabase, adminSupabase
    try {
      const supabaseModule = await import("@/lib/supabase/server")
      supabase = await supabaseModule.createClient()

      // Create admin client — prefer service role key, fall back to anon for reads
      const { createClient } = await import("@supabase/supabase-js")
      const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "https://vgtajtqxgczhjboatvol.supabase.co"
      const serviceRoleKey =
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
        process.env.SUPABASE_ANON_KEY

      if (!supabaseUrl || !serviceRoleKey) {
        throw new Error("Missing Supabase credentials")
      }

      adminSupabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      })

      console.log("[v0] Staff API - Admin client created successfully")
    } catch (clientError) {
      console.error("[v0] Staff API POST - Client creation error:", clientError)
      return createJsonResponse(
        {
          success: false,
          error: "Database connection error",
        },
        500,
      )
    }

    // Get authenticated user
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return createJsonResponse({ success: false, error: "Authentication required" }, 401)
    }

    const { data: profile } = await adminSupabase.from("user_profiles").select("role, it_admin_scope, assigned_location_id, region_id").eq("id", user.id).single()
    const normalizedProfileRole = String(profile?.role || "")
      .trim()
      .toLowerCase()
      .replace(/[-\s]+/g, "_")
    const isAdministrator = ["admin", "administrator"].includes(normalizedProfileRole)
    const isItAdmin = ["it_admin", "itadmin"].includes(normalizedProfileRole)

    if (!profile || (!isAdministrator && !isItAdmin && !["regional_manager", "manager_hr"].includes(normalizedProfileRole))) {
      return createJsonResponse({ success: false, error: "Administrator, IT Admin, Regional Manager, or HR Manager access required" }, 403)
    }

    const body = await request.json()
  const { email, first_name, last_name, employee_id, department_id, position, staff_category, role, assigned_location_id, password, date_of_appointment, years_of_service, contact_number } =
  body

    // Regional HR Leave Office is an administrator-only role.
    if (["hr_leave_office", "leave_loan_officer", "hr_records", "hr_records_office", "regional_hr", "regional_hr_leave_office", "regional_hr_office", "regional_hr_officer"].includes(String(role).trim().toLowerCase()) && !isAdministrator) {
      const isLeaveLoanOfficer = String(role).trim().toLowerCase() === "leave_loan_officer"
      return createJsonResponse({ success: false, error: isLeaveLoanOfficer ? "Only administrators can assign the Leave & Loan Officer role" : "Only administrators can assign the Regional HR Leave Office role" }, 403)
    }

  const normalizedIncomingRole = String(role || "").trim().toLowerCase().replace(/[\s-]+/g, "_")
  if (normalizedIncomingRole === "district_officer") {
  if (!assigned_location_id) return createJsonResponse({ success: false, error: "District Officers must be assigned to a district location" }, 400)
  const { data: assignedLocation } = await adminSupabase.from("geofence_locations").select("name, location_type, district_id").eq("id", assigned_location_id).maybeSingle()
  const locationName = String(assignedLocation?.name || "").toLowerCase()
  const locationType = String(assignedLocation?.location_type || "").toLowerCase().replace(/[\s-]+/g, "_")
  const isDistrictLocation = Boolean(
    assignedLocation?.district_id ||
    locationType === "district" ||
    locationType.includes("district") ||
    locationName.includes("district"),
  )
  if (!assignedLocation || !isDistrictLocation) {
  return createJsonResponse({ success: false, error: "District Officers can only be assigned to district locations" }, 400)
  }
  }

    if (role === "regional_manager") {
      if (!assigned_location_id) {
        return createJsonResponse({ success: false, error: "Regional Managers must be assigned to a regional location" }, 400)
      }

      const { data: assignedLocation } = await adminSupabase
        .from("geofence_locations")
        .select("name")
        .eq("id", assigned_location_id)
        .maybeSingle()

      if (!assignedLocation || isNonRegionalLocation(assignedLocation.name)) {
        return createJsonResponse({ success: false, error: "Regional Managers can only be assigned to regional locations" }, 400)
      }
    }

    if (isItAdmin && !canItAdminCreateRole(normalizedIncomingRole)) {
      console.error("[v0] Staff API - IT-Admin attempted to create disallowed role:", role)
      return createJsonResponse(
        {
          success: false,
          error: "IT Admin cannot create this role",
          details: `IT Admin may only create the following roles: ${IT_ADMIN_CREATABLE_ROLES.join(", ")}`,
        },
        403,
      )
    }

    if (isItAdmin && normalizedIncomingRole === "department_head" && assigned_location_id) {
      const { data: assignedLocation } = await adminSupabase
        .from("geofence_locations")
        .select("name, location_type, district_id")
        .eq("id", assigned_location_id)
        .maybeSingle()
      const locationName = String(assignedLocation?.name || "").toLowerCase()
      const locationType = String(assignedLocation?.location_type || "").toLowerCase().replace(/[\s-]+/g, "_")
      if (!assignedLocation || assignedLocation.district_id || locationType.includes("regional") || locationType.includes("district") || /regional|district/.test(locationName)) {
        return createJsonResponse({ success: false, error: "IT Admins cannot assign Department Head at a regional or district location." }, 403)
      }
    }

    if (isItAdmin) {
      const scope = getEffectiveItAdminScope(profile || {})
      if (!scope) return createJsonResponse({ success: false, error: "An Administrator must assign an explicit IT Admin scope before this account can create staff." }, 403)
      const authorization = await canUpdateStaffByITAdmin(adminSupabase, profile, { assigned_location_id }, assigned_location_id)
      if (!authorization.allowed) return createJsonResponse({ success: false, error: authorization.reason }, 403)
    }

    if (role === "admin" && !isAdministrator) {
      console.error("[v0] Staff API - Non-administrator tried to create an admin user")
      return createJsonResponse(
        {
          success: false,
          error: "Only administrators can create Admin accounts",
          details: "You can only create: Staff, Department Head, Regional Manager, IT-Admin, NSP, Intern, or Contract users",
        },
        403,
      )
    }

    // Managing Director and Secretary can only be created by an Administrator
    if ((role === "managing_director" || role === "secretary") && !isAdministrator) {
      console.error("[v0] Staff API - Non-admin tried to create managing_director or secretary user")
      return createJsonResponse(
        {
          success: false,
          error: "Only administrators can create Managing Director or Secretary accounts",
        },
        403,
      )
    }

    const { data: existingAuthUser } = await adminSupabase.auth.admin.listUsers()
    const userExists = existingAuthUser.users.find((u) => u.email === email)

    if (userExists) {
      console.log("[v0] Staff API - User with email already exists:", email)
      return createJsonResponse(
        {
          success: false,
          error: "User with this email already exists",
          details: "Please use a different email address",
        },
        400,
      )
    }

    const { data: authUser, error: authCreateError } = await adminSupabase.auth.admin.createUser({
      email,
      password: password || "TempPassword123!", // Default password if not provided
      email_confirm: true, // Auto-confirm email for admin-created users
      user_metadata: {
        first_name,
        last_name,
        employee_id,
      },
    })

    if (authCreateError) {
      console.error("[v0] Staff API - Auth user creation error:", authCreateError.message)
      return createJsonResponse(
        {
          success: false,
          error: "Failed to create user account",
          details: authCreateError.message,
        },
        400,
      )
    }

    console.log("[v0] Staff API - Auth user created successfully:", authUser.user.id)

    const { data: existingProfile } = await adminSupabase
      .from("user_profiles")
      .select("id")
      .eq("id", authUser.user.id)
      .single()

    let newProfile, insertError

    if (existingProfile) {
      console.log("[v0] Staff API - Updating existing profile:", authUser.user.id)
      // Update existing profile
      const { data, error } = await adminSupabase
        .from("user_profiles")
        .update({
          email,
          first_name,
          last_name,
          employee_id,
          department_id: department_id || null,
          assigned_location_id: assigned_location_id || null,
          position: position || null,
          staff_category: staff_category || null,
          role: role || "staff",
          is_active: true,
          date_of_appointment: date_of_appointment || null,
          years_of_service: years_of_service !== undefined && years_of_service !== "" ? parseInt(String(years_of_service), 10) : null,
          contact_number: contact_number || null,
        })
        .eq("id", authUser.user.id)
        .select(`
          *,
          departments:department_id(id, name, code),
          geofence_locations:assigned_location_id(id, name, address)
        `)
        .single()

      newProfile = data
      insertError = error
    } else {
      console.log("[v0] Staff API - Creating new profile:", authUser.user.id)
      // Insert new profile
      const { data, error } = await adminSupabase
        .from("user_profiles")
        .insert({
          id: authUser.user.id,
          email,
          first_name,
          last_name,
          employee_id,
          department_id: department_id || null,
          assigned_location_id: assigned_location_id || null,
          position: position || null,
          staff_category: staff_category || null,
          role: role || "staff",
          is_active: true,
          date_of_appointment: date_of_appointment || null,
          years_of_service: years_of_service !== undefined && years_of_service !== "" ? parseInt(String(years_of_service), 10) : null,
          contact_number: contact_number || null,
        })
        .select(`
          *,
          departments:department_id(id, name, code),
          geofence_locations:assigned_location_id(id, name, address)
        `)
        .single()

      newProfile = data
      insertError = error
    }

    if (insertError) {
      console.error("[v0] Staff API - Profile insert/update error:", insertError)

      // Detect role enumeration constraint missing (common when adding new role values)
      if (String(insertError.message || "").toLowerCase().includes("role_check") || String(insertError.details || "").toLowerCase().includes("role_check") || String(insertError.message || "").toLowerCase().includes("audit_staff")) {
        // Clean up auth user
        await adminSupabase.auth.admin.deleteUser(authUser.user.id)
        return createJsonResponse(
          {
            success: false,
            error:
              "Database constraint prevents the new role from being saved. Please run the migration to update the user_profiles role constraint.",
            details:
              "Suggested SQL (Postgres):\nALTER TABLE user_profiles DROP CONSTRAINT IF EXISTS user_profiles_role_check;\nALTER TABLE user_profiles ADD CONSTRAINT user_profiles_role_check CHECK (role IN ('admin','it-admin','department_head','regional_manager','nsp','intern','contract','staff','audit_staff','accounts','loan_office','hr_leave_office','director_hr','manager_hr'));",
          },
          400,
        )
      }

      // Clean up auth user if profile creation fails
      await adminSupabase.auth.admin.deleteUser(authUser.user.id)
      return createJsonResponse(
        {
          success: false,
          error: "Failed to create staff profile",
          details: insertError.message,
        },
        400,
      )
    }

    console.log("[v0] Staff API - Staff member created successfully")

    // Auto-link staff to HOD: IT dept → IT HOD; regional/district → parent Regional Manager
    try {
      const newDeptId = (newProfile as any)?.department_id
      const newDeptName = String((newProfile as any)?.departments?.name || "").toLowerCase()
      const newDeptCode = String((newProfile as any)?.departments?.code || "").toLowerCase()
      const isItDept = newDeptName.includes("information") || newDeptName.includes(" it ") || newDeptCode === "it" || newDeptCode.startsWith("it")
      const assignedLocationId = (newProfile as any)?.assigned_location_id || assigned_location_id || null
      const locationName = String((newProfile as any)?.geofence_locations?.name || "")
      
      if (!isHodExemptRole((newProfile as any)?.role) && isItDept && newDeptId) {
        // Find the IT department head
        const { data: itHods } = await adminSupabase
          .from("user_profiles")
          .select("id, departments(name, code)")
          .eq("department_id", newDeptId)
          .eq("role", "department_head")
          .eq("is_active", true)
        
        // Verify it's actually an IT department head
        const verifiedItHod = itHods?.find((hod: any) => {
          const deptName = String((hod as any)?.departments?.name || "").toLowerCase()
          const deptCode = String((hod as any)?.departments?.code || "").toLowerCase()
          return deptName.includes("information") || deptName.includes(" it ") || deptCode === "it" || deptCode.startsWith("it")
        })
        
        if (verifiedItHod?.id && verifiedItHod.id !== authUser.user.id) {
          await adminSupabase.from("loan_hod_linkages").upsert(
            { staff_user_id: authUser.user.id, hod_user_id: verifiedItHod.id },
            { onConflict: "staff_user_id", ignoreDuplicates: false },
          )
          console.log("[v0] Staff API - Auto-linked IT staff to verified IT department HOD:", verifiedItHod.id)
        }
      } else if (!isHodExemptRole((newProfile as any)?.role) && assignedLocationId) {
        let resolvedLocationName = locationName
        if (!resolvedLocationName) {
          const { data: locRow } = await adminSupabase
            .from("geofence_locations")
            .select("name")
            .eq("id", assignedLocationId)
            .maybeSingle()
          resolvedLocationName = String(locRow?.name || "")
        }
        if (!isNonRegionalLocation(resolvedLocationName)) {
          const { findRegionalManagersForLocation } = await import("@/lib/regional-manager-scope")
          const managers = await findRegionalManagersForLocation(adminSupabase, assignedLocationId, { limit: 1 })
          if (managers[0]?.id && managers[0].id !== authUser.user.id) {
            await adminSupabase.from("loan_hod_linkages").upsert(
              {
                staff_user_id: authUser.user.id,
                hod_user_id: managers[0].id,
                location_id: assignedLocationId,
                created_by: user.id,
                updated_at: new Date().toISOString(),
              },
              { onConflict: "staff_user_id", ignoreDuplicates: false },
            )
            console.log("[v0] Staff API - Auto-linked regional staff to Regional Manager:", managers[0].id)
          }
        }
      }
    } catch (linkErr) {
      console.error("[v0] Staff API - HOD auto-link failed (non-fatal):", linkErr)
    }

    // write an audit log for creation
    try {
      await adminSupabase.from("audit_logs").insert({
        user_id: user.id,
        action: "create_staff",
        table_name: "user_profiles",
        record_id: authUser.user.id,
        new_values: newProfile,
        ip_address: null,
        user_agent: null,
      })
    } catch (auditErr) {
      console.error("[v0] Staff API - Failed to write audit log for create_staff:", auditErr)
    }

    return createJsonResponse(
      {
        success: true,
        data: newProfile,
        message: "Staff member created successfully",
      },
      201,
    )
  } catch (error) {
    console.error("[v0] Staff API POST - Unexpected error:", error)
    return createJsonResponse(
      {
        success: false,
        error: "Internal server error",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    )
  }
}

export async function OPTIONS() {
  return createJsonResponse({ message: "Method allowed" })
}
