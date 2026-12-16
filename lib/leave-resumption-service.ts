import { createClient } from '@supabase/supabase-js'
import { differenceInDays, format } from 'date-fns'
import { sendNotification, sendEmail } from './notification-service'

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceRoleKey) {
    throw new Error('Supabase environment variables are not configured')
  }

  return createClient(url, serviceRoleKey)
}

export interface LeaveResumptionRecord {
  id: string
  user_id: string
  leave_request_id: string
  leave_end_date: string
  resumption_date?: string
  first_check_in_date?: string
  status: 'pending' | 'resumed' | 'overdue' | 'warning_sent' | 'letter_sent' | 'memo_sent'
  days_overdue: number
}

/**
 * Create a pending leave resumption tracking record when an approved leave request is created.
 */
export async function createLeaveResumptionTrackingForLeaveRequest(leaveRequest: {
  id: string
  user_id: string
  end_date: string
}) {
  try {
    const { data: existingRecord, error: existingError } = await getSupabase()
      .from('leave_resumption_notifications')
      .select('id')
      .eq('leave_request_id', leaveRequest.id)
      .maybeSingle()

    if (existingError) {
      console.error('[v0] Error checking existing leave resumption record:', existingError)
      return null
    }

    if (existingRecord?.id) {
      return existingRecord
    }

    const { data: createdRecord, error: insertError } = await getSupabase()
      .from('leave_resumption_notifications')
      .insert({
        user_id: leaveRequest.user_id,
        leave_request_id: leaveRequest.id,
        leave_end_date: leaveRequest.end_date,
        status: 'pending',
        days_overdue: 0,
      })
      .select('id')
      .single()

    if (insertError) {
      console.error('[v0] Error creating leave resumption record:', insertError)
      return null
    }

    await logAuditTrail(createdRecord?.id, leaveRequest.user_id, 'created', 'Pending leave resumption tracking created for approved leave request.')

    return createdRecord
  } catch (error) {
    console.error('[v0] Error creating leave resumption record:', error)
    return null
  }
}

/**
 * Track leave resumption when staff checks in after leave ends.
 * NEW POLICY:
 * - During leave (today < leave_end_date): Do NOT mark resumption (allow check-in but not confirmed)
 * - 0-9 days after leave end: Mark as resumed + notify supervisors
 * - 10+ days after leave end: Block check-in + trigger query memos
 */
export async function trackLeaveResumption(userId: string, checkInDate: Date = new Date()) {
  return processStaffResumptionCheckIn(userId, format(checkInDate, 'yyyy-MM-dd'))
}

/**
 * Unified and robust handler for staff checking in on or after their leave resumption date.
 * Updates leave_resumption_notifications, creates/updates leave_resumption_confirmations,
 * records audit trail, and issues in-app staff_notifications to HOD/RM, staff, and HR.
 */
