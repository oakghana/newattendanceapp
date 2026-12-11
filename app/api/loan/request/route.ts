import { NextRequest, NextResponse } from "next/server"
import { notifyLoanSubmitted } from "@/lib/workflow-emails"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { validateMeaningfulText } from "@/lib/meaningful-text"
import { isInsuranceLoanType, isSchemaIssue, normalizeRole, requestIsEditable } from "@/lib/loan-workflow"
import { getNextQccReference } from "@/lib/reference-number"
import { getAssignmentGuidance, resolveStaffAssignments } from "@/lib/hr-workflow"
import { isLoanRepaymentOutstanding } from "@/lib/loan-clearance"
import { hasAssignedReviewer, REVIEWER_LINKAGE_REQUIRED_MESSAGE } from "@/lib/reviewer-linkage"
import { validateLoanApplicationEligibility } from "@/lib/loan-eligibility"
import { sendWebPushToUsers } from "@/lib/web-push"
import { toSafeErrorMessage } from "@/lib/safe-error"

const LOAN_REQUEST_SUBMISSION_ENABLED = true

function loanSubmissionClosedResponse() {
  return NextResponse.json(
    {
      error: "Loan request module is under management review.",
      message: "New or edited loan applications are temporarily disabled until management gives the green light.",
    },
    { status: 423 },
  )
}

function genRequestNumber() {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "")
  const rand = Math.floor(Math.random() * 9000 + 1000)
  return `LN-${stamp}-${rand}`
}

function isInsuranceOrFuneralText(value: string | null | undefined): boolean {
  const text = String(value || "").toLowerCase()
  return text.includes("funeral") || text.includes("insurance") || text.includes("vehicle_insurance") || text.includes("vehicle insurance")
}

function requiresProofAttachment(loanType: { loan_key?: string | null; loan_label?: string | null; category?: string | null }): boolean {
  return (
    isInsuranceOrFuneralText(loanType?.loan_key) ||
    isInsuranceOrFuneralText(loanType?.loan_label) ||
    isInsuranceOrFuneralText(loanType?.category)
  )
}

function isInsuranceOrFuneralLoan(loanTypeKey: string): boolean {
  return isInsuranceOrFuneralText(loanTypeKey)
}

function getLoanTier(loanType: { loan_key?: string | null; loan_label?: string | null; category?: string | null }): "junior" | "senior" | "manager" | null {
  const key = String(loanType.loan_key || "").toLowerCase()
  const label = String(loanType.loan_label || "").toLowerCase()
  const category = String(loanType.category || "").toLowerCase()
  if (key.includes("_manager") || /\bmanager\b/.test(label) || /\bmanager\b/.test(category)) return "manager"
  if (key.includes("_senior") || /\bsenior\b|\bsr\b|sr\./.test(label) || /\bsenior\b/.test(category)) return "senior"
  if (key.includes("_junior") || /\bjunior\b|\bjr\b/.test(label) || /\bjunior\b/.test(category)) return "junior"
  return null
}

function isQualifiedForLoan(loanTypeKey: string, staffRank?: string | null, staffCategory?: string | null, loanType?: { loan_label?: string | null; category?: string | null }): boolean {
  const key = String(loanTypeKey || "").toLowerCase()
  const explicitCategory = String(staffCategory || "").toLowerCase()
  const staffTier = /\bjunior\b/.test(explicitCategory) ? "junior" : /\bsenior\b/.test(explicitCategory) ? "senior" : /\bmanager\b/.test(explicitCategory) ? "manager" : null
  const loanTier = getLoanTier({ loan_key: key, ...loanType })
  if (staffTier && loanTier) return staffTier === loanTier

  const rank = String(staffRank || "").toLowerCase()

  // Officer rank and above qualifies for Senior loans
  // Manager rank and above qualifies for Manager loans
  // All other ranks (junior, nsp, intern, etc.) qualify for Junior loans only
  const isSeniorOrAbove = /senior|\bsr\b|sr\.|officer|\bofc\b|manager|head|director|regional/.test(rank)
  const isManagerOrAbove = /manager|head|director|regional/.test(rank)

  if (key.includes("_manager")) return isManagerOrAbove
  if (key.includes("_senior")) return isSeniorOrAbove
  return true
}

