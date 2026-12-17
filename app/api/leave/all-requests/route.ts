import { createAdminClient, createClient } from "@/lib/supabase/server"
import { NextRequest, NextResponse } from "next/server"

async function fetchAllRequestPages(
  buildPage: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>,
) {
  const pageSize = 500
  const rows: any[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildPage(from, from + pageSize - 1)
    if (error) throw error
    const page = data || []
    rows.push(...page)
    if (page.length < pageSize) break
  }
  return rows
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    // Get user's role
    const { data: profile } = await supabase.from("user_profiles").select("role, department_id").eq("id", user.id).single()

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 })
    }

    // Expand allowed roles to include all HR-level roles
    const roleStr = String(profile.role || "").toLowerCase().trim()
    const allowedRoles = ["hr_leave_office", "leave_loan_officer", "admin", "director_hr", "manager_hr", "hr_office", "it-admin"]
    if (!allowedRoles.includes(roleStr)) {
      return NextResponse.json({ error: "Forbidden — requires HR role" }, { status: 403 })
    }

    const admin = await createAdminClient()

    if (searchParams.get("view") === "admin-planning") {
      if (!new Set(["admin", "administrator"]).has(roleStr)) {
        return NextResponse.json({ error: "Forbidden — only administrators may search all leave requests." }, { status: 403 })
      }

      const month = searchParams.get("month") || "01"
      const leaveYearPeriod = searchParams.get("leave_year_period") || "all"
      const search = String(searchParams.get("search") || "").trim().toLowerCase().slice(0, 80)
      const status = String(searchParams.get("status") || "all").trim().toLowerCase()
      const department = String(searchParams.get("department") || "all").trim().toLowerCase()
      const location = String(searchParams.get("location") || "all").trim().toLowerCase()
      const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1)
      const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get("page_size") || "25", 10) || 25))
      const monthNumber = month === "all" ? null : Number(month)
      if (monthNumber !== null && (!Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12)) {
        return NextResponse.json({ error: "Month must be all or a number from 1 to 12." }, { status: 400 })
      }
      if (leaveYearPeriod !== "all" && !/^\d{4}(?:\/\d{4})?$/.test(leaveYearPeriod)) {
        return NextResponse.json({ error: "Leave year period is invalid." }, { status: 400 })
      }
      if (monthNumber !== null && leaveYearPeriod === "all") {
        return NextResponse.json({ error: "Choose a leave year before filtering by month." }, { status: 400 })
      }

      const projection = `
        id, user_id, leave_type_key, leave_year_period, workflow_route, workflow_stage,
        preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date,
        requested_days, adjusted_days, entitlement_days, status, reason, adjustment_reason,
        adjustment_breakdown, memo_reference, memo_token, memo_generated,
        memo_generated_at, hr_approved_at, regional_manager_approved_at, regional_manager_name,
        regional_manager_approval_note, hr_office_reviewer_name, hr_office_reviewed_at,
        hod_reviewer_name, hod_decision, submitted_at, created_at, updated_at, is_archived,
        user_profiles!leave_plan_requests_user_id_fkey (
          id, first_name, last_name, employee_id, email, position, department_id,
          assigned_location_id, region_id, departments(name, code),
          geofence_locations!user_profiles_assigned_location_id_fkey(name, address)
        )
      `
      const buildPage = (from: number, to: number) => {
        let query = admin.from("leave_plan_requests").select(projection)
        query = searchParams.get("archived") === "true"
          ? query.eq("is_archived", true)
          : query.eq("is_archived", false)
        if (leaveYearPeriod !== "all") query = query.eq("leave_year_period", leaveYearPeriod)
        if (monthNumber !== null) {
          const targetYear = Number(leaveYearPeriod.split("/").at(-1))
          const rangeStart = `${targetYear}-${String(monthNumber).padStart(2, "0")}-01`
          const rangeEnd = new Date(Date.UTC(targetYear, monthNumber, 1)).toISOString().slice(0, 10)
          query = query
            .in("leave_type_key", ["annual", "annual_leave"])
            .or(`and(adjusted_start_date.gte.${rangeStart},adjusted_start_date.lt.${rangeEnd}),and(adjusted_start_date.is.null,preferred_start_date.gte.${rangeStart},preferred_start_date.lt.${rangeEnd})`)
        }
        return query.order("created_at", { ascending: false }).order("id", { ascending: true }).range(from, to)
      }

      let matchingRows: any[]
      try {
        matchingRows = await fetchAllRequestPages(buildPage)
      } catch (queryError: any) {
        console.error("[leave-admin-search] Could not load monthly request rows:", queryError?.message)
        return NextResponse.json({ error: "Unable to load the selected leave requests." }, { status: 500 })
      }
      const filteredRows = matchingRows.filter((row: any) => {
        const staff = row.user_profiles || {}
        const staffName = `${staff.first_name || ""} ${staff.last_name || ""}`.trim().toLowerCase()
        const employeeId = String(staff.employee_id || "").toLowerCase()
        const leaveType = String(row.leave_type_key || "").replace(/_/g, " ").toLowerCase()
        const rowStatus = String(row.status || "").replace(/_/g, " ").toLowerCase()
        const locationName = String(staff.geofence_locations?.name || "").toLowerCase()
        const departmentName = String(staff.departments?.name || "").toLowerCase()
        const queryMatch = !search || [staffName, employeeId, leaveType, rowStatus, String(row.id || "").toLowerCase(), String(row.preferred_start_date || "")].some((value) => value.includes(search))
        const statusMatch = status === "all" || String(row.status || "").toLowerCase() === status.replace(/\s+/g, "_")
        const locationMatch = location === "all" || locationName === location
        const departmentMatch = department === "all" || departmentName === department
        return queryMatch && statusMatch && locationMatch && departmentMatch
      })
      const totalCount = filteredRows.length
      const pageRows = filteredRows.slice((page - 1) * pageSize, page * pageSize)
      const requestIds = pageRows.map((row: any) => String(row.id || "")).filter(Boolean)
      const { data: reviewRows } = requestIds.length
        ? await admin.from("leave_plan_reviews").select("leave_plan_request_id, reviewer_id").in("leave_plan_request_id", requestIds)
        : { data: [] }
      const reviewerIds = [...new Set((reviewRows || []).map((row: any) => String(row.reviewer_id || "")).filter(Boolean))]
      const { data: reviewerProfiles } = reviewerIds.length
        ? await admin.from("user_profiles").select("id, first_name, last_name").in("id", reviewerIds)
        : { data: [] }
      const reviewerNameById = new Map((reviewerProfiles || []).map((reviewer: any) => [String(reviewer.id), `${reviewer.first_name || ""} ${reviewer.last_name || ""}`.trim()]))
      const reviewersByRequest: Record<string, string[]> = {}
      for (const review of reviewRows || []) {
        const requestId = String(review.leave_plan_request_id || "")
        const name = reviewerNameById.get(String(review.reviewer_id || "")) || ""
        if (requestId && name) (reviewersByRequest[requestId] ||= []).push(name)
      }
      const requests = pageRows.map((row: any) => ({
        ...row,
        user: row.user_profiles || null,
        memo_reference: row.memo_reference || row.reference_number || "",
        hod_reviewers: reviewersByRequest[String(row.id)] || [],
      }))
      return NextResponse.json({
        success: true,
        requests,
        pagination: { page, pageSize, totalCount, totalPages: Math.ceil(totalCount / pageSize) },
      })
    }

    const statusParam = searchParams.get("status")
    const searchParam = searchParams.get("search")
    const departmentParam = searchParams.get("department")
    const pageParam = searchParams.get("page") || "1"
    const pageSizeParam = searchParams.get("page_size") || "50"

    const page = Math.max(1, parseInt(pageParam, 10) || 1)
    const pageSize = Math.min(500, parseInt(pageSizeParam, 10) || 50)
    const offset = (page - 1) * pageSize

    // Fetch leave requests with user profiles
    // Sort by HR approval time (newest first), with fallback to submission date for unapproved requests
    let query = admin
      .from("leave_plan_requests")
      .select(
        `id, user_id, leave_type_key, preferred_start_date, preferred_end_date,
         requested_days, status, created_at, updated_at, hr_approved_at,
         user_profiles!user_id (id, first_name, last_name, email, department_id)`,
        { count: "exact" }
      )
      .eq("is_archived", false)
      .order("hr_approved_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })

    if (statusParam && statusParam !== "all") {
      query = query.eq("status", statusParam)
    }
    if (departmentParam) {
      query = query.eq("user_profiles.department_id", departmentParam)
    }
    if (searchParam) {
      query = query.or(
        `user_profiles.first_name.ilike.%${searchParam}%,user_profiles.last_name.ilike.%${searchParam}%,user_profiles.email.ilike.%${searchParam}%`
      )
    }

    query = query.range(offset, offset + pageSize - 1)

    const { data: requests, count: totalCount, error } = await query

    if (error) {
      console.error("[v0] Error fetching leave requests:", error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    // Collect all unique department_ids and resolve names in one query
    const deptIds = [...new Set((requests || []).map((r: any) => r.user_profiles?.department_id).filter(Boolean))]
    let deptMap: Record<string, string> = {}
    if (deptIds.length > 0) {
      const { data: depts } = await admin.from("departments").select("id, name").in("id", deptIds)
      deptMap = Object.fromEntries((depts || []).map((d: any) => [d.id, d.name]))
    }

    // Fetch all HOD reviewers for these requests
    const requestIds = (requests || []).map((r: any) => r.id).filter(Boolean)
    const hodReviewersMap: Record<string, string[]> = {}
    if (requestIds.length > 0) {
      const { data: reviewRows } = await admin
        .from("leave_plan_reviews")
        .select("leave_plan_request_id, reviewer_id")
        .in("leave_plan_request_id", requestIds)

      const reviewerIds = [...new Set((reviewRows || []).map((r: any) => r.reviewer_id).filter(Boolean))]
      if (reviewerIds.length > 0) {
        const { data: reviewerProfiles } = await admin
          .from("user_profiles")
          .select("id, first_name, last_name")
          .in("id", reviewerIds)

        const profileMap = new Map((reviewerProfiles || []).map((p: any) => [p.id, `${p.first_name || ""} ${p.last_name || ""}`.trim()]))
        for (const row of (reviewRows || [])) {
          const name = profileMap.get(row.reviewer_id) || ""
          if (!name) continue
          if (!hodReviewersMap[row.leave_plan_request_id]) hodReviewersMap[row.leave_plan_request_id] = []
          hodReviewersMap[row.leave_plan_request_id].push(name)
        }
      }
    }

    // Fetch resumption confirmation data from leave_resumption_notifications
    // Match by user_id + leave_end_date to link to leave_plan_requests
    const userIds = [...new Set((requests || []).map((r: any) => r.user_id).filter(Boolean))]
    const resumptionMap: Record<string, { staffConfirmed: boolean; hodConfirmed: boolean }> = {}
    if (userIds.length > 0) {
      const { data: resumptions } = await admin
        .from("leave_resumption_notifications")
        .select("user_id, leave_end_date, first_check_in_date, first_hod_rm_check_in_date")
        .in("user_id", userIds)
      if (resumptions) {
        for (const r of resumptions) {
          const key = `${r.user_id}::${r.leave_end_date}`
          resumptionMap[key] = {
            staffConfirmed: !!r.first_check_in_date,
            hodConfirmed: !!r.first_hod_rm_check_in_date,
          }
        }
      }
    }

    // Fetch existing resumption memos by staff_user_id + leave_end_date
    // (only needed for rows where both confirmations exist)
    const memoMap: Record<string, string> = {} // key: userId::endDate -> memoId
    if (userIds.length > 0) {
      const { data: memos } = await admin
        .from("leave_resumption_memos")
        .select("id, staff_user_id, leave_end_date")
        .in("staff_user_id", userIds)
      if (memos) {
        for (const m of memos) {
          const key = `${m.staff_user_id}::${m.leave_end_date}`
          memoMap[key] = m.id
        }
      }
    }

    const today = new Date()
    today.setHours(0, 0, 0, 0)

    const formattedRequests = (requests || []).map((req: any) => {
      const prof = req.user_profiles || {}
      const deptName = deptMap[prof.department_id] || "N/A"

      // Calculate days overdue: parse ISO date string without timezone issues
      let daysOverdue = 0
      const endDateStr: string = req.preferred_end_date || ""
      if (req.status === "hr_approved" && endDateStr) {
        const [year, month, day] = endDateStr.split("-").map(Number)
        const endDate = new Date(year, month - 1, day, 0, 0, 0, 0)
        const diff = Math.floor((today.getTime() - endDate.getTime()) / (1000 * 60 * 60 * 24))
        daysOverdue = Math.max(0, diff)
      }

      // Look up confirmation status and memo ID via user_id + leave_end_date
      const resumptionKey = `${req.user_id}::${endDateStr}`
      const confirmation = resumptionMap[resumptionKey] || { staffConfirmed: false, hodConfirmed: false }
      const resumptionMemoId = memoMap[resumptionKey] || null

      return {
        id: req.id,
        userId: req.user_id,
        staffName: `${prof.first_name || ""} ${prof.last_name || ""}`.trim() || "Unknown",
        staffEmail: prof.email,
        department: deptName,
        departmentId: prof.department_id,
        leaveType: req.leave_type_key,
        startDate: req.preferred_start_date,
        endDate: req.preferred_end_date,
        requestedDays: req.requested_days,
        status: req.status,
        hrApprovedAt: req.hr_approved_at,
        createdAt: req.created_at,
        updatedAt: req.updated_at,
        hodReviewers: hodReviewersMap[req.id] || [],
        daysOverdue,
        staffConfirmed: confirmation.staffConfirmed,
        hodConfirmed: confirmation.hodConfirmed,
        resumptionMemoId,
      }
    })

    return NextResponse.json({
      success: true,
      data: formattedRequests,
      pagination: {
        page,
        pageSize,
        totalCount: totalCount || 0,
        totalPages: Math.ceil((totalCount || 0) / pageSize),
      },
    })
  } catch (err: any) {
    console.error("[v0] Error in all-requests route:", err)
    return NextResponse.json({ error: String(err?.message || "Internal server error") }, { status: 500 })
  }
}