export async function processStaffResumptionCheckIn(userId: string, checkInDateStr?: string) {
  try {
    const today = checkInDateStr || format(new Date(), 'yyyy-MM-dd')

    // Find any unconfirmed/pending leave resumption record for this user
    const { data: resumptionRecords, error: fetchError } = await getSupabase()
      .from('leave_resumption_notifications')
      .select('id, user_id, leave_request_id, leave_end_date, confirmation_status, status')
      .eq('user_id', userId)
      .or('confirmation_status.is.null,confirmation_status.eq.unconfirmed,confirmation_status.eq.pending,confirmation_status.eq.pending_hod_rm')
      .order('leave_end_date', { ascending: false })

    if (fetchError) {
      console.error('[v0] Error fetching leave resumption records:', fetchError)
    }

    let targetRecord = (resumptionRecords || []).find((r: any) => {
      // If leave has reached end date or is within the resumption window
      return !r.leave_end_date || r.leave_end_date <= today
    }) || (resumptionRecords && resumptionRecords[0])

    // If no record exists in leave_resumption_notifications, check if there is an approved leave in leave_plan_requests
    if (!targetRecord) {
      const { data: approvedLeave } = await getSupabase()
        .from('leave_plan_requests')
        .select('id, user_id, preferred_end_date, adjusted_end_date, leave_type_key')
        .eq('user_id', userId)
        .in('status', ['hr_approved', 'approved', 'completed'])
        .order('preferred_end_date', { ascending: false })
        .limit(1)
        .maybeSingle()

      if (approvedLeave) {
        const effectiveEnd = String(approvedLeave.adjusted_end_date || approvedLeave.preferred_end_date || '').slice(0, 10)
        const { data: newRecord } = await getSupabase()
          .from('leave_resumption_notifications')
          .insert({
            user_id: userId,
            leave_request_id: approvedLeave.id,
            leave_end_date: effectiveEnd || today,
            status: 'pending',
            confirmation_status: 'unconfirmed',
            days_overdue: 0,
          })
          .select('id, user_id, leave_request_id, leave_end_date, confirmation_status, status')
          .single()

        if (newRecord) {
          targetRecord = newRecord
        }
      }
    }

    if (!targetRecord) {
      return { success: true, triggered: false, message: 'No active leave found requiring resumption confirmation' }
    }

    // A resumption notice is valid only for an approved leave request. Older or
    // manually-created tracking rows must not turn a normal check-in into a
    // claim that the staff member resumed from leave.
    const { data: linkedLeave, error: linkedLeaveError } = await getSupabase()
      .from('leave_plan_requests')
      .select('id, status')
      .eq('id', targetRecord.leave_request_id)
      .maybeSingle()

    const approvedLeaveStatuses = new Set(['hr_approved', 'approved', 'completed'])
    if (linkedLeaveError || !linkedLeave || !approvedLeaveStatuses.has(String(linkedLeave.status || '').toLowerCase())) {
      return {
        success: true,
        triggered: false,
        message: 'No approved leave found requiring resumption confirmation',
      }
    }

    // Update leave_resumption_notifications
    await getSupabase()
      .from('leave_resumption_notifications')
      .update({
        first_check_in_date: today,
        resumption_date: today,
        confirmation_status: 'pending_hod_rm',
        status: 'resumed',
        days_overdue: 0,
      })
      .eq('id', targetRecord.id)

    // Check existing confirmation record
    const { data: existingConfirmation } = await getSupabase()
      .from('leave_resumption_confirmations')
      .select('id')
      .eq('leave_resumption_id', targetRecord.id)
      .maybeSingle()

    let confirmationId = existingConfirmation?.id

    if (!confirmationId) {
      const { data: newConfirmation, error: confirmErr } = await getSupabase()
        .from('leave_resumption_confirmations')
        .insert({
          leave_resumption_id: targetRecord.id,
          user_id: userId,
          staff_check_in_date: today,
          staff_check_in_time: new Date().toISOString(),
          final_status: 'pending_verification',
        })
        .select('id')
        .single()

      if (confirmErr) {
        console.error('[v0] Error creating leave resumption confirmation:', confirmErr)
      } else {
        confirmationId = newConfirmation?.id
      }
    } else {
      await getSupabase()
        .from('leave_resumption_confirmations')
        .update({
          staff_check_in_date: today,
          staff_check_in_time: new Date().toISOString(),
          final_status: 'pending_verification',
        })
        .eq('id', confirmationId)
    }

    // Audit trail logging
    try {
      if (confirmationId) {
        await getSupabase().from('resumption_confirmation_audit').insert({
          confirmation_id: confirmationId,
          user_id: userId,
          action: 'check_in_claimed',
          notes: `Staff checked in on ${today}, initiating HOD/RM verification requirement`,
        })
      }
      await getSupabase().from('leave_resumption_audit').insert({
        leave_resumption_id: targetRecord.id,
        user_id: userId,
        event_type: 'check_in_claimed',
        event_description: `Staff checked in on ${today}. Awaiting HOD/RM verification.`,
      })
    } catch (auditErr) {
      console.warn('[v0] Resumption audit log warning:', auditErr)
    }

    // Fetch staff details for notification messages
    const { data: staffUser } = await getSupabase()
      .from('user_profiles')
      .select('id, first_name, last_name, full_name, employee_id, department_id, supervisor_id')
      .eq('id', userId)
      .single()

    const staffDisplayName = staffUser?.full_name || `${staffUser?.first_name || ''} ${staffUser?.last_name || ''}`.trim() || 'Staff member'

    // 1. Notify HOD / Regional Manager
    const { data: hodLinks } = await getSupabase()
      .from('loan_hod_linkages')
      .select('hod_user_id')
      .eq('staff_user_id', userId)

    const hodIds = (hodLinks || []).map((h: any) => h.hod_user_id).filter(Boolean)
    if (staffUser?.supervisor_id && !hodIds.includes(staffUser.supervisor_id)) {
      hodIds.push(staffUser.supervisor_id)
    }

    if (hodIds.length > 0) {
      const hodNotifs = hodIds.map((hodId: string) => ({
        recipient_id: hodId,
        sender_id: userId,
        sender_role: 'system',
        sender_label: 'Leave Resumption',
        message: `${staffDisplayName} has checked in today (${today}) and resumed from leave. Please verify their presence on the All Requests tab under Leave Administration.`,
        notification_type: 'leave_resumption_needs_hod_verification',
        is_read: false,
      }))
      const { error: hodNotificationError } = await getSupabase().from('staff_notifications').insert(hodNotifs)
      if (hodNotificationError) console.error('[leave-resumption] HOD notification insert failed:', hodNotificationError.message)
    }

    // 2. Notify the Staff Member
    const { error: staffNotificationError } = await getSupabase().from('staff_notifications').insert({
      recipient_id: userId,
      sender_id: userId,
      sender_role: 'system',
      sender_label: 'Leave Resumption Notice',
      message: `Welcome back! You have checked in on ${today}. Your leave resumption notice has been logged and sent to your HOD/Regional Manager for verification.`,
      notification_type: 'leave_resumption_staff_checked_in',
      is_read: false,
    })
    if (staffNotificationError) console.error('[leave-resumption] Staff notification insert failed:', staffNotificationError.message)

    // 3. Notify HR Leave Office / HR Executive
    const { data: hrUsers } = await getSupabase()
      .from('user_profiles')
      .select('id')
      .in('role', ['hr_leave_office', 'leave_loan_officer', 'hr_executive', 'director_hr'])
      .eq('is_active', true)

    const hrIds = (hrUsers || []).map((u: any) => u.id).filter((id: string) => id !== userId && !hodIds.includes(id))
    if (hrIds.length > 0) {
      const hrNotifs = hrIds.map((hrId: string) => ({
        recipient_id: hrId,
        sender_id: userId,
        sender_role: 'system',
        sender_label: 'Leave Resumption',
        message: `${staffDisplayName} checked in on ${today} to resume duty after leave.`,
        notification_type: 'leave_resumption_claimed',
        is_read: false,
      }))
      const { error: hrNotificationError } = await getSupabase().from('staff_notifications').insert(hrNotifs)
      if (hrNotificationError) console.error('[leave-resumption] HR notification insert failed:', hrNotificationError.message)
    }

    return {
      success: true,
      triggered: true,
      resumptionId: targetRecord.id,
      confirmationId,
      message: 'Leave resumption workflow initiated successfully',
    }
  } catch (error) {
    console.error('[v0] Error processing staff resumption check-in:', error)
    return { success: false, error }
  }
}

