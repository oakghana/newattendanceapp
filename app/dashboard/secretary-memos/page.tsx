import { createClientAndGetUser, createAdminClient } from "@/lib/supabase/server"
import { redirect } from "next/navigation"
import { SecretaryMemosClient } from "./secretary-memos-client"
import { regionalSecretaryRoles, resolveMemoVisibilityScope } from "@/lib/hr-workflow"
import { resolveOwnedLocationIdsForRegionalManager } from "@/lib/regional-manager-scope"
import { canAccessMemoConsole, isHrExecutiveRole } from "@/lib/role-capabilities"
import { calculateAnnualLeaveMemoBreakdown, calculateAnnualLeaveMemoDates, extractAlreadyEnjoyedDays } from "@/lib/annual-leave-calculator"
import { resolveEntitlementFromProfile } from "@/lib/annual-leave-entitlement"

function getLeaveMemoSummary(request: any, profile: any, holidayDates: string[]): { grantedDays: number; endDate: string } {
  const leaveType = String(request.leave_type_key || "").toLowerCase().replace(/[\s-]+/g, "_")
  const breakdown = request.adjustment_breakdown && typeof request.adjustment_breakdown === "object" && !Array.isArray(request.adjustment_breakdown)
    ? request.adjustment_breakdown
    : {}
  const currentStart = String(request.adjusted_start_date || request.preferred_start_date || "").slice(0, 10)
  const currentEnd = String(request.adjusted_end_date || request.preferred_end_date || "").slice(0, 10)
  const currentAdjustedDays = Number(request.adjusted_days ?? request.requested_days ?? 0)
  const savedTable = breakdown.office_memo_table || breakdown.regional_manager_memo_table
  const tableGrantedDays = Number(savedTable?.granted_days)
  const tableStart = String(savedTable?.start_date || "").slice(0, 10)
  const tableEnd = String(savedTable?.end_date || "").slice(0, 10)
  const sourceStart = String(savedTable?.source_start_date || tableStart).slice(0, 10)
  const sourceEnd = String(savedTable?.source_end_date || tableEnd).slice(0, 10)
  const savedManualOverrideIsCurrent = savedTable?.manual_granted_days_override === true
    && Number.isInteger(tableGrantedDays) && tableGrantedDays >= 1 && tableGrantedDays <= 365
    && tableStart === currentStart && tableEnd === currentEnd
    && sourceStart === currentStart && sourceEnd === currentEnd
    && Number(savedTable?.source_granted_days ?? tableGrantedDays) === tableGrantedDays
    && currentAdjustedDays === tableGrantedDays

  if (savedManualOverrideIsCurrent) return { grantedDays: tableGrantedDays, endDate: tableEnd }
  if (!['annual', 'annual_leave'].includes(leaveType)) {
    if (Number.isInteger(currentAdjustedDays) && currentAdjustedDays > 0) return { grantedDays: currentAdjustedDays, endDate: currentEnd }
    const start = new Date(`${currentStart}T00:00:00`)
    const end = new Date(`${currentEnd}T00:00:00`)
    const dateSpan = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1
    return { grantedDays: Number.isFinite(dateSpan) && dateSpan > 0 ? dateSpan : 0, endDate: currentEnd }
  }

  const priorLeaveDays = Math.max(0, Number(request.prior_leave_days_deducted ?? breakdown.prior_leave_days ?? 0))
  const hasStoredPriorDays = request.prior_leave_days_deducted != null || breakdown.prior_leave_days != null
  const daysAlreadyEnjoyed = hasStoredPriorDays
    ? priorLeaveDays
    : Math.max(0, Number(extractAlreadyEnjoyedDays(request.adjustment_reason || request.reason) || 0))
  const outstandingDays = Math.max(0, Number(request.outstanding_leave_days_added ?? breakdown.outstanding_days ?? 0))
  const travellingDays = Math.max(0, Number(request.travelling_days_added ?? breakdown.travelling_days ?? 2))
  const profileEntitlement = profile ? resolveEntitlementFromProfile(profile).annualLeaveDays : 0
  const baseEntitlementDays = Math.max(0, Number(profileEntitlement || request.entitlement_days || request.requested_days || 0))
  const annualBreakdown = calculateAnnualLeaveMemoBreakdown({ baseEntitlementDays, daysAlreadyEnjoyed, outstandingDays, travellingDays })
  if (!/^\d{4}-\d{2}-\d{2}$/.test(currentStart)) {
    return { grantedDays: annualBreakdown.grantedDays, endDate: currentEnd }
  }
  const annualMemoDates = calculateAnnualLeaveMemoDates({
    startDate: currentStart,
    entitlementDays: annualBreakdown.baseEntitlementDays + annualBreakdown.outstandingDays,
    grantedDays: annualBreakdown.grantedDays,
    travellingDays: annualBreakdown.travellingDays,
    holidayDates,
  })
  const calculatedEnd = annualMemoDates.endDate.toISOString().slice(0, 10)
  const savedDateIsNotShorter = currentAdjustedDays === annualMemoDates.grantedDays && currentEnd >= calculatedEnd
  return { grantedDays: annualMemoDates.grantedDays, endDate: savedDateIsNotShorter ? currentEnd : calculatedEnd }
}

