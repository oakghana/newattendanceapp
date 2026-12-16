import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { normalizeAppRole } from '@/lib/role-capabilities'

const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * DELETE /api/leave/delete-request
 * 
 * Removes a specific unapproved leave request from active views while retaining an audit record.
 * Only administrators may remove requests; finalized or value-bearing requests are protected.
 */
export async function DELETE(request: NextRequest) {
  try {
    // Get the leave request ID from query params
    const { searchParams } = new URL(request.url)
    const leaveRequestId = searchParams.get('id')

    if (!leaveRequestId || !REQUEST_ID_PATTERN.test(leaveRequestId)) {
      return NextResponse.json(
        { error: 'A valid leave request ID is required' },
        { status: 400 }
      )
    }

    const body = await request.json().catch(() => ({}))
    const suppliedReason = String(body?.reason || '').trim()
    const reason = suppliedReason || 'Administrator removed a pending request from All Requests.'
    if (reason.length > 1000 || (suppliedReason && suppliedReason.length < 10)) {
      return NextResponse.json({ error: 'Provide a deletion reason of 10 to 1,000 characters.' }, { status: 400 })
    }

    // Authenticate from the Supabase session cookie and authorize administrators only.
    const supabase = await createClient()
    const admin = await createAdminClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: profile, error: profileError } = await admin
      .from('user_profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle()

    if (profileError || !profile || normalizeAppRole(profile.role) !== 'admin') {
      return NextResponse.json(
        { error: 'Forbidden - only administrators can delete leave requests' },
        { status: 403 }
      )
    }

    // All Requests and the staff request tab use leave_plan_requests.
    const { data: leaveRequest, error: fetchError } = await admin
      .from('leave_plan_requests')
      .select('id, user_id, status, leave_type_key, leave_year_period, workflow_route, workflow_stage, preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date, is_archived, hr_approved_at, regional_manager_approved_at, memo_generated, memo_generated_at, memo_token')
      .eq('id', leaveRequestId)
      .maybeSingle()

    if (fetchError || !leaveRequest) {
      return NextResponse.json(
        { error: 'Leave request not found' },
        { status: 404 }
      )
    }

    if (leaveRequest.is_archived) {
      return NextResponse.json({ error: 'This request has already been removed from active leave records.' }, { status: 409 })
    }

    const finalizedStatuses = new Set(['approved', 'hr_approved', 'regional_manager_approved', 'md_approved'])
    if (
      finalizedStatuses.has(String(leaveRequest.status || '').toLowerCase())
      || Boolean(leaveRequest.hr_approved_at || leaveRequest.regional_manager_approved_at)
      || Boolean(leaveRequest.memo_generated || leaveRequest.memo_generated_at || leaveRequest.memo_token)
    ) {
      return NextResponse.json({ error: 'Finalized leave and issued memos are protected. Only unapproved requests can be removed here.' }, { status: 409 })
    }

    const dependentChecks = await Promise.all([
      admin.from('leave_balance_transactions').select('id', { count: 'exact', head: true }).eq('leave_request_id', leaveRequestId),
      admin.from('leave_payment_memos').select('id', { count: 'exact', head: true }).eq('leave_plan_request_id', leaveRequestId),
      admin.from('leave_resumption_notifications').select('id', { count: 'exact', head: true }).eq('leave_request_id', leaveRequestId),
      admin.from('leave_plan_stagger_requests').select('id', { count: 'exact', head: true }).eq('leave_plan_request_id', leaveRequestId),
      admin.from('leave_deferment_requests').select('id', { count: 'exact', head: true }).eq('leave_plan_request_id', leaveRequestId),
      admin.from('leave_recall_requests').select('id', { count: 'exact', head: true }).eq('leave_plan_request_id', leaveRequestId),
    ])
    const dependencyError = dependentChecks.find((result) => result.error)?.error
    if (dependencyError) {
      return NextResponse.json({ error: 'Unable to verify whether this request has downstream records.' }, { status: 500 })
    }
    if (dependentChecks.some((result) => Number(result.count || 0) > 0)) {
      return NextResponse.json({ error: 'This request has a balance, payment, resumption, deferment, recall, or stagger record and cannot be removed safely.' }, { status: 409 })
    }

    const archivedAt = new Date().toISOString()
    let updateQuery: any = admin
      .from('leave_plan_requests')
      .update({ is_archived: true, archived_at: archivedAt, archived_by_id: user.id, archive_reason: reason, updated_at: archivedAt })
      .eq('id', leaveRequestId)
      .or('is_archived.is.null,is_archived.eq.false')
      .is('hr_approved_at', null)
      .is('regional_manager_approved_at', null)
      .is('memo_generated_at', null)
      .is('memo_token', null)
    updateQuery = leaveRequest.status == null ? updateQuery.is('status', null) : updateQuery.eq('status', leaveRequest.status)
    updateQuery = leaveRequest.memo_generated == null
      ? updateQuery.is('memo_generated', null)
      : updateQuery.eq('memo_generated', false)
    const { data: archivedRequest, error: archiveError } = await updateQuery.select('id').maybeSingle()
    if (archiveError) {
      return NextResponse.json({ error: 'Could not remove the leave request from active records.' }, { status: 500 })
    }
    if (!archivedRequest) {
      return NextResponse.json({ error: 'The request changed while you were removing it. Refresh and try again.' }, { status: 409 })
    }

    const { error: logError } = await admin.from('leave_archive_log').insert({
      leave_request_id: leaveRequestId,
      archived_by_id: user.id,
      archive_action: 'admin_deleted',
      reason,
      archived_at: archivedAt,
    })
    if (logError) {
      await admin.from('leave_plan_requests')
        .update({ is_archived: false, archived_at: null, archived_by_id: null, archive_reason: null, updated_at: new Date().toISOString() })
        .eq('id', leaveRequestId)
        .eq('archived_by_id', user.id)
        .eq('archived_at', archivedAt)
      return NextResponse.json({ error: 'The request could not be removed because its audit record failed to save.' }, { status: 500 })
    }

    await admin.from('leave_notifications').delete().eq('leave_request_id', leaveRequestId)

    return NextResponse.json({
      success: true,
      message: 'The pending leave request was removed from active records. The staff member may submit a replacement request.',
      deletedRequest: {
        id: leaveRequest.id,
        userId: leaveRequest.user_id,
        status: leaveRequest.status,
        startDate: leaveRequest.adjusted_start_date || leaveRequest.preferred_start_date,
        archivedAt,
      },
    })
  } catch (error) {
    console.error('[v0] Unexpected error in delete-request:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

/**
 * GET /api/leave/delete-request?id=xxx
 * 
 * Verify if a leave request can be safely deleted (check dependencies)
 */
export async function GET(request: NextRequest) {
  try {
    const leaveRequestId = new URL(request.url).searchParams.get('id')
    if (!leaveRequestId || !REQUEST_ID_PATTERN.test(leaveRequestId)) {
      return NextResponse.json({ error: 'A valid leave request ID is required' }, { status: 400 })
    }

    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const admin = await createAdminClient()
    const { data: profile } = await admin.from('user_profiles').select('role').eq('id', user.id).maybeSingle()
    if (!profile || normalizeAppRole(profile.role) !== 'admin') {
      return NextResponse.json({ error: 'Forbidden - only administrators can inspect request deletion eligibility' }, { status: 403 })
    }

    const { data: leaveRequest, error: fetchError } = await admin
      .from('leave_plan_requests')
      .select('id, user_id, status, leave_type_key, preferred_start_date, adjusted_start_date, is_archived, hr_approved_at, regional_manager_approved_at, memo_generated, memo_generated_at, memo_token')
      .eq('id', leaveRequestId)
      .maybeSingle()
    if (fetchError) return NextResponse.json({ error: 'Unable to inspect this request.' }, { status: 500 })
    if (!leaveRequest) return NextResponse.json({ exists: false, error: 'Leave request not found' }, { status: 404 })

    const checks = await Promise.all([
      admin.from('leave_balance_transactions').select('id', { count: 'exact', head: true }).eq('leave_request_id', leaveRequestId),
      admin.from('leave_payment_memos').select('id', { count: 'exact', head: true }).eq('leave_plan_request_id', leaveRequestId),
      admin.from('leave_resumption_notifications').select('id', { count: 'exact', head: true }).eq('leave_request_id', leaveRequestId),
    ])
    const hasProtectedDependencies = checks.some((result) => result.error || Number(result.count || 0) > 0)
    const finalizedStatuses = new Set(['approved', 'hr_approved', 'regional_manager_approved', 'md_approved'])
    const isFinalized = finalizedStatuses.has(String(leaveRequest.status || '').toLowerCase())
      || Boolean(leaveRequest.hr_approved_at || leaveRequest.regional_manager_approved_at)
      || Boolean(leaveRequest.memo_generated || leaveRequest.memo_generated_at || leaveRequest.memo_token)

    return NextResponse.json({
      exists: true,
      request: {
        id: leaveRequest.id,
        user_id: leaveRequest.user_id,
        status: leaveRequest.status,
        start_date: leaveRequest.adjusted_start_date || leaveRequest.preferred_start_date,
      },
      canDelete: !leaveRequest.is_archived && !isFinalized && !hasProtectedDependencies,
    })
  } catch (error) {
    console.error('[v0] Unexpected error in delete-request GET:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