/**
 * Mark leave as resumed and notify supervisors
 */
export async function markAsResumed(
  recordId: string,
  userId: string,
  checkInDate: Date
) {
  try {
    // Update record as resumed
    const { data: updatedRecord, error: updateError } = await getSupabase()
      .from('leave_resumption_notifications')
      .update({
        status: 'resumed',
        first_check_in_date: format(checkInDate, 'yyyy-MM-dd'),
        resumption_date: format(checkInDate, 'yyyy-MM-dd'),
      })
      .eq('id', recordId)
      .select()
      .single()

    if (updateError) {
      console.error('[v0] Error updating leave resumption:', updateError)
      return
    }

    // Get staff details
    const { data: staffUser } = await getSupabase()
      .from('user_profiles')
      .select('*')
      .eq('id', userId)
      .single()

    // Notify supervisors of return
    await notifySupervisorsOfResumption(staffUser, updatedRecord)

    // Generate and send resumption memo to HOD, HR Leave Office, and HR Executive
    await generateAndSendResumptionMemo(staffUser, updatedRecord, checkInDate)

    // Log audit trail
    await logAuditTrail(recordId, userId, 'resumed', 
      `Staff member ${staffUser?.full_name} resumed duty on ${format(checkInDate, 'dd MMM yyyy')}. Resumption memo generated and sent.`)
  } catch (error) {
    console.error('[v0] Error marking leave as resumed:', error)
  }
}

