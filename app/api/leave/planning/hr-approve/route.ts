import { NextRequest, NextResponse } from "next/server"
import { notifyLeaveHrApproved } from "@/lib/workflow-emails"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isHrApproverRole, buildHologramCode, resolveAnnualLeaveAdviceYear } from "@/lib/leave-planning"
import { normalizeAnnualLeaveMemoContent } from "@/lib/annual-leave-memo-content"
import { canNonRegionalPipelineAct } from "@/lib/hr-workflow"
import { renderTemplate } from "@/lib/leave-templates"
import { createLeaveResumptionTrackingForLeaveRequest } from "@/lib/leave-resumption-service"
import { isManagerLeaveCategory } from "@/lib/leave-memo-access"
import { getAdditionalLeaveMemoCc, getPermanentLeaveMemoCc } from "@/lib/leave-memo-cc"
import crypto from "crypto"

// Statuses the HR approver sees in their queue (pending action or already actioned)
const HR_APPROVE_ELIGIBLE = ["hr_office_forwarded", "manager_confirmed", "hod_approved"] as const
const HR_APPROVED_STATUSES = ["hr_approved", "hr_rejected"] as const

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, first_name, last_name, position, department_id, departments(name, code)")
      .eq("id", user.id)
      .single()

    if (profileError || !profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 })
    }

    const role = String((profile as any).role || "")
      .toLowerCase()
      .trim()
      .replace(/[-\s]+/g, "_")
    const deptName = (profile as any)?.departments?.name || null
    const deptCode = (profile as any)?.departments?.code || null

    if (!isHrApproverRole(role, deptName, deptCode) && role !== "admin") {
      return NextResponse.json(
        { error: "Only HR Approvers and admins can view HR approval requests." },
        { status: 403 },
      )
    }

    // HR approver roles see all eligible nonregional requests, without a per-user assignment filter.
    // The queue still returns the selected HR approver so managers can identify each assignment.
    const allEligible = [...HR_APPROVE_ELIGIBLE, ...HR_APPROVED_STATUSES]

    const leaveApproveSelect = `
        id,
        user_id,
        status,
        workflow_route,
        leave_type_key,
        preferred_start_date,
        preferred_end_date,
        adjusted_start_date,
        adjusted_end_date,
        requested_days,
        adjusted_days,
        original_requested_days,
        entitlement_days,
        outstanding_leave_days_added,
        holiday_days_deducted,
        prior_leave_days_deducted,
        adjustment_breakdown,
        memo_reference,
        reason,
        adjustment_reason,
        travelling_days_added,
        leave_year_period,
        memo_draft_subject,
        memo_draft_body,
        memo_draft_cc,
        memo_subject,
        memo_body,
        memo_office_subject,
        memo_office_body,
        memo_office_cc,
        memo_token,
        memo_generated_at,
        hr_approver_id,
        hr_approver_name,
        hr_approved_at,
        hr_approval_note,
        submitted_at,
        created_at,
        updated_at
      `
    const primaryRequestResult = await admin
      .from("leave_plan_requests")
      .select(leaveApproveSelect)
      .in("status", allEligible)
      .order("created_at", { ascending: false })
    let requests: any[] | null = primaryRequestResult.data as any[] | null
    let requestError: any = primaryRequestResult.error

    if (requestError && /memo_office_(subject|body|cc)/i.test(String(requestError.message || ""))) {
      const fallbackSelect = leaveApproveSelect
        .replace("memo_office_subject,\n        memo_office_body,\n        memo_office_cc,\n        ", "")
      const fallbackRequestResult = await admin
        .from("leave_plan_requests")
        .select(fallbackSelect)
        .in("status", allEligible)
        .order("created_at", { ascending: false })
      requests = fallbackRequestResult.data as any[] | null
      requestError = fallbackRequestResult.error
    }

    if (requestError) {
      console.error("[v0] Error fetching requests:", requestError)
      throw requestError
    }

    const hrApproverRequests = (requests || []).filter((row: any) => canNonRegionalPipelineAct(row.workflow_route))

    // Fetch user details separately to avoid join issues
    const userIds = hrApproverRequests.map((r: any) => r.user_id).filter(Boolean)
    let usersMap: Record<string, any> = {}
    
    if (userIds.length > 0) {
      const { data: users, error: usersError } = await admin
        .from("user_profiles")
        .select("id, first_name, last_name, employee_id, position, email, department_id, staff_category, hire_date, date_of_appointment, years_of_service, departments(id, name, code)")
        .in("id", userIds)
      
      if (!usersError && users) {
        usersMap = Object.fromEntries(users.map((u: any) => [u.id, u]))
      }
    }

    const assignedApproverIds = [...new Set(hrApproverRequests.map((req: any) => String(req.hr_approver_id || "")).filter(Boolean))]
    const assignedApproverMap: Record<string, any> = {}
    if (assignedApproverIds.length > 0) {
      const { data: assignedApprovers, error: assignedApproversError } = await admin
        .from("user_profiles")
        .select("id, first_name, last_name, position, role")
        .in("id", assignedApproverIds)
      if (assignedApproversError) throw assignedApproversError
      for (const approver of assignedApprovers || []) assignedApproverMap[String(approver.id)] = approver
    }

    // Merge applicant and assigned approver profiles into the queue rows.
    const enrichedRequests = hrApproverRequests.map((req: any) => ({
      ...req,
      user: usersMap[req.user_id] || null,
      assigned_hr_executive: req.hr_approver_id ? assignedApproverMap[String(req.hr_approver_id)] || null : null,
    }))

    // Include HR executive profile for signature check and signer block
    const { data: hrProfile } = await admin
      .from("user_profiles")
      .select("first_name, last_name, position, signature_data_url, signature_text, signature_mode")
      .eq("id", user.id)
      .single()

    const signerName = [
      String((hrProfile as any)?.first_name || ""),
      String((hrProfile as any)?.last_name || ""),
    ].filter(Boolean).join(" ").trim() || "HR Executive"
    const signerPosition = String((hrProfile as any)?.position || "HR MANAGER").toUpperCase()

    // Resolve signature: user_profiles first, then approval_signature_registry
    let signerSignatureDataUrl = String((hrProfile as any)?.signature_data_url || "").trim() || null
    let hasStoredSignature =
      signerSignatureDataUrl !== null ||
      String((hrProfile as any)?.signature_text || "").trim().length > 0

    if (!hasStoredSignature) {
      // Fall back to approval_signature_registry — no domain/stage filter so signatures
      // saved via Profile Settings (any domain) are also matched.
      const { data: registryRows } = await admin
        .from("approval_signature_registry")
        .select("signature_mode, signature_text, signature_data_url, is_active, approval_stage, updated_at")
        .eq("user_id", user.id)
        .order("updated_at", { ascending: false })

      const bestSig = pickBestSignature(registryRows || [])
      if (bestSig) {
        signerSignatureDataUrl = String((bestSig as any)?.signature_data_url || "").trim() || null
        hasStoredSignature =
          signerSignatureDataUrl !== null ||
          String((bestSig as any)?.signature_text || "").trim().length > 0
      }
    }

    return NextResponse.json({
      requests: enrichedRequests || [],
      count: (enrichedRequests || []).length,
      user_id: user.id,
      role,
      has_stored_signature: hasStoredSignature,
      signer_name: signerName,
      signer_position: signerPosition,
      signer_signature_data_url: signerSignatureDataUrl,
    })
  } catch (error) {
    console.error("[v0] GET /api/leave/planning/hr-approve error:", error)
    let msg = "Unknown error"
    if (error instanceof Error) {
      msg = error.message
    } else if (typeof error === "object" && error !== null) {
      msg = JSON.stringify(error)
    } else {
      msg = String(error)
    }
    console.error("[v0] Error message:", msg)
    return NextResponse.json({ error: `Failed to fetch HR approval requests: ${msg}` }, { status: 500 })
  }
}

