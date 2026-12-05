import { NextRequest, NextResponse } from "next/server"
import { notifyLoanSubmitted } from "@/lib/workflow-emails"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { canDoLoanOffice, isInsuranceLoanType, normalizeRole } from "@/lib/loan-workflow"
import { sendWebPushToUsers } from "@/lib/web-push"
import { toSafeErrorMessage } from "@/lib/safe-error"

const PENDING_DEBIT_NOTE_CHECK = "pending_debit_note_verification"
const RETURNED_TO_STAFF = "debit_note_returned"

function toPositiveAmount(value: unknown): number | null {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null
}

function formatGhs(value: number): string {
  return value.toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

async function notifyUsers(admin: any, userIds: string[], title: string, message: string, type: string, requestId: string) {
  if (!userIds.length) return
  await admin.from("staff_notifications").insert(
    userIds.map((recipientId) => ({
      recipient_id: recipientId,
      title,
      message,
      type,
      data: { request_id: requestId },
      is_read: false,
    })),
  )
  await sendWebPushToUsers(
    userIds,
    { title, body: message, url: `/dashboard/loan-administration?request=${requestId}`, tag: type },
    requestId,
  )
}

async function hodRecipientIds(admin: any, loanRequest: { user_id: string; hod_reviewer_id: string | null }): Promise<string[]> {
  const { data: linkages } = await admin
    .from("loan_hod_linkages")
    .select("hod_user_id")
    .eq("staff_user_id", loanRequest.user_id)
    .limit(20)

  const ids = new Set<string>()
  if (loanRequest.hod_reviewer_id) ids.add(String(loanRequest.hod_reviewer_id))
  for (const row of linkages || []) {
    if ((row as any)?.hod_user_id) ids.add(String((row as any).hod_user_id))
  }
  return Array.from(ids)
}

async function addTimeline(
  admin: any,
  loanRequestId: string,
  actorId: string,
  actorRole: string,
  actionKey: string,
  fromStatus: string,
  toStatus: string,
  note: string,
) {
  await admin.from("loan_request_timeline").insert({
    loan_request_id: loanRequestId,
    actor_id: actorId,
    actor_role: actorRole,
    action_key: actionKey,
    from_status: fromStatus,
    to_status: toStatus,
    note,
  })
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

    const { data: actor } = await admin
      .from("user_profiles")
      .select("id, role, departments(name, code)")
      .eq("id", user.id)
      .maybeSingle()

    const actorRole = normalizeRole((actor as any)?.role)
    const deptName = (actor as any)?.departments?.name || null
    const deptCode = (actor as any)?.departments?.code || null
    if (!canDoLoanOffice(actorRole, deptName, deptCode)) {
      return NextResponse.json({ error: "Only the Loan Office can verify insurance debit notes." }, { status: 403 })
    }

    const body = await request.json()
    const requestId = String(body?.requestId || "").trim()
    const decision = body?.decision === "verify" || body?.decision === "return" ? body.decision : null
    if (!requestId || !decision) {
      return NextResponse.json({ error: "A request and a decision are required." }, { status: 400 })
    }

    const { data: loanRequest, error: loanError } = await admin
      .from("loan_requests")
      .select("id, user_id, status, request_number, loan_type_key, requested_amount, supporting_document_url, hod_reviewer_id")
      .eq("id", requestId)
      .maybeSingle()
    if (loanError) throw loanError
    if (!loanRequest) return NextResponse.json({ error: "Request not found" }, { status: 404 })
    if (!isInsuranceLoanType(loanRequest.loan_type_key)) {
      return NextResponse.json({ error: "Debit note verification applies only to insurance loans." }, { status: 400 })
    }
    if (loanRequest.status !== PENDING_DEBIT_NOTE_CHECK) {
      return NextResponse.json({ error: "This request is not waiting for debit note verification." }, { status: 409 })
    }
    if (!loanRequest.supporting_document_url) {
      return NextResponse.json({ error: "The insurance debit note is missing from this request." }, { status: 400 })
    }

    const now = new Date().toISOString()
    const debitNoteAmount = toPositiveAmount(body?.debitNoteAmount)

    if (decision === "verify") {
      if (debitNoteAmount === null) {
        return NextResponse.json({ error: "Enter the amount shown on the debit note." }, { status: 400 })
      }
      const enteredAmount = toPositiveAmount(loanRequest.requested_amount)
      if (enteredAmount === null || debitNoteAmount !== enteredAmount) {
        return NextResponse.json(
          {
            error: `The debit note shows GHS ${formatGhs(debitNoteAmount)} but the staff member entered GHS ${formatGhs(enteredAmount ?? 0)}. Return the request to the staff member to correct the amount.`,
            code: "DEBIT_NOTE_AMOUNT_MISMATCH",
          },
          { status: 422 },
        )
      }

      const { data: updated, error: updateError } = await admin
        .from("loan_requests")
        .update({
          status: "pending_hod",
          debit_note_amount: debitNoteAmount,
          debit_note_verified_by: user.id,
          debit_note_verified_at: now,
          loan_office_reviewer_id: user.id,
          loan_office_note: `Insurance debit note verified: GHS ${formatGhs(debitNoteAmount)} matches the requested amount.`,
          updated_at: now,
        })
        .eq("id", loanRequest.id)
        .eq("status", PENDING_DEBIT_NOTE_CHECK)
        .select("id")
        .maybeSingle()
      if (updateError) throw updateError
      if (!updated) {
        return NextResponse.json({ error: "This request was already actioned by another reviewer." }, { status: 409 })
      }

      await addTimeline(
        admin,
        loanRequest.id,
        user.id,
        actorRole,
        "insurance_debit_note_verified",
        PENDING_DEBIT_NOTE_CHECK,
        "pending_hod",
        `Debit note verified at GHS ${formatGhs(debitNoteAmount)}`,
      )

      const { data: staffProfile } = await admin
        .from("user_profiles")
        .select("first_name, last_name")
        .eq("id", loanRequest.user_id)
        .maybeSingle()
      const staffName = `${(staffProfile as any)?.first_name || ""} ${(staffProfile as any)?.last_name || ""}`.trim() || "Staff Member"

      const hodIds = await hodRecipientIds(admin, loanRequest)
      await notifyUsers(
        admin,
        hodIds,
        "Insurance Loan Pending HOD Review",
        `${staffName}'s insurance loan ${loanRequest.request_number} passed the Loan Office debit note check and needs your endorsement.`,
        "loan_hod_pending",
        loanRequest.id,
      )
      await notifyUsers(
        admin,
        [loanRequest.user_id],
        "Insurance Debit Note Verified",
        `Your insurance loan ${loanRequest.request_number} was verified and sent to your HOD.`,
        "loan_update",
        loanRequest.id,
      )
      notifyLoanSubmitted(admin, {
        loanRequestId: loanRequest.id,
        staffUserId: loanRequest.user_id,
        staffName,
        loanType: "Insurance Loan",
        requestNumber: loanRequest.request_number || loanRequest.id,
        amount: enteredAmount,
      }).catch(() => {})

      return NextResponse.json({ success: true, status: "pending_hod" })
    }

    const reason = String(body?.note || "").trim()
    if (reason.length < 5) {
      return NextResponse.json({ error: "Give the staff member a reason of at least 5 characters." }, { status: 400 })
    }

    const { data: returned, error: returnError } = await admin
      .from("loan_requests")
      .update({
        status: RETURNED_TO_STAFF,
        debit_note_amount: debitNoteAmount,
        loan_office_reviewer_id: user.id,
        loan_office_note: `Returned for insurance debit note correction: ${reason}`,
        updated_at: now,
      })
      .eq("id", loanRequest.id)
      .eq("status", PENDING_DEBIT_NOTE_CHECK)
      .select("id")
      .maybeSingle()
    if (returnError) throw returnError
    if (!returned) {
      return NextResponse.json({ error: "This request was already actioned by another reviewer." }, { status: 409 })
    }

    await addTimeline(
      admin,
      loanRequest.id,
      user.id,
      actorRole,
      "insurance_debit_note_returned",
      PENDING_DEBIT_NOTE_CHECK,
      RETURNED_TO_STAFF,
      reason,
    )
    await notifyUsers(
      admin,
      [loanRequest.user_id],
      "Insurance Debit Note Returned",
      `Your insurance loan ${loanRequest.request_number} was returned by the Loan Office. Reason: ${reason}. Correct the amount or attachment and resubmit.`,
      "loan_update",
      loanRequest.id,
    )

    return NextResponse.json({ success: true, status: RETURNED_TO_STAFF })
  } catch (error: any) {
    return NextResponse.json(
      { error: toSafeErrorMessage(error, "Failed to process the debit note check", "insurance debit note error") },
      { status: 500 },
    )
  }
}