/**
 * Check if a user has any leave that is 10+ days overdue (not yet resumed).
 * Returns { isBlocked: true, daysOverdue, leaveEndDate } if blocked, else { isBlocked: false }
 */
export async function checkLeaveOverdueBlock(userId: string): Promise<{ isBlocked: boolean; daysOverdue?: number; leaveEndDate?: string }> {
  try {
    const { data: overdueRecords, error } = await getSupabase()
      .from('leave_resumption_notifications')
      .select('*')
      .eq('user_id', userId)
      .in('status', ['pending', 'warning_sent', 'letter_sent'])
      .is('first_check_in_date', null)

    if (error) {
      console.error('[v0] Error checking overdue leave:', error)
      return { isBlocked: false }
    }

    const today = new Date()
    today.setHours(0, 0, 0, 0)

    for (const record of overdueRecords || []) {
      // A resumption row is only actionable when its source leave request still
      // exists and is finally approved. Old/orphaned tracking rows must never
      // block checkout or produce a formal query warning.
      const { data: sourceLeave, error: sourceLeaveError } = await getSupabase()
        .from('leave_plan_requests')
        .select('id, user_id, status, preferred_end_date, adjusted_end_date, is_archived')
        .eq('id', record.leave_request_id)
        .eq('user_id', userId)
        .in('status', ['hr_approved', 'approved', 'completed'])
        .maybeSingle()

      if (sourceLeaveError || !sourceLeave || sourceLeave.is_archived === true) {
        console.warn('[v0] Ignoring stale leave resumption record during checkout validation:', {
          resumptionId: record.id,
          leaveRequestId: record.leave_request_id,
          reason: sourceLeaveError?.message || 'source leave is missing, not finally approved, or archived',
        })
        continue
      }

      const effectiveEndDate = String(sourceLeave.adjusted_end_date || sourceLeave.preferred_end_date || record.leave_end_date || '').slice(0, 10)
      if (!effectiveEndDate) continue

      const leaveEndDate = new Date(`${effectiveEndDate}T00:00:00`)
      const daysAfterLeaveEnd = Math.floor((today.getTime() - leaveEndDate.getTime()) / (1000 * 60 * 60 * 24))

      // If 10+ days past a real, finally approved leave and not yet resumed, block checkout.
      if (daysAfterLeaveEnd >= 10) {
        return {
          isBlocked: true,
          daysOverdue: daysAfterLeaveEnd,
          leaveEndDate: effectiveEndDate,
        }
      }
    }

    return { isBlocked: false }
  } catch (error) {
    console.error('[v0] Error in checkLeaveOverdueBlock:', error)
    return { isBlocked: false }
  }
}

export function getResumptionEscalationLevel(
  daysOverdue: number,
  currentStatus: LeaveResumptionRecord['status']
): 'warning' | 'letter' | 'memo' | null {
  if (daysOverdue >= 10 && currentStatus !== 'memo_sent') return 'memo'
  if (daysOverdue >= 5 && !['letter_sent', 'memo_sent'].includes(currentStatus)) return 'letter'
  if (daysOverdue >= 2 && !['warning_sent', 'letter_sent', 'memo_sent'].includes(currentStatus)) return 'warning'
  return null
}

/**
 * Check for staff who haven't resumed duty and send escalation notifications
 */