async function checkForActiveLoanOfSameType(
  admin: any,
  userId: string,
  loanType: string,
  excludeId?: string,
) {
  // Check for active loan of the SAME type (not any type)
  // This allows staff to request different loan types while having an active loan
  let query = admin
    .from("loan_requests")
    .select("id, status, request_number, loan_type_label, loan_type_key, repayment_status")
    .eq("user_id", userId)
    .eq("loan_type_key", loanType)
    .in("status", [
      "pending_hod",
      "awaiting_hr_terms",
      "awaiting_committee",
      "staff_receiving_funds",
      "partially_recovered",
      "approved_director",
      "hod_approved",
      "sent_to_accounts",
      "payment_completed",
    ])
    .order("created_at", { ascending: false })

  if (excludeId) query = query.neq("id", excludeId)

  const { data, error } = await query.limit(20)
  if (error) return null

  const rows = (data || []).filter((row: any) => isLoanRepaymentOutstanding(row))
  if (rows.length === 0) return null

  const activeLoan = rows[0]
  if (activeLoan) {
    return {
      error:
        `You already have an active ${activeLoan.loan_type_label} loan. Complete payment on your existing loan (Ref: ${activeLoan.request_number || activeLoan.id}) before requesting another ${activeLoan.loan_type_label} loan.`,
    }
  }

  return null
}

async function findYearlyDuplicateLoanRequest(
  admin: any,
  userId: string,
  loanTypeKey: string,
  excludeId?: string,
) {
  const year = new Date().getFullYear()
  const yearStart = `${year}-01-01T00:00:00.000Z`
  const yearEnd = `${year}-12-31T23:59:59.999Z`

  let query = admin
    .from("loan_requests")
    .select("id, status, request_number, loan_type_label")
    .eq("user_id", userId)
    .eq("loan_type_key", loanTypeKey)
    .gte("created_at", yearStart)
    .lte("created_at", yearEnd)
    .order("created_at", { ascending: false })

  if (excludeId) query = query.neq("id", excludeId)

  const { data, error } = await query.limit(20)
  if (error) return null

  const rows = data || []
  if (rows.length === 0) return null

  const approvedRow = rows.find((row: any) => row.status === "approved_director")
  if (approvedRow) {
    return {
      error:
        `You already have an approved ${approvedRow.loan_type_label || loanTypeKey} request this calendar year (${year}). Same loan type cannot be requested twice in the same year.`,
    }
  }

  const openRow = rows.find((row: any) => !["hod_rejected", "rejected_fd", "fd_rejected", "committee_rejected", "director_rejected"].includes(String(row.status || "")))
  if (openRow) {
    return {
      error:
        `You already submitted this loan type this calendar year (Ref: ${openRow.request_number || openRow.id}). Wait for that request to finish before creating another one.`,
    }
  }

  return null
}

async function loadLoanType(admin: any, loanTypeKey: string) {
  const withTerms = await admin
    .from("loan_types")
    .select("loan_key, loan_label, category, requires_committee, requires_fd_check, fixed_amount, loan_terms, default_recovery_months")
    .eq("loan_key", loanTypeKey)
    .eq("is_active", true)
    .single()

  if (!withTerms.error && withTerms.data) return withTerms
  if (!isSchemaIssue(withTerms.error)) return withTerms

  const legacy = await admin
    .from("loan_types")
    .select("loan_key, loan_label, category, requires_committee, requires_fd_check, fixed_amount")
    .eq("loan_key", loanTypeKey)
    .eq("is_active", true)
    .single()

  if (legacy.error || !legacy.data) return legacy
  return {
    data: {
      ...legacy.data,
      loan_terms: null,
      default_recovery_months: null,
    },
    error: null,
  }
}

function clampSalaryAdvanceRecoveryMonths(loanTypeKey: string, months?: number | null): number | null {
  const normalizedKey = String(loanTypeKey || "").toLowerCase()
  if (normalizedKey !== "salary_advance") return months ?? null
  const normalizedMonths = months == null ? null : Number(months)
  if (normalizedMonths == null || !Number.isFinite(normalizedMonths) || normalizedMonths < 1 || normalizedMonths > 3) return null
  return Math.trunc(normalizedMonths)
}

