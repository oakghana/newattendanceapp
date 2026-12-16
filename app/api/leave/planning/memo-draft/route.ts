import { NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isAnnualLeave } from "@/lib/hr-workflow"
import {
  getSavedRegionalReference,
  isRegionalManagerApprovalFinalized,
  isRegionalManagerApprovalStageOpen,
} from "@/lib/regional-leave-queue"
import {
  isRegionalManagerScopeMatch,
  resolveOwnedLocationIdsForRegionalManager,
} from "@/lib/regional-manager-scope"

export const dynamic = "force-dynamic"

const REGIONAL_MANAGER_ROLES = new Set(["regional_manager", "regional_manager_officer"])
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function normalizeRole(value: unknown) {
  return String(value || "").toLowerCase().trim().replace(/[\s-]+/g, "_")
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: "Authentication required." }, { status: 401 })

    const admin = await createAdminClient()
    const { data: profile, error: profileError } = await admin
      .from("user_profiles")
      .select("id, role, assigned_location_id, region_id")
      .eq("id", user.id)
      .maybeSingle()
    if (profileError || !profile) return NextResponse.json({ error: "Profile not found." }, { status: 404 })

    const role = normalizeRole(profile.role)
    if (!REGIONAL_MANAGER_ROLES.has(role)) {
      return NextResponse.json({ error: "Only a Regional Manager can save this memo draft." }, { status: 403 })
    }

    const body = await request.json().catch(() => null)
    const requestId = String(body?.leave_plan_request_id || "").trim()
    const memoSubject = String(body?.memo_draft_subject || "").trim()
    const memoBody = String(body?.memo_draft_body || "").trim()
    const memoCc = String(body?.memo_draft_cc || "").trim()
    if (!REQUEST_ID_PATTERN.test(requestId)) {
      return NextResponse.json({ error: "A valid leave request id is required." }, { status: 400 })
    }
    if (!memoSubject || memoSubject.length > 200) {
      return NextResponse.json({ error: "Enter a memo subject of 1 to 200 characters." }, { status: 400 })
    }
    if (memoBody.length < 20 || memoBody.length > 20000) {
      return NextResponse.json({ error: "Memo content must be between 20 and 20,000 characters." }, { status: 400 })
    }
    if (/leave request received|workflow review|current stage\s*:/i.test(`${memoSubject}\n${memoBody}`)) {
      return NextResponse.json({ error: "Use annual leave memo content, not an interim workflow-status notice." }, { status: 400 })
    }
    if (memoCc.length > 4000) {
      return NextResponse.json({ error: "The memo CC list is too long." }, { status: 400 })
    }

    const { data: leaveRequest, error: leaveError } = await admin
      .from("leave_plan_requests")
      .select("id, user_id, workflow_route, workflow_stage, leave_type_key, status, hod_decision, is_archived, memo_reference, regional_manager_approved_at")
      .eq("id", requestId)
      .maybeSingle()
    if (leaveError) return NextResponse.json({ error: "Unable to load the leave request." }, { status: 500 })
    if (!leaveRequest || leaveRequest.is_archived) return NextResponse.json({ error: "Leave request not found." }, { status: 404 })

    if (String(leaveRequest.workflow_route || "").toLowerCase() !== "regional" || !isAnnualLeave(String(leaveRequest.leave_type_key || ""))) {
      return NextResponse.json({ error: "Memo drafts are available here for regional annual leave only." }, { status: 400 })
    }
    if (isRegionalManagerApprovalFinalized(leaveRequest) || !isRegionalManagerApprovalStageOpen(leaveRequest)) {
      return NextResponse.json({ error: "This request is no longer awaiting Regional Manager approval." }, { status: 409 })
    }
    if (!getSavedRegionalReference(leaveRequest)) {
      return NextResponse.json({ error: "The Regional HR reference must be saved before a manager memo draft can be edited." }, { status: 409 })
    }

    const { data: staffProfile, error: staffProfileError } = await admin
      .from("user_profiles")
      .select("assigned_location_id, region_id")
      .eq("id", leaveRequest.user_id)
      .maybeSingle()
    if (staffProfileError || !staffProfile) return NextResponse.json({ error: "Staff location could not be verified." }, { status: 404 })

    const ownedLocationIds = await resolveOwnedLocationIdsForRegionalManager(
      admin,
      user.id,
      profile.assigned_location_id,
      profile.region_id,
    )
    const inManagerScope = isRegionalManagerScopeMatch(
      profile.region_id,
      ownedLocationIds,
      staffProfile.assigned_location_id,
      staffProfile.region_id,
    )
    let explicitlyLinked = false
    if (!inManagerScope) {
      const { data: linkage, error: linkageError } = await admin
        .from("loan_hod_linkages")
        .select("id")
        .eq("hod_user_id", user.id)
        .eq("staff_user_id", leaveRequest.user_id)
        .maybeSingle()
      if (linkageError) return NextResponse.json({ error: "Unable to verify the reviewer assignment." }, { status: 500 })
      explicitlyLinked = Boolean(linkage)
    }
    if (!inManagerScope && !explicitlyLinked) {
      return NextResponse.json({ error: "This request is outside your Regional Manager scope." }, { status: 403 })
    }

    const savedAt = new Date().toISOString()
    let updateQuery: any = admin
      .from("leave_plan_requests")
      .update({
        memo_draft_subject: memoSubject,
        memo_draft_body: memoBody,
        memo_draft_cc: memoCc || null,
        memo_draft_last_edited_by: user.id,
        memo_draft_last_edited_at: savedAt,
        memo_draft_last_edited_role: String(profile.role || "regional_manager"),
        updated_at: savedAt,
      })
      .eq("id", requestId)
      .eq("status", leaveRequest.status)
      .or("is_archived.is.null,is_archived.eq.false")
      .is("regional_manager_approved_at", null)

    updateQuery = leaveRequest.hod_decision == null
      ? updateQuery.is("hod_decision", null)
      : updateQuery.eq("hod_decision", leaveRequest.hod_decision)
    if (leaveRequest.workflow_stage) updateQuery = updateQuery.eq("workflow_stage", leaveRequest.workflow_stage)

    const { data: updated, error: updateError } = await updateQuery
      .select("id, memo_draft_subject, memo_draft_body, memo_draft_cc, memo_draft_last_edited_at")
      .maybeSingle()
    if (updateError) return NextResponse.json({ error: "Could not save the memo draft." }, { status: 500 })
    if (!updated) return NextResponse.json({ error: "The request changed while you were saving. Refresh and try again." }, { status: 409 })

    const { error: auditError } = await admin.from("leave_workflow_audit_events").insert({
      request_id: requestId,
      actor_user_id: user.id,
      event_type: "regional_manager_saved_annual_memo_draft",
      from_status: leaveRequest.status,
      to_status: leaveRequest.status,
      metadata: {
        memo_reference: leaveRequest.memo_reference,
        subject_changed: true,
        body_characters: memoBody.length,
        cc_characters: memoCc.length,
        saved_at: savedAt,
      },
    })
    if (auditError) console.error("[regional-manager-memo-draft] Audit insert failed:", auditError.message)

    return NextResponse.json({ success: true, savedAt: updated.memo_draft_last_edited_at || savedAt })
  } catch (error) {
    console.error("[regional-manager-memo-draft] Save failed:", error)
    return NextResponse.json({ error: "Could not save the Regional Manager memo draft." }, { status: 500 })
  }
}