export async function checkAndEscalateNonResumption() {
  try {
    const today = new Date()

    // Find all pending leave records
    const { data: pendingRecords, error: fetchError } = await getSupabase()
      .from('leave_resumption_notifications')
      .select('*, user_profiles:user_id(full_name, email, department, supervisor_id)')
      .in('status', ['pending', 'warning_sent', 'letter_sent', 'memo_sent'])

    if (fetchError) {
      console.error('[v0] Error fetching pending records:', fetchError)
      return
    }

    for (const record of pendingRecords || []) {
      const daysOverdue = differenceInDays(today, new Date(record.leave_end_date))

      if (daysOverdue < 5) continue // Management warning starts after five calendar days

      const escalationLevel = getResumptionEscalationLevel(daysOverdue, record.status)

      if (escalationLevel) {
        await sendEscalationNotification(record, escalationLevel, daysOverdue)
      }
    }
  } catch (error) {
    console.error('[v0] Error checking non-resumption:', error)
  }
}

/**
 * Send escalation notification based on days overdue
 */
export async function sendEscalationNotification(
  record: any,
  level: 'warning' | 'letter' | 'memo',
  daysOverdue: number
) {
  try {
    const staffUser = record.user_profiles
    const statusMap = {
      warning: 'warning_sent',
      letter: 'letter_sent',
      memo: 'memo_sent',
    }

    // Get supervisors (HOD, RM, HR roles)
    const { data: supervisors } = await getSupabase()
      .from('user_profiles')
      .select('*')
      .or(`id.eq.${staffUser.supervisor_id},role.in.("department_head","regional_manager","hr_executive","hr_leave_office", "leave_loan_officer","director_hr")`)
    const supervisorProfiles = supervisors || []

    if (level === 'warning') {
      await sendWarningNotification(staffUser, daysOverdue, supervisorProfiles)
    } else if (level === 'letter') {
      await sendWarningLetter(staffUser, daysOverdue, supervisorProfiles)
    } else if (level === 'memo') {
      await sendQueryMemo(staffUser, daysOverdue, supervisorProfiles)
    }

    // Update record status
    await getSupabase()
      .from('leave_resumption_notifications')
      .update({
        status: statusMap[level],
        [`${level}_sent_at`]: new Date().toISOString(),
        days_overdue: daysOverdue,
      })
      .eq('id', record.id)

    // Log audit
    const eventMap = {
      warning: 'warning_2day',
      letter: 'warning_5day',
      memo: 'memo_10day',
    }
    await logAuditTrail(
      record.id,
      record.user_id,
      eventMap[level],
      `${level.charAt(0).toUpperCase() + level.slice(1)} notification sent (${daysOverdue} days overdue)`
    )
  } catch (error) {
    console.error('[v0] Error sending escalation notification:', error)
  }
}

/**
 * Send 2-day warning notification
 */
async function sendWarningNotification(
  staff: any,
  daysOverdue: number,
  supervisors: any[]
) {
  const message = `⚠️ Staff member ${staff.full_name} from ${staff.department} has not resumed duty ${daysOverdue} days after their leave ended.`

  // Send to staff - dashboard alert
  await sendNotification({
    userId: staff.id,
    title: '⚠️ Non-Resumption Warning (Day 5)',
    message: `📍 You have not resumed duty for ${daysOverdue} days. Please check in immediately to avoid escalation.`,
    type: 'warning',
    severity: 'high',
  })

  // Send to supervisors
  for (const supervisor of supervisors || []) {
    await sendNotification({
      userId: supervisor.id,
      title: '⚠️ Non-Resumption Alert',
      message,
      type: 'alert',
      severity: 'medium',
    })
  }
}

/**
 * Send 5-day warning letter
 */
async function sendWarningLetter(
  staff: any,
  daysOverdue: number,
  supervisors: any[]
) {
  const letterHtml = generateWarningLetterHTML(staff, daysOverdue)

  // Send to staff - email
  await sendEmail({
    to: staff.email,
    subject: '⚠️ FORMAL WARNING - Non-Resumption of Duty (Day 5)',
    html: letterHtml,
    cc: supervisors?.map((s: any) => s.email).join(','),
  })

  // Send to supervisors
  for (const supervisor of supervisors || []) {
    await sendNotification({
      userId: supervisor.id,
      title: '📨 ⚠️ Warning Letter Issued (Day 5)',
      message: `📧 Warning letter issued to ${staff.full_name} for non-resumption (${daysOverdue} days overdue) 🔴`,
      type: 'alert',
      severity: 'high',
    })
  }
}