function shouldRetryWithoutLocationColumns(error: any): boolean {
  const msg = String(error?.message || "").toLowerCase()
  return (
    msg.includes("staff_location_id") ||
    msg.includes("staff_location_name") ||
    msg.includes("staff_district_name") ||
    msg.includes("staff_location_address") ||
    msg.includes("reference_number")
  )
}

async function addTimeline(admin: any, loanRequestId: string, actorId: string, actorRole: string, actionKey: string, fromStatus: string | null, toStatus: string | null, note?: string | null) {
  await admin.from("loan_request_timeline").insert({
    loan_request_id: loanRequestId,
    actor_id: actorId,
    actor_role: actorRole,
    action_key: actionKey,
    from_status: fromStatus,
    to_status: toStatus,
    note: note || null,
  })
}

async function notifyUsers(admin: any, userIds: string[], title: string, message: string, type = "loan_update", data: any = {}) {
  if (!userIds.length) return
  const rows = userIds.map((uid) => ({
    recipient_id: uid,
    title,
    message,
    type,
    data,
    is_read: false,
  }))
  await admin.from("staff_notifications").insert(rows)

  const loanRequestId = data?.request_id ? String(data.request_id) : undefined
  await sendWebPushToUsers(
    userIds,
    {
      title,
      body: message,
      url: loanRequestId ? `/dashboard/loan-administration?request=${loanRequestId}` : "/dashboard/loan-administration",
      tag: type,
    },
    loanRequestId,
  )
}

function toPositiveAmount(value: unknown): number | null {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null
}