function leaveTypeLabel(key: string): string {
  const map: Record<string, string> = {
    annual: "Annual Leave",
    sick: "Sick Leave",
    maternity: "Maternity Leave",
    paternity: "Paternity Leave",
    study: "Study Leave",
    compassionate: "Compassionate Leave",
    part_leave: "Part Leave",
    no_pay: "Leave Without Pay",
    casual: "Casual Leave",
  }
  return map[key] || String(key).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
}

function fmtDate(value?: string | null) {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleDateString("en-GH", { day: "2-digit", month: "long", year: "numeric" })
}

function getApprovalTemplateKey(leaveTypeKey: string) {
  const normalized = String(leaveTypeKey || "annual").toLowerCase()
  if (normalized === "leave_of_absence") return "leave_of_absence_approval"
  if (normalized === "sick") return "sick_leave_approval"
  if (normalized === "no_pay") return "leave_of_absence"
  return "annual_leave_approval"
}

function pickBestSignature(rows: any[]): any | null {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const active = rows.filter((row) => row?.is_active !== false)
  const pool = active.length > 0 ? active : rows

  const score = (row: any) => {
    const mode = String(row?.signature_mode || "").toLowerCase()
    const hasImage = (mode === "draw" || mode === "upload") && String(row?.signature_data_url || "").trim().length > 0
    const hasTyped = mode === "typed" && String(row?.signature_text || "").trim().length > 0
    const stage = String(row?.approval_stage || "").toLowerCase()
    const stageBoost = stage === "hr_approver" ? 50 : 0
    return (hasImage ? 100 : hasTyped ? 10 : 0) + stageBoost
  }

  return [...pool].sort((a, b) => score(b) - score(a))[0] || null
}