/**
 * Send 10-day query memo for investigation
 */
async function sendQueryMemo(
  staff: any,
  daysOverdue: number,
  supervisors: any[]
) {
  const memoHtml = generateQueryMemoHTML(staff, daysOverdue)

  // Publish an editable, read-only-to-staff portal copy. Admin and HR Leave can revise it later.
  const { data: existingDocument } = await getSupabase()
    .from('leave_resumption_delay_documents')
    .select('id, version')
    .eq('staff_user_id', staff.id)
    .eq('document_type', 'day_10_serious_warning')
    .eq('is_published', true)
    .maybeSingle()

  if (!existingDocument) {
    await getSupabase().from('leave_resumption_delay_documents').insert({
      staff_user_id: staff.id,
      document_type: 'day_10_serious_warning',
      title: 'Serious Warning Letter: Non-Resumption of Duty',
      body: memoHtml,
      is_published: true,
      published_at: new Date().toISOString(),
    })
  }

  // Send to staff - email
  await sendEmail({
    to: staff.email,
    subject: '🚨 URGENT: QUERY MEMO - Investigation Required for Non-Resumption (Day 10)',
    html: memoHtml,
    cc: supervisors?.filter((s: any) => ['director_hr', 'hr_executive'].includes(s.role))
      .map((s: any) => s.email)
      .join(','),
  })

  // Notify HR Director and management
  const hrRoles = ['director_hr', 'hr_executive', 'department_head']
  for (const supervisor of supervisors?.filter((s: any) => hrRoles.includes(s.role)) || []) {
    await sendNotification({
      userId: supervisor.id,
      title: '🚨 CRITICAL: Query Memo Issued (Day 10)',
      message: `🔴 Query memo issued to ${staff.full_name} for investigation (${daysOverdue} days non-resumption). Disciplinary action pending. ⏰`,
      type: 'alert',
      severity: 'critical',
    })
  }
}

/**
 * Generate and send resumption memo via API
 */
async function generateAndSendResumptionMemo(
  staff: any,
  record: any,
  checkInDate: Date
) {
  try {
    // Call the resumption memo API to create memo and send notifications
    const memoPayload = {
      staffUserId: staff.id,
      leaveEndDate: record.leave_end_date,
      leaveType: record.leave_type || 'Annual Leave',
      notifyRoles: ['hod', 'hr_office', 'hr_executive'],
    }

    const response = await fetch(
      `${process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'}/api/leave/resumption-memo`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(memoPayload),
      }
    )

    if (!response.ok) {
      console.error('[v0] Failed to generate resumption memo:', await response.text())
      return
    }

    const memoResult = await response.json()
    console.log('[v0] Resumption memo generated:', memoResult.memo_id)

    // Send dashboard notification about memo
    await sendNotification({
      userId: staff.id,
      title: '📋 Return to Work Memo Generated ✅',
      message: `🎉 Your return to work memo has been generated and is available for download. Reference: ${memoResult.memo_id} 📥`,
      type: 'info',
      severity: 'medium',
    })
  } catch (error) {
    console.error('[v0] Error generating resumption memo:', error)
    // Don't block the resumption flow if memo generation fails
  }
}

/**
 * Notify supervisors of leave resumption
 */
async function notifySupervisorsOfResumption(staff: any, record: any) {
  // Get supervisors
  const { data: supervisors } = await getSupabase()
    .from('user_profiles')
    .select('*')
    .or(`id.eq.${staff.supervisor_id},role.in.("department_head","regional_manager","hr_executive","hr_leave_office")`)

  const message = `👋 ${staff.full_name} from ${staff.department} has resumed duty on ${format(new Date(record.first_check_in_date), 'dd MMM yyyy')} ✅`

  for (const supervisor of supervisors || []) {
    await sendNotification({
      userId: supervisor.id,
      title: '🎉 Leave Resumption Notification - Welcome Back!',
      message,
      type: 'info',
      severity: 'low',
    })
  }
}

/**
 * Log audit trail for compliance
 */