async function loanOfficeReviewerIds(admin: any): Promise<string[]> {
  const { data } = await admin
    .from("user_profiles")
    .select("id")
    .in("role", ["loan_office", "loan_officer", "hr_loan_office"])
    .eq("is_active", true)
  return (data || []).map((row: any) => String(row.id))
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const body = await request.json()
    const { loan_type_key, requested_amount, reason, supporting_document_url, repayment_duration_months } = body || {}
    const recovery_months = Number(body?.recovery_months)
    const initialRecoveryMonths = Number.isFinite(recovery_months) && recovery_months > 0 ? Math.trunc(recovery_months) : null
    const durationMonths = Number(repayment_duration_months)
    const initialDurationMonths = Number.isFinite(durationMonths) && durationMonths > 0 ? Math.trunc(durationMonths) : 12

    if (!loan_type_key) {
      return NextResponse.json({ error: "loan_type_key is required" }, { status: 400 })
    }

    const normalizedReason = String(reason || "").trim()
    if (normalizedReason.length > 0) {
      const reasonValidation = validateMeaningfulText(normalizedReason, {
        fieldLabel: "Loan request reason",
        minLength: 10,
      })
      if (!reasonValidation.ok) {
        return NextResponse.json({ error: reasonValidation.error }, { status: 400 })
      }
    }

    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, first_name, last_name, employee_id, email, role, position, staff_category, department_id, assigned_location_id")
      .eq("id", user.id)
      .single()

  if (profileError || !profile) {
  return NextResponse.json({ error: "Profile not found" }, { status: 404 })
  }

  // Managing Director sits above every HOD, so a linkage is optional for them —
  // their requests fall back to an administrator reviewer automatically below.
  if (!["admin", "managing_director"].includes(normalizeRole((profile as any).role))) {
    try {
      if (!(await hasAssignedReviewer(admin, user.id))) {
        return NextResponse.json({ error: REVIEWER_LINKAGE_REQUIRED_MESSAGE, code: "REVIEWER_LINKAGE_REQUIRED" }, { status: 403 })
      }
    } catch (linkageError: any) {
      console.error("[v0] Unable to verify loan reviewer linkage:", linkageError?.message)
      return NextResponse.json({ error: "Reviewer assignment could not be verified. Please try again later." }, { status: 503 })
    }
  }

  const role = normalizeRole((profile as any).role)
  const assignment = await resolveStaffAssignments(admin, user.id)

  if (!LOAN_REQUEST_SUBMISSION_ENABLED) {
      return loanSubmissionClosedResponse()
    }

    const { data: loanType, error: typeError } = await loadLoanType(admin, loan_type_key)

  if (typeError || !loanType) {
  return NextResponse.json({ error: "Loan type not found or inactive" }, { status: 404 })
  }

  if (loanType.loan_key === "salary_advance") {
    const staffCategory = String((profile as any).staff_category || "").toLowerCase()
    const position = String((profile as any).position || "").toLowerCase()
    const isSeniorStaff = /senior|manager|head|director|regional/.test(`${staffCategory} ${position}`)
    const maxMonths = isSeniorStaff ? 2 : 3
    if (initialDurationMonths < 1 || initialDurationMonths > maxMonths) {
      return NextResponse.json({ error: `Salary advance period must be between 1 and ${maxMonths} months for your staff category.` }, { status: 400 })
    }
  }

  if (role !== "admin") {
      const eligibility = await validateLoanApplicationEligibility(admin, {
        userId: user.id,
        loanType,
      })
      if (!eligibility.eligible) {
        return NextResponse.json({ error: eligibility.reason, code: "LOAN_NOT_ELIGIBLE", conflict: eligibility.conflict }, { status: 409 })
      }

      // Legacy same-type checks remain as a defensive compatibility layer.
      const activeLoanCheck = await checkForActiveLoanOfSameType(admin, user.id, loanType.loan_key)
      if (activeLoanCheck) {
        return NextResponse.json({ error: activeLoanCheck.error }, { status: 409 })
      }

      // Check for same loan type in the current year (duplicate requests in same calendar year)
      const duplicateLoan = await findYearlyDuplicateLoanRequest(admin, user.id, loanType.loan_key)
      if (duplicateLoan) {
        return NextResponse.json({ error: duplicateLoan.error }, { status: 409 })
      }
    }

    if (!isQualifiedForLoan(loanType.loan_key, (profile as any).position, (profile as any).staff_category, loanType) && role !== "admin") {
      return NextResponse.json(
        { error: "You are not qualified for this loan type based on current rank." },
        { status: 403 },
      )
    }

    const todayIso = new Date().toISOString().slice(0, 10)
    const { data: activeLeaveRows, error: leaveError } = await admin
      .from("leave_requests")
      .select("id, status, start_date, end_date")
      .eq("user_id", user.id)
      .in("status", ["approved", "hr_approved", "active", "on_leave"])
      .lte("start_date", todayIso)
      .gte("end_date", todayIso)

    if (!leaveError && (activeLeaveRows || []).length > 0) {
      if (!isInsuranceOrFuneralLoan(loanType.loan_key)) {
        return NextResponse.json(
          {
            error:
              "You are currently on leave. Only insurance or funeral loans are allowed while on leave. For other loan types, submit a reason for HOD pre-approval first.",
          },
          { status: 403 },
        )
      }

      if (!normalizedReason) {
        return NextResponse.json(
          {
            error:
              "Reason is required for leave-period loan requests so HOD can review and approve properly.",
          },
          { status: 400 },
        )
      }
    }

    if (requiresProofAttachment(loanType as any) && !supporting_document_url) {
      return NextResponse.json(
        {
          error: "A supporting attachment is required for insurance, vehicle insurance and funeral loan requests. Insurance loans need the insurance debit note attached.",
        },
        { status: 400 },
      )
    }

  let locationSnapshot: any = {
  staff_location_id: assignment.assignedLocationId || (profile as any).assigned_location_id || null,
      staff_location_name: null,
      staff_location_address: null,
      staff_district_name: null,
    }

    if ((profile as any).assigned_location_id) {
      const { data: locationRow } = await admin
        .from("geofence_locations")
        .select("id, name, address, districts(name)")
        .eq("id", (profile as any).assigned_location_id)
        .maybeSingle()

      locationSnapshot = {
        staff_location_id: (profile as any).assigned_location_id,
        staff_location_name: (locationRow as any)?.name || null,
        staff_location_address: (locationRow as any)?.address || null,
        staff_district_name: (locationRow as any)?.districts?.name || null,
      }
    }

    const assignedHodIds: string[] = []

    const { data: linkageRows } = await admin
      .from("loan_hod_linkages")
      .select("hod_user_id")
      .eq("staff_user_id", user.id)
      .limit(20)

    for (const row of linkageRows || []) {
      const hodId = (row as any)?.hod_user_id
      if (hodId && !assignedHodIds.includes(hodId)) assignedHodIds.push(hodId)
    }

    // The Managing Director is not required to be linked to an HOD — fall back
    // to an administrator reviewer automatically instead of blocking submission.
    if (assignedHodIds.length === 0 && (role === "it_admin" || role === "managing_director")) {
      const { data: adminApprovers } = await admin
        .from("user_profiles")
        .select("id")
        .eq("role", "admin")
        .eq("is_active", true)
        .limit(20)

      for (const approver of adminApprovers || []) {
        const approverId = (approver as any)?.id
        if (approverId && !assignedHodIds.includes(approverId)) assignedHodIds.push(approverId)
      }
    }

    // Loan requests require an explicitly linked HOD or Regional Manager.
    // Do not infer a reviewer from the staff member's location: that would let
    // an unlinked staff member submit merely because an RM exists there.
    const assignedHodId = assignedHodIds[0] || null

    if (!assignedHodId) {
      const loanGuidance = getAssignmentGuidance(assignment.locationName, "loan")
      return NextResponse.json(
        {
          error: loanGuidance.description,
          message: loanGuidance.description,
          code: "LOAN_HOD_ASSIGNMENT_REQUIRED",
          title: loanGuidance.title,
          contactRole: loanGuidance.contactRole,
        },
        { status: 409 },
      )
    }

    const isInsurance = isInsuranceLoanType(loanType.loan_key)
    if (isInsurance && toPositiveAmount(requested_amount) === null) {
      return NextResponse.json({ error: "Enter the amount shown on your insurance debit note." }, { status: 400 })
    }

    const referenceNumber = await getNextQccReference(admin)

    const requestRecoveryMonths = clampSalaryAdvanceRecoveryMonths(
      loanType.loan_key,
      initialRecoveryMonths ?? (loanType as any).default_recovery_months,
    )
    if (loanType.loan_key === "salary_advance" && requestRecoveryMonths === null) {
      return NextResponse.json(
        { error: "Salary advance requests require recovery months between 1 and 3." },
        { status: 400 },
      )
    }

    const requiresCommittee = Boolean(
      loanType.requires_committee ||
        /motor\s*bike/i.test(`${loanType.loan_key} ${loanType.loan_label}`),
    )

    const payload = {
      request_number: genRequestNumber(),
      reference_number: referenceNumber,
      user_id: user.id,
      department_id: (profile as any).department_id || null,
      corporate_email: (profile as any).email || user.email || null,
      staff_number: (profile as any).employee_id || null,
      staff_rank: (profile as any).position || null,
      ...locationSnapshot,
      loan_type_key: loanType.loan_key,
      loan_type_label: loanType.loan_label,
      fixed_amount: loanType.loan_key === "salary_advance" ? null : (loanType as any).fixed_amount || null,
      requested_amount: loanType.loan_key === "salary_advance" ? null : (loanType as any).fixed_amount || Number(requested_amount || 0) || null,
      hr_note: (loanType as any).loan_terms || null,
      recovery_months: requestRecoveryMonths,
      repayment_duration_months: initialDurationMonths,
      reason: normalizedReason || null,
      supporting_document_url: supporting_document_url || null,
      committee_required: requiresCommittee,
      requires_fd_check: loanType.requires_fd_check !== false,
      status: isInsurance ? "pending_debit_note_verification" : "pending_hod",
      hod_reviewer_id: assignedHodId,
      submitted_at: new Date().toISOString(),
    }

    let { data: inserted, error: insertError } = await admin.from("loan_requests").insert(payload).select("*").single()

    if (insertError && isSchemaIssue(insertError) && shouldRetryWithoutLocationColumns(insertError)) {
      const fallbackPayload = {
        ...payload,
        reference_number: undefined,
        staff_location_id: undefined,
        staff_location_name: undefined,
        staff_location_address: undefined,
        staff_district_name: undefined,
      }
      const retry = await admin.from("loan_requests").insert(fallbackPayload).select("*").single()
      inserted = retry.data as any
      insertError = retry.error as any
    }

  if (insertError) {
  if (String((insertError as any)?.code || "") === "23505" || String((insertError as any)?.message || "").toLowerCase().includes("loan_requests_one_active_type_per_year_idx")) {
  return NextResponse.json(
  { error: "You already have a non-rejected request for this loan type in the current calendar year." },
  { status: 409 },
  )
  }
  if (isSchemaIssue(insertError)) {
        return NextResponse.json(
          {
            error: "Loan request schema mismatch",
            message: `The loan request could not be saved because the live schema rejected a field. ${String((insertError as any).message || "Please verify the loan_requests schema.")}`,
          },
          { status: 500 },
        )
      }
      throw insertError
    }

    await addTimeline(admin, inserted.id, user.id, String((profile as any).role || "staff"), "staff_submit", null, payload.status, reason)

    const { data: admins } = await admin
      .from("user_profiles")
      .select("id")
      .eq("role", "admin")
      .eq("is_active", true)

    const recipients = isInsurance
      ? await loanOfficeReviewerIds(admin)
      : (Array.from(new Set([...assignedHodIds, ...(admins || []).map((r: any) => r.id)].filter(Boolean))) as string[])
    await notifyUsers(
      admin,
      recipients,
      isInsurance ? "New Insurance Loan Awaiting Debit Note Check" : "New Loan Request Pending HOD Review",
      `${(profile as any).first_name} ${(profile as any).last_name} submitted ${loanType.loan_label}.${isInsurance ? " Awaiting Loan Office debit note verification." : assignedHodId ? " Assigned to your HOD queue." : ""}`,
      "loan_hod_pending",
      { request_id: inserted.id, request_number: inserted.request_number },
    )

    await notifyUsers(
      admin,
      [user.id],
      "Loan Request Submitted",
      `Your ${loanType.loan_label} request has been submitted and is pending HOD review.`,
      "loan_staff_submitted",
      { request_id: inserted.id, request_number: inserted.request_number },
    )

    // Email HODs about new request (fire-and-forget)
    const staffFullName = `${(profile as any).first_name || ""} ${(profile as any).last_name || ""}`.trim() || "Staff Member"
    if (!isInsurance) notifyLoanSubmitted(admin, {
      loanRequestId: inserted.id,
      staffUserId: user.id,
      staffName: staffFullName,
      loanType: loanType.loan_label || inserted.loan_type_key,
      requestNumber: inserted.request_number || inserted.id,
      amount: inserted.amount ?? null,
    }).catch(() => {})

    return NextResponse.json({ success: true, data: inserted })
  } catch (error: any) {
    return NextResponse.json(
      { error: toSafeErrorMessage(error, "Failed to submit loan request", "loan request post error") },
      { status: 500 },
    )
  }
}