export default async function SecretaryMemosPage() {
  const { user, authError } = await createClientAndGetUser()
  if (authError || !user) redirect("/auth/login")

  const admin = await createAdminClient()

  const { data: profile } = await admin
    .from("user_profiles")
    .select("id, role, first_name, last_name, profile_image_url, region_id, assigned_location_id, departments(name)")
    .eq("id", user.id)
    .maybeSingle()

  // The proxy has already validated the role. Administrators and secretaries
  // may use the memo console without being sent back to the login screen.
  const normalizedRole = String(profile?.role || "").toLowerCase().replace(/[\s-]+/g, "_")
  const canUseMemoConsole = canAccessMemoConsole(normalizedRole) || regionalSecretaryRoles(normalizedRole) || ["hr_records", "hr_records_officer", "hr_records_manager", "regional_manager", "managing_director"].includes(normalizedRole)
  if (!profile || !canUseMemoConsole) {
    redirect("/dashboard/attendance")
  }
  const isHrExecutive = isHrExecutiveRole(normalizedRole)
  const isAdministrator = normalizedRole === "admin" || normalizedRole === "administrator"

  const visibility = await resolveMemoVisibilityScope(admin, user.id, normalizedRole)
  const isRegionalManager = normalizedRole === "regional_manager"
  const effectiveVisibility = isRegionalManager
    ? { ...visibility, regionIds: profile.region_id ? [profile.region_id] : [], locationIds: profile.assigned_location_id ? [profile.assigned_location_id] : [] }
    : visibility
  let scopedStaffIds = effectiveVisibility.staffIds
  if (isRegionalManager) {
    const managerLocationIds = await resolveOwnedLocationIdsForRegionalManager(admin, user.id, profile.assigned_location_id, profile.region_id)
    const [staffByLocation, staffByRegion] = await Promise.all([
      managerLocationIds.length
        ? admin.from("user_profiles").select("id").in("assigned_location_id", managerLocationIds)
        : Promise.resolve({ data: [], error: null }),
      profile.region_id
        ? admin.from("user_profiles").select("id").eq("region_id", profile.region_id)
        : Promise.resolve({ data: [], error: null }),
    ])
    if (staffByLocation.error) throw staffByLocation.error
    if (staffByRegion.error) throw staffByRegion.error
    scopedStaffIds = [...new Set([...(staffByLocation.data || []), ...(staffByRegion.data || [])].map((row: any) => String(row.id || "")).filter(Boolean))]
  }
  const isHrRecords = ["hr_records", "hr_records_officer", "hr_records_manager"].includes(normalizedRole)
  const isNationwideLeaveRecordsViewer = isAdministrator || isHrExecutive || isHrRecords || normalizedRole === "managing_director"
  const isRhedOffice = ["regional_hr_head", "regional_hr_officer", "regional_hr_office", "regional_hr_leave_office", "regional_hr", "regional_leave_office"].includes(normalizedRole)
  const isRegionalHrMemoViewer = isRhedOffice && visibility.isRegional && !isRegionalManager
  const regionalHrStaffIdSet = new Set<string>()
  if (isRegionalHrMemoViewer) {
    if (visibility.locationIds.length > 0) {
      const { data, error } = await admin.from("user_profiles").select("id").in("assigned_location_id", visibility.locationIds)
      if (error) throw error
      for (const row of data || []) regionalHrStaffIdSet.add(String(row.id))
    }
    if (visibility.regionIds.length > 0) {
      const regionFallbackQuery = admin.from("user_profiles").select("id").in("region_id", visibility.regionIds)
      const { data, error } = visibility.locationIds.length > 0
        ? await regionFallbackQuery.is("assigned_location_id", null)
        : await regionFallbackQuery
      if (error) throw error
      for (const row of data || []) regionalHrStaffIdSet.add(String(row.id))
    }
  }
  const regionalHrStaffIds = Array.from(regionalHrStaffIdSet)

  // Fetch approved loan memos (HR Executive approved stage and above)
  // Includes: awaiting_director_hr (HR signed, awaiting MD), approved_director (MD approved), staff_receiving_funds, partially_recovered
  const { data: loanMemos } = await admin
    .from("loan_requests")
    .select(`
      id,
      request_number,
      loan_type_label,
      fixed_amount,
      requested_amount,
      status,
      created_at,
      md_approved_at,
      md_approved_by_name,
      director_hr_id,
      is_imported,
      hod_review_note,
      staff_full_name,
      staff_number,
      user_id,
      user_profiles!user_id (
        first_name,
        last_name,
        employee_id,
        profile_image_url,
        departments(name),
        geofence_locations!user_profiles_assigned_location_id_fkey(name)
      )
    `)
    .in("status", [
    "approved_director",
    "pending_hr_records_reference",
    "referenced",
    "staff_receiving_funds",
    "partially_recovered",
    "fully_recovered",
  ])
  .order("created_at", { ascending: false })
    .limit(300)

  const historicLoan = (memo: any) => Boolean(memo.is_imported) || String(memo.hod_review_note || "").toLowerCase().includes("bulk imported by administrator")
  const visibleLoanMemos = isHrExecutive
    ? (loanMemos || []).filter((memo: any) => !historicLoan(memo))
    : scopedStaffIds
    ? (loanMemos || []).filter((memo: any) => !historicLoan(memo) && memo.user_id && scopedStaffIds.includes(memo.user_id))
    : (loanMemos || []).filter((memo: any) => !historicLoan(memo) && (isAdministrator || memo.status !== "archived"))

  // Approved regional annual memos must be scoped before the cap so busy
  // nationwide traffic cannot crowd a Regional HR head's staff out of the list.
  const leaveMemoSelect = "id, leave_type_key, status, workflow_route, workflow_stage, staff_category, preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date, requested_days, adjusted_days, entitlement_days, outstanding_leave_days_added, holiday_days_deducted, prior_leave_days_deducted, travelling_days_added, adjustment_reason, adjustment_breakdown, memo_reference, memo_reference_locked, reason, created_at, hr_approved_at, hr_approval_note, memo_token, user_id, hr_approver_id, is_archived"
  const leaveMemoStatuses = ["hod_approved", "hr_approved", "approved", "regional_manager_approved", "hr_rejected", "pending_hr_leave_processing"]
  let rawLeaveMemos: any[] = []

  if (isRegionalHrMemoViewer) {
    const staffChunks: string[][] = []
    for (let index = 0; index < regionalHrStaffIds.length; index += 150) {
      staffChunks.push(regionalHrStaffIds.slice(index, index + 150))
    }
    const scopedResults = await Promise.all(staffChunks.map(async (staffIds) => {
      const rows: any[] = []
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await admin
          .from("leave_plan_requests")
          .select(leaveMemoSelect)
          .in("workflow_route", ["regional", "regional_hr"])
          .ilike("leave_type_key", "annual%")
          .in("user_id", staffIds)
          .or("is_archived.is.null,is_archived.eq.false")
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(offset, offset + 499)
        if (error) return { data: rows, error }
        const batch = data || []
        rows.push(...batch)
        if (batch.length < 500) break
      }
      return { data: rows, error: null }
    }))
    const scopeError = scopedResults.find((result) => result.error)?.error
    if (scopeError) {
      console.error("[secretary-memos] Regional HR annual leave query failed:", scopeError.message)
      rawLeaveMemos = []
    } else {
      rawLeaveMemos = scopedResults
        .flatMap((result) => result.data || [])
        .sort((left: any, right: any) => String(right.created_at || "").localeCompare(String(left.created_at || "")))
    }
  } else if (scopedStaffIds !== null) {
    const staffChunks: string[][] = []
    for (let index = 0; index < scopedStaffIds.length; index += 150) {
      staffChunks.push(scopedStaffIds.slice(index, index + 150))
    }
    const scopedResults = await Promise.all(staffChunks.map((staffIds) =>
      admin
        .from("leave_plan_requests")
        .select(leaveMemoSelect)
        .in("status", leaveMemoStatuses)
        .in("user_id", staffIds)
        .or("is_archived.is.null,is_archived.eq.false")
        .order("created_at", { ascending: false })
        .limit(300),
    ))
    const scopeError = scopedResults.find((result) => result.error)?.error
    if (scopeError) {
      console.error("[secretary-memos] Regional leave memo query failed:", scopeError.message)
    } else {
      rawLeaveMemos = scopedResults
        .flatMap((result) => result.data || [])
        .sort((left: any, right: any) => String(right.created_at || "").localeCompare(String(left.created_at || "")))
        .slice(0, 300)
    }
  } else if (isNationwideLeaveRecordsViewer) {
    const pageSize = 500
    const nationwideRows: any[] = []
    let queryError: any = null
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await admin
        .from("leave_plan_requests")
        .select(leaveMemoSelect)
        .or("is_archived.is.null,is_archived.eq.false")
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(offset, offset + pageSize - 1)
      if (error) {
        queryError = error
        break
      }
      const batch = data || []
      nationwideRows.push(...batch)
      if (batch.length < pageSize) break
    }
    if (queryError) {
      console.error("[secretary-memos] Nationwide leave memo query failed:", queryError.message)
      rawLeaveMemos = []
    } else {
      rawLeaveMemos = nationwideRows
    }
  } else {
    const { data, error } = await admin
      .from("leave_plan_requests")
      .select(leaveMemoSelect)
      .in("status", leaveMemoStatuses)
      .or("is_archived.is.null,is_archived.eq.false")
      .order("created_at", { ascending: false })
      .limit(300)
    if (error) console.error("[secretary-memos] Leave memo query failed:", error.message)
    rawLeaveMemos = data || []
  }

  const leaveMemoScopeStaffIds = isRegionalHrMemoViewer ? regionalHrStaffIds : scopedStaffIds
  const isReturnedForHrOfficeCorrection = (memo: any) => {
    const status = String(memo.status || "").toLowerCase()
    const stage = String(memo.workflow_stage || "").toLowerCase()
    return status === "hr_rejected" || stage === "hr_leave_office_correction"
  }
  const isVisibleForNotApprovedConsole = (memo: any) =>
    String(memo.status || "").toLowerCase() !== "pending_hr_leave_processing" || isReturnedForHrOfficeCorrection(memo)
  const visibleRawLeaveMemos = leaveMemoScopeStaffIds !== null
      ? rawLeaveMemos.filter((memo: any) => memo.user_id && leaveMemoScopeStaffIds.includes(memo.user_id) && isVisibleForNotApprovedConsole(memo))
      : rawLeaveMemos.filter(isVisibleForNotApprovedConsole)

  // Fetch user profiles for those leave memos separately
  const leaveUserIds = [...new Set(visibleRawLeaveMemos.map((l: any) => String(l.user_id || "")).filter(Boolean))]
  const leaveProfileChunks: string[][] = []
  for (let index = 0; index < leaveUserIds.length; index += 150) {
    leaveProfileChunks.push(leaveUserIds.slice(index, index + 150))
  }
  const leaveProfileResults = await Promise.all(leaveProfileChunks.map((ids) =>
    admin
      .from("user_profiles")
      .select("id, first_name, last_name, employee_id, profile_image_url, department_id, assigned_location_id, region_id, staff_category, position, date_of_appointment, hire_date, years_of_service, annual_leave_days, departments(name), geofence_locations!user_profiles_assigned_location_id_fkey(name, districts(name))")
      .in("id", ids),
  ))
  const profileError = leaveProfileResults.find((result) => result.error)?.error
  if (profileError) console.error("[secretary-memos] Some leave memo locations could not be loaded:", profileError.message)
  const leaveProfiles = leaveProfileResults.flatMap((result) => result.data || [])
  const leaveProfileMap = new Map(leaveProfiles.map((p: any) => [p.id, p]))
  const { data: holidayRows, error: holidayQueryError } = await admin.from("ghana_public_holidays").select("holiday_date")
  if (holidayQueryError) console.error("[secretary-memos] Public holidays could not be loaded:", holidayQueryError.message)
  const holidayDates = (holidayRows || []).map((row: any) => String(row.holiday_date).slice(0, 10))

  // Normalise to the shape the client expects
  const leaveMemos = visibleRawLeaveMemos.map((leave: any) => {
    const leaveSummary = getLeaveMemoSummary(leave, leaveProfileMap.get(leave.user_id) || null, holidayDates)
    return {
    id: leave.id,
    leave_type: leave.leave_type_key,
    status: leave.status,
    workflow_route: leave.workflow_route || null,
    workflow_stage: leave.workflow_stage || null,
    staff_category: leaveProfileMap.get(leave.user_id)?.staff_category || leave.staff_category || null,
    start_date: leave.adjusted_start_date || leave.preferred_start_date,
    end_date: leaveSummary.endDate,
    granted_days: leaveSummary.grantedDays,
    reason: leave.reason,
    created_at: leave.created_at,
    hr_approved_at: leave.hr_approved_at,
    hr_approval_note: leave.hr_approval_note || null,
    memo_token: leave.memo_token,
    memo_reference: leave.memo_reference,
    memo_reference_locked: leave.memo_reference_locked,
    user_id: leave.user_id,
    user_profiles: leaveProfileMap.get(leave.user_id) || null,
  }})

  // Fetch every loan memo the MD has approved, including requests that have
  // already moved through HR Records and later disbursement/recovery stages.
  // The old approved_director-only filter hid a memo as soon as HR Records
  // saved the official reference and advanced its status.
  // Include user_profiles join to resolve staff names when staff_full_name is missing
  const { data: approvedLoanMemos } = await admin
    .from("loan_requests")
    .select(`
      id,
      request_number,
      loan_type_label,
      fixed_amount,
      staff_rank,
      staff_location_name,
      staff_location_address,
      department_id,
      departments!department_id (name, code),
      status,
      created_at,
      md_approved_at,
      md_approved_by_name,
      director_letter,
      director_hr_id,
      is_imported,
      hod_review_note,
      staff_full_name,
      staff_number,
      user_id,
      user_profiles!user_id (
        first_name,
        last_name,
        employee_id,
        position,
        profile_image_url,
        departments(name, code),
        geofence_locations!user_profiles_assigned_location_id_fkey(name, address)
      )
    `)
    // The actual MD approval timestamp is the authoritative inclusion rule. Do not
    // filter by a short status list: loans continue through recovery and archive after
    // approval, and the old .or(...) filter could silently return no rows on PostgREST.
    .not("md_approved_at", "is", null)
    .order("md_approved_at", { ascending: false })
    .limit(300)

  const visibleApprovedLoanMemos = isHrExecutive
    ? approvedLoanMemos || []
    : scopedStaffIds
    ? (approvedLoanMemos || []).filter((memo: any) => memo.user_id && scopedStaffIds.includes(memo.user_id))
    : approvedLoanMemos || []

  // MD Approved tab: ONLY loans that the MD has actually stamped (md_approved_at set)
  // and leave payment advice that the MD has approved (md_approved payment_advice_memos)
  // Do NOT include regular leave memos here — those belong in the Leave Memos tab only
  const { data: regionalTransportRows } = await admin
    .from("transport_requests")
    .select("id, reference_number, purpose, origin, destination, event_date, passenger_count, workflow_stage, status, created_at, memo_reference, memo_date, memo_subject, memo_body, memo_amendments, supporting_documents, assigned_region_id, linked_district_id, origin_location_id, hr_executive_signer_id")
    .eq("request_type", "regional_transport")
    .order("created_at", { ascending: false })
    .limit(300)

  const visibleRegionalTransportRows = (regionalTransportRows || []).map((row: any) => {
    let signedMemoUrl: string | null = null
    const documents = Array.isArray(row.supporting_documents) ? row.supporting_documents : []
    const signedDocument = documents.find((document: any) => /signed|memo|pdf/i.test(String(document?.name || "")) && document?.url)
    if (signedDocument?.url) signedMemoUrl = String(signedDocument.url)
    try {
      const amendments = row.memo_amendments ? JSON.parse(row.memo_amendments) : {}
      signedMemoUrl = signedMemoUrl || amendments.signed_memo_url || amendments.memo_pdf_url || amendments.document_url || null
    } catch { /* optional metadata */ }
    return { ...row, signed_memo_url: signedMemoUrl }
  }).filter((row: any) => {
    const isApproved = row.status === "approved" || row.workflow_stage === "hr_records_review"
    // HR Records is the central memo office: it must see every regional
    // transport request, including pending/not-approved requests.
    if (isHrExecutive) return row.hr_executive_signer_id === user.id
    if (isHrRecords) return true
    // RHED office secretaries see approved regional transport memos across the region.
    if (isRhedOffice) return isApproved && Boolean((row.assigned_region_id && effectiveVisibility.regionIds.includes(row.assigned_region_id)) || (row.origin_location_id && effectiveVisibility.locationIds.includes(row.origin_location_id)))
    // Regional users and managers see approved requests from their location only.
    return isApproved && Boolean(row.origin_location_id && effectiveVisibility.locationIds.includes(row.origin_location_id))
  })

  const approvedMemos = visibleApprovedLoanMemos.map((loan: any) => {
    const profile = Array.isArray(loan.user_profiles) ? loan.user_profiles[0] : loan.user_profiles
    const loanDepartment = Array.isArray(loan.departments) ? loan.departments[0] : loan.departments
    const profileDepartment = Array.isArray(profile?.departments) ? profile.departments[0] : profile?.departments
    const profileLocation = Array.isArray(profile?.geofence_locations) ? profile.geofence_locations[0] : profile?.geofence_locations
    const resolvedName =
      loan.staff_full_name?.trim() ||
      (`${profile?.first_name || ""} ${profile?.last_name || ""}`.trim()) ||
      "Unknown Staff"
    const resolvedStaffNo = loan.staff_number || profile?.employee_id || "—"
    const departmentName = String(loanDepartment?.name || profileDepartment?.name || "").trim()
    const departmentCode = String(loanDepartment?.code || profileDepartment?.code || "").trim()
    const staffDepartment = departmentName
      ? `${departmentName}${departmentCode && departmentCode.toLowerCase() !== departmentName.toLowerCase() ? ` (${departmentCode})` : ""}`
      : null
    const staffLocation = String(loan.staff_location_name || profileLocation?.name || loan.staff_location_address || profileLocation?.address || "").trim() || null
    return {
      id: loan.id,
      request_number: loan.request_number,
      type: "loan" as const,
      loan_type_label: loan.loan_type_label,
      staff_full_name: resolvedName,
      staff_number: resolvedStaffNo,
      staff_rank: loan.staff_rank || profile?.position || null,
      staff_department: staffDepartment,
      staff_location: staffLocation,
      fixed_amount: loan.fixed_amount,
      md_approved_at: loan.md_approved_at,
      md_approved_by_name: loan.md_approved_by_name,
      status: loan.status,
      memo_content: loan.director_letter || "",
      original_memo_content: loan.director_letter || "",
    }
  })

  return (
    <SecretaryMemosClient
      profile={profile}
      loanMemos={visibleLoanMemos}
      leaveMemos={leaveMemos || []}
      approvedMemos={approvedMemos}
      regionalTransportMemos={visibleRegionalTransportRows}
      regionalScope={visibility.isRegional}
      viewerRole={normalizedRole}
      isAdministrator={isAdministrator}
    />
  )
}