async function logAuditTrail(
  recordId: string,
  userId: string,
  eventType: string,
  description: string
) {
  try {
    await getSupabase().from('leave_resumption_audit').insert({
      leave_resumption_id: recordId,
      user_id: userId,
      event_type: eventType,
      event_description: description,
    })
  } catch (error) {
    console.error('[v0] Error logging audit trail:', error)
  }
}

/**
 * Generate HTML for warning letter
 */
function generateWarningLetterHTML(staff: any, daysOverdue: number): string {
  const today = format(new Date(), 'dd MMMM yyyy')
  return `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: 'Arial', sans-serif; line-height: 1.6; color: #333; }
    .letter { max-width: 800px; margin: 0 auto; padding: 20px; }
    .header { text-align: center; margin-bottom: 30px; }
    .company-name { font-size: 18px; font-weight: bold; }
    .letterhead { font-size: 12px; color: #666; margin-top: 5px; }
    .content { margin: 20px 0; text-align: justify; }
    .recipient { margin: 20px 0; }
    .warning-box { 
      background-color: #ffe6e6; 
      border-left: 4px solid #cc0000; 
      padding: 15px; 
      margin: 20px 0;
      font-weight: bold;
    }
    .signature { margin-top: 40px; }
    .footer { margin-top: 30px; font-size: 11px; color: #666; border-top: 1px solid #ddd; padding-top: 10px; }
  </style>
</head>
<body>
  <div class="letter">
    <div class="header">
      <div class="company-name">QUALITY CONTROL COMPANY LIMITED (COCOBOD)</div>
      <div class="letterhead">Human Resources Department<br>FORMAL WARNING NOTICE</div>
    </div>

    <div class="recipient">
      <p><strong>Date:</strong> ${today}</p>
      <p><strong>To:</strong> ${staff.full_name}<br>
      <strong>Employee ID:</strong> ${staff.id}<br>
      <strong>Department:</strong> ${staff.department}</p>
    </div>

    <div class="warning-box">
      RE: FORMAL WARNING - NON-RESUMPTION OF DUTY AFTER LEAVE
    </div>

    <div class="content">
      <p>Dear ${staff.full_name},</p>

      <p>This letter serves as a formal warning regarding your failure to resume duty within the stipulated period following your approved leave. 
      Records show that you have not resumed work for <strong>${daysOverdue} (${daysOverdue}) days</strong> after your leave period ended.</p>

      <p><strong>Key Details:</strong></p>
      <ul>
        <li>Expected resumption date: As per your leave end date</li>
        <li>Current status: Not resumed</li>
        <li>Days overdue: ${daysOverdue} days</li>
      </ul>

      <p><strong>Required Action:</strong></p>
      <p>You are hereby required to:</p>
      <ol>
        <li>Resume duty immediately and check in through the Attendance System</li>
        <li>Provide written explanation for the delay within 48 hours</li>
        <li>Liaise with your department supervisor regarding any challenges</li>
      </ol>

      <p>Please note that continued non-resumption of duty may result in further disciplinary action, 
      including suspension or termination of employment, as per Company Policy and Ghana Labour Act provisions.</p>

      <p>If you are unable to resume duty due to medical or other valid reasons, please contact the HR Department immediately 
      with supporting documentation.</p>

      <p>Yours faithfully,</p>
    </div>

    <div class="signature">
      <p><strong>Human Resources Department</strong><br>
      Quality Control Company Limited</p>
    </div>

    <div class="footer">
      <p>This is an automated formal notice. For inquiries, contact HR Department at hr@cocobod.org</p>
    </div>
  </div>
</body>
</html>
  `
}

/**
 * Generate HTML for query memo
 */