export async function PUT(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const body = await request.json()
    const { id, loan_type_key, requested_amount, reason, supporting_document_url, repayment_duration_months } = body || {}
    const recovery_months = Number(body?.recovery_months)
    const initialRecoveryMonths = Number.isFinite(recovery_months) && recovery_months > 0 ? Math.trunc(recovery_months) : null
    const durationMonths = Number(repayment_duration_months)
    const initialDurationMonths = Number.isFinite(durationMonths) && durationMonths > 0 ? Math.trunc(durationMonths) : 12

    if (!id) return NextResponse.json({ error: "Request id is required" }, { status: 400 })

    const normalizedReason = String(reason || "").trim()
    if (normalizedReason.length > 0) {
      const reasonValidation = validateMeaningfulText(normalizedReason, {
        fieldLabel: "Loan request reason",
        minLength: 10,
      })
      if (!reasonValidation.ok) {
        return NextResponse.json({ error: reasonValidation.error }, { status: 400 })
      }
    }

    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role")
      .eq("id", user.id)
      .single()

    if (profileError || !profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 })

    const role = normalizeRole((profile as any).role)

    if (!LOAN_REQUEST_SUBMISSION_ENABLED) {
      return loanSubmissionClosedResponse()
    }

    const { data: existing, error: existingError } = await admin
      .from("loan_requests")
      .select("id, user_id, status, loan_type_key, supporting_document_url, staff_rank")
      .eq("id", id)
      .single()

    if (existingError || !existing) return NextResponse.json({ error: "Request not found" }, { status: 404 })

    // Only the request owner or admin can edit
    if (existing.user_id !== user.id && role !== "admin") {
      return NextResponse.json({ error: "You can only edit your own loan requests." }, { status: 403 })
    }

    if (!requestIsEditable(existing.status)) {
      return NextResponse.json({ error: "Request can no longer be edited at this stage" }, { status: 400 })
    }

    const incomingSupportDoc = supporting_document_url ?? existing.supporting_document_url ?? null

    const updatePayload: any = {
      requested_amount: Number(requested_amount || 0) || null,
      reason: normalizedReason || null,
      supporting_document_url: incomingSupportDoc,
      repayment_duration_months: initialDurationMonths,
      updated_at: new Date().toISOString(),
    }

    if (loan_type_key) {
      const { data: loanType } = await loadLoanType(admin, loan_type_key)

      if (loanType) {
        if (role !== "admin") {
          // Only check for active loans if this is a new loan type change
          if (loanType.loan_key !== existing.loan_type_key) {
            const activeLoanCheck = await checkForActiveLoanOfSameType(admin, user.id, loanType.loan_key, id)
            if (activeLoanCheck) {
              return NextResponse.json({ error: activeLoanCheck.error }, { status: 409 })
            }
          }

          const duplicateLoan = await findYearlyDuplicateLoanRequest(admin, user.id, loanType.loan_key, id)
          if (duplicateLoan) {
            return NextResponse.json({ error: duplicateLoan.error }, { status: 409 })
          }
        }
        if (!isQualifiedForLoan(loanType.loan_key, (existing as any).staff_rank) && role !== "admin") {
          return NextResponse.json(
            { error: "You are not qualified for this loan type based on current rank." },
            { status: 403 },
          )
        }
        updatePayload.loan_type_key = loanType.loan_key
        updatePayload.loan_type_label = loanType.loan_label
        updatePayload.committee_required = Boolean(
  loanType.requires_committee ||
  /motor\s*bike/i.test(`${loanType.loan_key} ${loanType.loan_label}`),
  )
        updatePayload.requires_fd_check = loanType.requires_fd_check !== false
        updatePayload.fixed_amount = loanType.loan_key === "salary_advance" ? null : (loanType as any).fixed_amount || null
        if (isInsuranceLoanType(loanType.loan_key)) {
          const insuranceAmount = toPositiveAmount(requested_amount)
          if (insuranceAmount === null) {
            return NextResponse.json({ error: "Enter the amount shown on your insurance debit note." }, { status: 400 })
          }
          updatePayload.requested_amount = insuranceAmount
        } else {
          updatePayload.requested_amount = loanType.loan_key === "salary_advance" ? null : (loanType as any).fixed_amount || null
        }
        updatePayload.hr_note = (loanType as any).loan_terms || null
        const chosenMonths = clampSalaryAdvanceRecoveryMonths(
          loanType.loan_key,
          initialRecoveryMonths ?? (loanType as any).default_recovery_months,
        )
        const isSeniorStaff = /senior|manager|head|director|regional/.test(String((existing as any).staff_rank || "").toLowerCase())
        const salaryAdvanceMaxMonths = isSeniorStaff ? 2 : 3
        if (loanType.loan_key === "salary_advance" && (chosenMonths === null || chosenMonths > salaryAdvanceMaxMonths)) {
          return NextResponse.json(
            { error: `Salary advance period must be between 1 and ${salaryAdvanceMaxMonths} months for this staff category.` },
            { status: 400 },
          )
        }
        updatePayload.recovery_months = chosenMonths
      }
    }

    if (Number.isFinite(recovery_months) && recovery_months > 0 && updatePayload.recovery_months == null) {
      const targetLoanTypeKey = String(updatePayload.loan_type_key || existing.loan_type_key || "")
      const chosenMonths = clampSalaryAdvanceRecoveryMonths(targetLoanTypeKey, initialRecoveryMonths)
      if (targetLoanTypeKey.toLowerCase() === "salary_advance" && chosenMonths === null) {
        return NextResponse.json(
          { error: "Salary advance requests require recovery months between 1 and 3." },
          { status: 400 },
        )
      }
      updatePayload.recovery_months = chosenMonths
    }

    const finalLoanTypeKey = String(updatePayload.loan_type_key || existing.loan_type_key || "")
    const finalLoanTypeForAttachment = {
      loan_key: finalLoanTypeKey,
      loan_label: String(updatePayload.loan_type_label || ""),
      category: null,
    }
    if (requiresProofAttachment(finalLoanTypeForAttachment) && !updatePayload.supporting_document_url) {
      return NextResponse.json(
        {
          error: "A supporting attachment is required for insurance, vehicle insurance and funeral loan requests. Insurance loans need the insurance debit note attached.",
        },
        { status: 400 },
      )
    }

    if (["pending_hod", "pending_debit_note_verification", "debit_note_returned"].includes(existing.status)) {
      updatePayload.status = isInsuranceLoanType(finalLoanTypeKey) ? "pending_debit_note_verification" : "pending_hod"
    }

    const { data: updated, error: updateError } = await admin
      .from("loan_requests")
      .update(updatePayload)
      .eq("id", id)
      .select("*")
      .single()

    if (updateError) throw updateError

    await addTimeline(admin, id, user.id, "staff", "staff_edit", existing.status, existing.status, "Staff updated request")

    return NextResponse.json({ success: true, data: updated })
  } catch (error: any) {
    return NextResponse.json(
      { error: toSafeErrorMessage(error, "Failed to update request", "loan request put error") },
      { status: 500 },
    )
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role")
      .eq("id", user.id)
      .single()

    if (profileError || !profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 })

    const role = normalizeRole((profile as any).role)

    const body = await request.json()
    const deleteAll = Boolean(body?.all)
    const id = String(body?.id || "")

    const deleteLoanData = async (loanIds: string[]) => {
      if (!loanIds.length) return

      // Remove every request-scoped record before deleting the request itself so
      // dashboards cannot count stale payment, repayment, or workflow data.
      const dependentTables = [
        "loan_monthly_payment_confirmations",
        "loan_payment_evidence",
        "loan_payment_records",
        "loan_repayment_schedule",
        "loan_admin_operational_overrides",
        "loan_request_timeline",
      ]

      for (const table of dependentTables) {
        const { error } = await admin.from(table).delete().in("loan_request_id", loanIds)
        if (error) throw new Error(`Failed to remove ${table}: ${error.message}`)
      }

      const { error: requestDeleteError } = await admin.from("loan_requests").delete().in("id", loanIds)
      if (requestDeleteError) throw requestDeleteError
    }

    if (deleteAll) {
      if (role !== "admin") return NextResponse.json({ error: "Only admin can permanently delete all loan requests" }, { status: 403 })

      const { data: allLoans, error: allLoansError } = await admin.from("loan_requests").select("id")
      if (allLoansError) throw allLoansError
      const loanIds = (allLoans || []).map((loan: { id: string }) => loan.id)
      await deleteLoanData(loanIds)

      return NextResponse.json({ success: true, deleted: loanIds.length })
    }

    if (!id) return NextResponse.json({ error: "Request id is required" }, { status: 400 })
    if (role !== "admin") {
      return NextResponse.json({ error: "Only administrators can delete loan requests" }, { status: 403 })
    }

    const { data: existing, error: existingError } = await admin
      .from("loan_requests")
      .select("id, user_id, status")
      .eq("id", id)
      .single()

    if (existingError || !existing) return NextResponse.json({ error: "Request not found" }, { status: 404 })
    if (role !== "admin" && existing.user_id !== user.id) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    // Staff may delete only while HOD has not yet approved (pending HOD, or HOD rejected).
    if (role !== "admin" && !requestIsEditable(existing.status)) {
      return NextResponse.json(
        { error: "You can only delete a loan request before your HOD has approved it." },
        { status: 400 },
      )
    }

    await deleteLoanData([id])

    return NextResponse.json({ success: true, deletedId: id })
  } catch (error: any) {
    return NextResponse.json(
      { error: toSafeErrorMessage(error, "Failed to delete request", "loan request delete error") },
      { status: 500 },
    )
  }
}