async function fetchTemplate(admin: any, templateKey: string) {
  const { data } = await admin
    .from("leave_memo_templates")
    .select("template_key, subject_template, body_template, cc_recipients")
    .eq("template_key", templateKey)
    .eq("is_active", true)
    .maybeSingle()
  return data
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, first_name, last_name, position, department_id, departments(name, code)")
      .eq("id", user.id)
      .single()

    if (profileError || !profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 })
    }

    const role = String((profile as any).role || "")
      .toLowerCase()
      .trim()
      .replace(/[-\s]+/g, "_")
    const deptName = (profile as any)?.departments?.name || null
    const deptCode = (profile as any)?.departments?.code || null
    const approverName = `${String((profile as any).first_name || "")} ${String((profile as any).last_name || "")}`.trim() || "HR Approver"

    if (!isHrApproverRole(role, deptName, deptCode) && role !== "admin") {
      return NextResponse.json(
        { error: "Only HR Approvers and admins can issue final leave approvals." },
        { status: 403 },
      )
    }

    const body = await request.json()
    const {
      leave_plan_request_id,
      action, // "approve" | "reject"
      note,
      hr_signature_mode,
      hr_signature_text,
      hr_signature_image_url,
      hr_signature_data_url,
      memo_draft_subject,
      memo_draft_body,
      memo_draft_cc,
      hr_approved_start_date,
      hr_approved_end_date,
      hr_approved_days,
    } = body

    const memoDraftPatch = {
      memo_draft_subject: memo_draft_subject ? String(memo_draft_subject).trim() : null,
      memo_draft_body: memo_draft_body ? String(memo_draft_body).trim() : null,
      memo_draft_cc: memo_draft_cc ? String(memo_draft_cc).trim() : null,
      memo_draft_last_edited_by: user.id,
      memo_draft_last_edited_role: "hr_approver",
      memo_draft_last_edited_at: new Date().toISOString(),
    }

    if (!leave_plan_request_id || !action) {
      return NextResponse.json({ error: "leave_plan_request_id and action are required." }, { status: 400 })
    }

    if (!["approve", "reject"].includes(action)) {
      return NextResponse.json({ error: "Action must be 'approve' or 'reject'." }, { status: 400 })
    }

    const { data: leaveRequest, error: fetchError } = await admin
      .from("leave_plan_requests")
      .select("*")
      .eq("id", leave_plan_request_id)
      .single()

    if (fetchError || !leaveRequest) {
      return NextResponse.json({ error: "Leave request not found." }, { status: 404 })
    }

    const currentStatus = String((leaveRequest as any).status || "")
    // HR Executive approval is exclusive to the non-regional pipeline — the
    // Regional Manager finalizes regional requests through /api/leave/planning/review.
    if (!canNonRegionalPipelineAct((leaveRequest as any).workflow_route)) {
      return NextResponse.json({ error: "Regional leave requests are finalized by the Regional Manager, not HR Executive." }, { status: 403 })
    }
    const TERMINAL_STATUSES = ["hr_approved", "hr_rejected", "cancelled"]
    
    // Block duplicate processing
    if ((TERMINAL_STATUSES as readonly string[]).includes(currentStatus)) {
      // Log duplicate attempt for audit
      const auditEntry = {
        action: "duplicate_approval_attempt",
        table_name: "leave_plan_requests",
        record_id: leave_plan_request_id,
        user_id: user.id,
        details: {
          attempted_action: action,
          current_status: currentStatus,
          requested_at: new Date().toISOString(),
          approver_name: approverName,
          leave_year: (leaveRequest as any).leave_year_period,
        },
        created_at: new Date().toISOString(),
      }
      
      try {
        const { error: auditError } = await admin.from("audit_logs").insert(auditEntry)
        if (auditError) console.warn("[v0] Failed to log duplicate attempt:", auditError)
      } catch (auditError) {
        console.warn("[v0] Failed to log duplicate attempt:", auditError)
      }
      
      return NextResponse.json(
        {
          error: "This leave request has already been processed and cannot be processed again.",
          code: "ALREADY_PROCESSED",
          current_status: currentStatus,
        },
        { status: 409 },
      )
    }
    
    if (!(HR_APPROVE_ELIGIBLE as readonly string[]).includes(currentStatus)) {
      return NextResponse.json(
        {
          error: `This request cannot be finalized in its current state (${currentStatus}).`,
        },
        { status: 400 },
      )
    }

    // Priority 0: inline signature supplied in this request body
    const inlineSigMode = hr_signature_mode ? String(hr_signature_mode).toLowerCase().trim() : ""
    const inlineSigText = hr_signature_text ? String(hr_signature_text).trim() : ""
    const inlineSigDataUrl = hr_signature_data_url ? String(hr_signature_data_url).trim() : ""
    const hasInlineSignature = inlineSigDataUrl.length > 0 || inlineSigText.length > 0

    // Priority 1: user_profiles.signature_data_url (set via Profile Settings > Signature)
    const { data: signerProfile } = await admin
      .from("user_profiles")
      .select("signature_data_url, signature_text, signature_mode")
      .eq("id", user.id)
      .single()

    let resolvedSigMode = inlineSigMode || String((signerProfile as any)?.signature_mode || "draw").toLowerCase()
    let resolvedSigText = hasInlineSignature ? inlineSigText : String((signerProfile as any)?.signature_text || "").trim()
    let resolvedSigDataUrl = hasInlineSignature ? inlineSigDataUrl : String((signerProfile as any)?.signature_data_url || "").trim()

    const hasProfileSignature = resolvedSigDataUrl.length > 0 || resolvedSigText.length > 0

    if (!hasProfileSignature) {
      // Priority 2: fall back to approval_signature_registry — no workflow_domain or
      // approval_stage filter so signatures saved via Profile Settings are also found.
      const { data: approverSignatureRows } = await admin
        .from("approval_signature_registry")
        .select("workflow_domain, approval_stage, signature_mode, signature_text, signature_data_url, is_active, updated_at")
        .eq("user_id", user.id)
        .order("updated_at", { ascending: false })

      const approverSignature = pickBestSignature(approverSignatureRows || [])
      if (approverSignature) {
        resolvedSigMode = String((approverSignature as any)?.signature_mode || "typed").trim().toLowerCase()
        resolvedSigText = String((approverSignature as any)?.signature_text || "").trim()
        resolvedSigDataUrl = String((approverSignature as any)?.signature_data_url || "").trim()
      }
    }

    // Valid if there is either a data URL (draw/upload) or typed text
    const hasAnySignature = resolvedSigDataUrl.length > 0 || resolvedSigText.length > 0

    const now = new Date().toISOString()
  const effectiveStart = String(hr_approved_start_date || (leaveRequest as any).adjusted_start_date || (leaveRequest as any).preferred_start_date || "")
  const effectiveEnd = String(hr_approved_end_date || (leaveRequest as any).adjusted_end_date || (leaveRequest as any).preferred_end_date || "")
  const effectiveDays = Number(hr_approved_days ?? (leaveRequest as any).adjusted_days ?? (leaveRequest as any).requested_days ?? 0)
  const leaveTypeKey = String((leaveRequest as any).leave_type_key || "annual").toLowerCase()
  const isAnnualMemo = ["annual", "annual_leave"].includes(leaveTypeKey)
  const annualMemoYear = isAnnualMemo
    ? resolveAnnualLeaveAdviceYear(effectiveStart, (leaveRequest as any).leave_year_period)
    : ""
    const approvedMonths = Number((leaveRequest as any).approved_months || Math.max(1, Math.round(effectiveDays / 30)))
    const returnDate = new Date(effectiveEnd)
    if (!Number.isNaN(returnDate.getTime())) {
      returnDate.setDate(returnDate.getDate() + 1)
      if (returnDate.getDay() === 6) returnDate.setDate(returnDate.getDate() + 2)
      if (returnDate.getDay() === 0) returnDate.setDate(returnDate.getDate() + 1)
    }

    const { data: applicantProfile } = await admin
      .from("user_profiles")
      .select("first_name, last_name, employee_id, staff_number, staff_category, position")
      .eq("id", (leaveRequest as any).user_id)
      .maybeSingle()

    const staffName = [
      String((applicantProfile as any)?.first_name || ""),
      String((applicantProfile as any)?.last_name || ""),
    ]
      .filter(Boolean)
      .join(" ")
      .trim() || "Staff Member"

    const templateData = {
      staff_name: staffName,
      staff_number: String((applicantProfile as any)?.employee_id || (applicantProfile as any)?.staff_number || ""),
      leave_type: leaveTypeLabel(String((leaveRequest as any).leave_type_key || "annual")),
      leave_year_period: String((leaveRequest as any).leave_year_period || "2026/2027"),
      leave_start_date: fmtDate(effectiveStart),
      leave_end_date: fmtDate(effectiveEnd),
      approved_days: effectiveDays,
      approved_months: approvedMonths,
      approved_months_text: `${approvedMonths} (${approvedMonths}) month${approvedMonths === 1 ? "" : "s"}`,
      submitted_date: fmtDate((leaveRequest as any).submitted_at || (leaveRequest as any).created_at || now),
      return_to_work_date: fmtDate(returnDate.toISOString()),
      travelling_days: Number((leaveRequest as any).travelling_days_added || 0),
      travelling_days_info: Number((leaveRequest as any).travelling_days_added || 0) > 0 ? `Travelling Days: ${Number((leaveRequest as any).travelling_days_added || 0)} day(s)\n` : "",
      adjustment_details: (leaveRequest as any).adjustment_reason
        ? `Adjustment Details: ${(leaveRequest as any).adjustment_reason}\n\n`
        : "",
      rejection_reason: note || "Management could not approve the request at this time.",
    }

    const approvalTemplate = await fetchTemplate(admin, getApprovalTemplateKey(String((leaveRequest as any).leave_type_key || "annual")))
    const fallbackApprovalSubject = approvalTemplate?.subject_template
      ? renderTemplate(String(approvalTemplate.subject_template), templateData)
      : null
    const fallbackApprovalBody = approvalTemplate?.body_template
      ? renderTemplate(String(approvalTemplate.body_template), templateData)
      : null
    const providedSubject = memo_draft_subject ? String(memo_draft_subject).trim() : ""
    const providedBody = memo_draft_body ? String(memo_draft_body).trim() : ""
    const rawResolvedSubject = providedSubject
      || String((leaveRequest as any).memo_draft_subject || (leaveRequest as any).memo_subject || "").trim()
      || (!isAnnualMemo ? fallbackApprovalSubject : null)
      || ""
    const rawResolvedBody = providedBody
      || String((leaveRequest as any).memo_draft_body || (leaveRequest as any).memo_body || "").trim()
      || (!isAnnualMemo ? fallbackApprovalBody : null)
      || ""
    const normalizedAnnualMemo = isAnnualMemo
      ? normalizeAnnualLeaveMemoContent(annualMemoYear, rawResolvedSubject, rawResolvedBody)
      : null
    const resolvedSubject = normalizedAnnualMemo?.subject
      || rawResolvedSubject
      || `RE: ${leaveTypeLabel(leaveTypeKey).toUpperCase()} LEAVE`
    const resolvedBody = normalizedAnnualMemo?.body || rawResolvedBody

    const { data: ccSettingsRow, error: ccSettingsError } = await admin
      .from("system_settings")
      .select("settings")
      .eq("id", 1)
      .maybeSingle()
    if (ccSettingsError) return NextResponse.json({ error: "Unable to load the permanent memo CC list." }, { status: 500 })
    const permanentCc = getPermanentLeaveMemoCc(ccSettingsRow?.settings)
    const hasMemoDraftCc = Object.prototype.hasOwnProperty.call(body, "memo_draft_cc")
    const ccSource = hasMemoDraftCc ? memo_draft_cc : (leaveRequest as any).memo_draft_cc
    const resolvedCc = getAdditionalLeaveMemoCc(ccSource, permanentCc).join("\n")

    const resolvedRejectSubject = resolvedSubject
    const resolvedRejectBody = resolvedBody
    const resolvedRejectCc = resolvedCc

    if (action === "reject") {
      const correctionNote = String(note || "").trim()
      if (!correctionNote || correctionNote.length > 2000) {
        return NextResponse.json({ error: "Enter a correction note (up to 2,000 characters) before returning this memo." }, { status: 400 })
      }
      const { data: returnedRequest, error: returnError } = await admin
        .from("leave_plan_requests")
        .update({
          status: "pending_hr_leave_processing",
          workflow_stage: "hr_leave_office_correction",
          hr_approver_id: user.id,
          hr_approver_name: approverName,
          hr_approved_at: null,
          hr_approval_note: note || null,
          ...memoDraftPatch,
          memo_draft_subject: resolvedRejectSubject,
          memo_draft_body: resolvedRejectBody,
          memo_draft_cc: resolvedRejectCc,
          memo_subject: resolvedRejectSubject,
          memo_body: resolvedRejectBody,
          updated_at: now,
        })
        .eq("id", leave_plan_request_id)
        .eq("status", currentStatus)
        .select("id")
        .maybeSingle()
      if (returnError) throw returnError
      if (!returnedRequest) return NextResponse.json({ error: "Another HR Executive already acted on this request. Refresh the queue." }, { status: 409 })

      const correctionRecipients = Array.from(new Set([
        String((leaveRequest as any).hr_office_reviewer_id || ""),
        String((leaveRequest as any).user_id || ""),
      ].filter(Boolean)))
      if (correctionRecipients.length) {
        const { error: correctionNotificationError } = await admin.from("staff_notifications").insert(
          correctionRecipients.map((recipientId) => ({
            recipient_id: recipientId,
            sender_id: user.id,
            sender_role: role,
            sender_label: "HR Executive",
            notification_type: "leave_memo_returned_for_correction",
            message: recipientId === String((leaveRequest as any).user_id || "")
              ? `Your leave memo was returned to HR Leave Office for corrections. No final decision has been made. ${note ? `Reason: ${note}` : ""}`
              : `${staffName}'s leave memo was returned for HR Leave Office corrections. ${note ? `Reason: ${note}` : ""}`,
            action_url: "/dashboard/leave-management",
            data: { leave_plan_request_id, action: "return_for_correction", note: note || null },
            is_read: false,
          })),
        )
        if (correctionNotificationError) console.warn("[hr-approve] correction notification failed:", correctionNotificationError.message)
      }

      const { error: correctionAuditError } = await admin.from("leave_workflow_audit_events").insert({
        request_id: leave_plan_request_id,
        actor_user_id: user.id,
        event_type: "hr_executive_returned_memo_for_correction",
        from_status: currentStatus,
        to_status: "pending_hr_leave_processing",
        metadata: { approver_name: approverName, note: note || null, returned_to_user_id: (leaveRequest as any).hr_office_reviewer_id || null },
      })
      if (correctionAuditError) console.warn("[hr-approve] correction audit failed:", correctionAuditError.message)

      return NextResponse.json({
        success: true,
        status: "pending_hr_leave_processing",
        message: "Memo returned to HR Leave Office for corrections.",
      })
    }

    // === APPROVE ===
    // Generate a secure memo token for PDF download
    const memoToken = crypto.randomBytes(32).toString("hex")

    if (!hasAnySignature) {
      return NextResponse.json(
        {
          error:
            "No saved signature found for your account. Please upload your signature in Profile Settings > Signature before approving leave requests.",
        },
        { status: 400 },
      )
    }

    const finalSigText = resolvedSigText.length > 0 ? resolvedSigText : null
    const finalSigDataUrl = resolvedSigDataUrl.length > 0 ? resolvedSigDataUrl : null

    const requiresMdApproval = action === "approve" && isManagerLeaveCategory(
      String((leaveRequest as any).staff_category || (applicantProfile as any)?.staff_category || ""),
      String((applicantProfile as any)?.position || ""),
    )

    // Manager-category requests complete HR review first, then wait in the MD hub.
    const updatePayload: any = {
      status: "hr_approved",
      ...(requiresMdApproval ? { workflow_stage: "md_approval_pending" } : {}),
      hr_approver_id: user.id,
      hr_approver_name: approverName,
      hr_approved_at: now,
      hr_approval_note: note || null,
      ...memoDraftPatch,
      memo_draft_subject: resolvedSubject,
      memo_draft_body: resolvedBody,
      memo_draft_cc: resolvedCc,
      memo_subject: resolvedSubject,
      memo_body: resolvedBody,
      memo_token: memoToken,
      memo_generated_at: now,
      hr_signature_mode: resolvedSigMode,
      hr_signature_text: finalSigText,
      hr_signature_image_url: null,
      hr_signature_data_url: finalSigDataUrl,
      hr_signature_hologram_code: buildHologramCode("HR"),
      updated_at: now,
    }
    
    // Store HR Executive date overrides in the existing adjusted date fields.
    if (hr_approved_start_date) updatePayload.adjusted_start_date = String(hr_approved_start_date).slice(0, 10)
    if (hr_approved_end_date) updatePayload.adjusted_end_date = String(hr_approved_end_date).slice(0, 10)
    if (hr_approved_days !== null && hr_approved_days !== undefined) updatePayload.adjusted_days = Number(hr_approved_days)

    const { data: approvedRequest, error: approveError } = await admin
      .from("leave_plan_requests")
      .update(updatePayload)
      .eq("id", leave_plan_request_id)
      .eq("status", currentStatus)
      .select("id")
      .maybeSingle()

    if (approveError) {
      console.error("[hr-approve] approve update error:", approveError)
      throw approveError
    }
    if (!approvedRequest) {
      return NextResponse.json({ error: "Another HR Executive already acted on this request. Refresh the queue." }, { status: 409 })
    }

    if (requiresMdApproval) {
      const { error: mdHandoffAuditError } = await admin.from("leave_workflow_audit_events").insert({
        request_id: leave_plan_request_id,
        actor_user_id: user.id,
        event_type: "manager_leave_hr_approved_pending_md",
        from_status: currentStatus,
        to_status: "md_approval_pending",
        metadata: { hr_approver_name: approverName, hr_approved_at: now },
      })
      if (mdHandoffAuditError) console.warn("[hr-approve] Manager leave MD handoff audit failed:", mdHandoffAuditError.message)

      const { error: staffMdNotificationError } = await admin.from("staff_notifications").insert({
        recipient_id: (leaveRequest as any).user_id,
        sender_id: user.id,
        sender_role: role,
        sender_label: "HR Executive",
        notification_type: "manager_leave_pending_md_approval",
        message: "Your leave request has passed HR Executive review and is awaiting final Managing Director approval. Annual leave memos become available within 14 days of the approved start date; other leave memos are available after final approval and reference requirements are met.",
        action_url: "/dashboard/loan-app",
        data: { leave_plan_request_id, workflow_stage: "md_approval_pending" },
        is_read: false,
      })
      if (staffMdNotificationError) console.warn("[hr-approve] Manager leave staff notification failed:", staffMdNotificationError.message)

      const { data: managingDirectors } = await admin
        .from("user_profiles")
        .select("id")
        .eq("role", "managing_director")
        .eq("is_active", true)
      const managerNotifications = (managingDirectors || []).map((director: any) => ({
        recipient_id: director.id,
        sender_id: user.id,
        sender_role: role,
        sender_label: "HR Executive",
        notification_type: "manager_leave_md_approval_required",
        message: `${staffName} has a manager-category leave request awaiting your final approval.`,
        action_url: "/dashboard/md-approvals",
        data: { leave_plan_request_id, workflow_stage: "md_approval_pending" },
        is_read: false,
      }))
      if (managerNotifications.length) {
        const { error: mdNotificationError } = await admin.from("staff_notifications").insert(managerNotifications)
        if (mdNotificationError) console.warn("[hr-approve] MD notification failed:", mdNotificationError.message)
      }

      return NextResponse.json({
        success: true,
        status: "hr_approved",
        workflow_stage: "md_approval_pending",
        awaiting_md_approval: true,
        message: "HR approved this manager-category leave request. It is now waiting for final Managing Director approval.",
        leave_plan_request_id,
      })
    }

    // Update leave_status entries (one per date in the approved range)
    if (effectiveStart && effectiveEnd) {
      try {
        const startDt = new Date(effectiveStart)
        const endDt = new Date(effectiveEnd)
        const dateRows: any[] = []
        for (let d = new Date(startDt); d <= endDt; d.setDate(d.getDate() + 1)) {
          dateRows.push({
            user_id: (leaveRequest as any).user_id,
            leave_date: d.toISOString().slice(0, 10),
            leave_type: String((leaveRequest as any).leave_type_key || "annual"),
            leave_plan_request_id,
            status: "approved",
          })
        }
        if (dateRows.length > 0) {
          await admin.from("leave_status").upsert(dateRows, { onConflict: "user_id,leave_date" })
        }
      } catch {
        // Non-fatal – leave_status table may not exist yet
      }
    }

    // Update user_profiles leave info
    try {
      await admin
        .from("user_profiles")
        .update({
          leave_status: "approved",
          leave_start_date: effectiveStart || null,
          leave_end_date: effectiveEnd || null,
          updated_at: now,
        })
        .eq("id", (leaveRequest as any).user_id)
    } catch {
      // Non-fatal
    }

    // In-app notification
      await admin.from("staff_notifications").insert({
        recipient_id: (leaveRequest as any).user_id,
        type: "leave_plan_hr_approved",
        title: "Leave Request Approved",
        message: `Your leave request (${effectiveStart} to ${effectiveEnd}, ${effectiveDays} day(s)) has been approved by HR. Your leave memo is ready for download.`,
        data: {
          leave_plan_request_id,
          action: "approve",
          memo_token: memoToken,
          effective_start: effectiveStart,
          effective_end: effectiveEnd,
          effective_days: effectiveDays,
        },
      })

    // Email notification (staff + HOD)
      void Promise.resolve(notifyLeaveHrApproved(admin, {
        leavePlanRequestId: leave_plan_request_id,
        staffUserId: (leaveRequest as any).user_id,
        staffName: "Staff Member",
        leaveType: String((leaveRequest as any).leave_type_key || "annual"),
        effectiveStart,
        effectiveEnd,
        effectiveDays,
        approverName,
        memoToken,
      })).catch(() => {})

    // ── Create leave resumption tracking record ───────────────────────────
    // This seeds the leave_resumption_notifications table so the escalation
    // cron can detect non-resumption and notify HOD/RM/HR roles automatically.
    void Promise.resolve(createLeaveResumptionTrackingForLeaveRequest({
      id: leave_plan_request_id,
      user_id: (leaveRequest as any).user_id,
      end_date: effectiveEnd,
    })).catch(() => {})

    // ── Notify HOD, Regional Manager, HR Leave Office of this approval ────
    // Fetch key role holders so they are aware the staff will be on leave.
    const staffUserId = (leaveRequest as any).user_id
    ;(async () => {
      try {
        const leaveTypeLabel2 = leaveTypeLabel(String((leaveRequest as any).leave_type_key || "annual"))
        // Get HOD/RM linked to this staff member
        const { data: hodLinks } = await admin
          .from("loan_hod_linkages")
          .select("hod_user_id")
          .eq("staff_user_id", staffUserId)
        const hodIds = (hodLinks || []).map((h: any) => h.hod_user_id).filter(Boolean)

        // Get all HR Leave Office + HR Executive users
        const { data: hrRoleUsers } = await admin
          .from("user_profiles")
          .select("id")
          .in("role", ["hr_leave_office", "leave_loan_officer", "hr_executive", "director_hr", "department_head", "regional_manager"])
          .eq("is_active", true)
        const hrIds = (hrRoleUsers || []).map((u: any) => u.id).filter(Boolean)

        const allRecipients = [...new Set([...hodIds, ...hrIds])].filter(
          (id) => id !== user.id && id !== staffUserId
        )

        if (allRecipients.length > 0) {
          const notifRows = allRecipients.map((recipientId: string) => ({
            recipient_id: recipientId,
            sender_id: user.id,
            sender_role: "hr_executive",
            sender_label: "HR Leave System",
            message: `${staffName} has been granted ${leaveTypeLabel2} from ${fmtDate(effectiveStart)} to ${fmtDate(effectiveEnd)} (${effectiveDays} day(s)). They are expected to resume duty on ${fmtDate(returnDate.toISOString())}.`,
            notification_type: "leave_hr_approved",
            is_read: false,
          }))
          await admin.from("staff_notifications").insert(notifRows)
        }
      } catch {
        // Non-fatal — don't block the response
      }
    })()

    return NextResponse.json({
      success: true,
      message: "Leave request approved and memo generated.",
      memo_token: memoToken,
      leave_plan_request_id,
    })
  } catch (error) {
    console.error("[hr-approve] POST error:", error)
    let msg = "Unknown error"
    if (error instanceof Error) {
      msg = error.message
    } else if (typeof error === "string") {
      msg = error
    } else if (error && typeof error === "object") {
      msg = JSON.stringify(error)
    }
    return NextResponse.json({ error: `Failed to finalize leave approval: ${msg}` }, { status: 500 })
  }
}