function generateQueryMemoHTML(staff: any, daysOverdue: number): string {
  const today = format(new Date(), 'dd MMMM yyyy')
  return `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: 'Arial', sans-serif; line-height: 1.6; color: #333; }
    .memo { max-width: 900px; margin: 0 auto; padding: 20px; }
    .header { text-align: center; margin-bottom: 30px; border-bottom: 2px solid #000; padding-bottom: 15px; }
    .company-name { font-size: 18px; font-weight: bold; }
    .letterhead { font-size: 12px; color: #000; margin-top: 5px; font-weight: bold; }
    .content { margin: 20px 0; text-align: justify; }
    .critical-box { 
      background-color: #ffcccc; 
      border: 2px solid #cc0000; 
      padding: 15px; 
      margin: 20px 0;
      font-weight: bold;
      text-align: center;
    }
    .footer { margin-top: 40px; font-size: 11px; color: #666; border-top: 1px solid #ddd; padding-top: 10px; }
    table { width: 100%; border-collapse: collapse; margin: 15px 0; }
    th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
    th { background-color: #f5f5f5; font-weight: bold; }
  </style>
</head>
<body>
  <div class="memo">
    <div class="header">
      <div class="company-name">QUALITY CONTROL COMPANY LIMITED (COCOBOD)</div>
      <div class="letterhead">QUERY MEMO FOR INVESTIGATION</div>
      <div class="letterhead">RE: NON-RESUMPTION OF DUTY</div>
    </div>

    <div class="critical-box">
      ⚠ CRITICAL: DISCIPLINARY INVESTIGATION IN PROGRESS
    </div>

    <table>
      <tr>
        <td><strong>Date Issued:</strong> ${today}</td>
        <td><strong>Employee Name:</strong> ${staff.full_name}</td>
      </tr>
      <tr>
        <td><strong>Employee ID:</strong> ${staff.id}</td>
        <td><strong>Department:</strong> ${staff.department}</td>
      </tr>
      <tr>
        <td colspan="2"><strong>Days Non-Resumption:</strong> ${daysOverdue} days (CRITICAL)</td>
      </tr>
    </table>

    <div class="content">
      <p>Dear ${staff.full_name},</p>

      <p>Following your continued non-resumption of duty after ${daysOverdue} days since the end of your approved leave period, 
      and in light of the Formal Warning Notice previously issued to you on this matter, this office is initiating a formal disciplinary 
      investigation into your conduct.</p>

      <p><strong>CHARGES UNDER INVESTIGATION:</strong></p>
      <ol>
        <li>Gross misconduct - Unauthorized absence from duty</li>
        <li>Violation of Employment Contract - Failure to resume work as stipulated</li>
        <li>Breach of Company Policy on Leave Management</li>
        <li>Potential violation of Ghana Labour Act provisions on Work Obligations</li>
      </ol>

      <p><strong>YOU ARE HEREBY REQUIRED TO:</strong></p>
      <ol>
        <li><strong>Resume duty immediately</strong> and check in through the Attendance System within 24 hours</li>
        <li><strong>Provide written statement</strong> explaining your absence within 48 hours of receiving this memo</li>
        <li><strong>Submit supporting documentation</strong> for any medical or emergency reasons (if applicable)</li>
        <li><strong>Attend formal hearing</strong> on date to be communicated separately</li>
      </ol>

      <p><strong>CONSEQUENCES OF NON-COMPLIANCE:</strong></p>
      <p>Failure to comply with this directive or continued non-resumption may result in:</p>
      <ul>
        <li>Immediate suspension from duty pending investigation outcome</li>
        <li>Termination of employment contract</li>
        <li>Referral to labour authorities for breach of Ghana Labour Act</li>
        <li>Recovery of any payments made during unauthorized absence</li>
      </ul>

      <p>This memo serves as formal notice that disciplinary action is in progress. Your cooperation is required for a fair investigation.</p>

      <p>Yours formally,</p>
    </div>

    <div style="margin-top: 40px;">
      <p><strong>Human Resources Director</strong><br>
      Quality Control Company Limited<br>
      ${today}</p>
    </div>

    <div class="footer">
      <p><strong>COPY TO:</strong> Department Head | Regional Manager | HR File | Employee Record</p>
      <p>This is an official disciplinary document. Unauthorized disclosure is prohibited.</p>
    </div>
  </div>
</body>
</html>
  `
}

export default {
  trackLeaveResumption,
  markAsResumed,
  checkAndEscalateNonResumption,
  sendEscalationNotification,
  createLeaveResumptionTrackingForLeaveRequest,
}
