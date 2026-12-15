import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { getAnnualLeaveWindowState, readAnnualLeaveWindowSettings } from '@/lib/annual-leave-window'
import {
  getAnnualLeaveReminders,
  checkLeaveCompliance,
  getEndorsementEscalations,
  escalateOverdueEndorsements,
  isAnnualLeaveReminderPeriod,
} from '@/lib/leave-compliance-service'

/**
 * GET /api/leave/compliance/check
 * Check annual leave compliance status for current user
 * Returns reminders, locking status, and grant awareness messaging
 */
export async function GET() {
  try {
    const supabase = await createClient()
    const admin = await createAdminClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: currentProfile } = await admin
      .from('user_profiles')
      .select('role, position, staff_category')
      .eq('id', user.id)
      .maybeSingle()
    const eligibilityValues = [currentProfile?.role, currentProfile?.position, currentProfile?.staff_category]
      .map((value) => String(value || '').toLowerCase().trim())
    const isLeaveLoanIneligible = eligibilityValues.some((value) => /(^|[ _-])(intern|internship|contract|contractor|nsp)(?=$|[ _-])/.test(value))

    // Restricted roles do not request leave and must never receive leave prompts.
    if (isLeaveLoanIneligible) {
      return NextResponse.json({ compliance: null, reminders: [], escalations: [], daysLeft: 0, isReminderPeriod: false })
    }

    // Check compliance status
    const compliance = await checkLeaveCompliance(user.id, admin)

    // Get reminders if in reminder period
    const { reminders, daysLeft } = await getAnnualLeaveReminders(user.id, admin)

    // Only managers/HODs who can actually endorse leave should receive overdue
    // endorsement alerts. HR executives act on forwarded HR decisions instead.
    const { data: profile } = await admin
      .from('user_profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle()
    const role = String(profile?.role || '').toLowerCase().replace(/[\s-]+/g, '_')
    const canEndorse = ['department_head', 'hod', 'regional_manager', 'regional_head', 'manager'].includes(role)
    const { escalations: rawEscalations } = canEndorse
      ? await getEndorsementEscalations(user.id, admin)
      : { escalations: [] }
    const escalations = canEndorse ? rawEscalations : []

    if (canEndorse && escalations.length > 0) {
      await escalateOverdueEndorsements(admin)
    }

    let annualWindowSettings: unknown = {}
    try {
      annualWindowSettings = await readAnnualLeaveWindowSettings(admin)
    } catch (windowError) {
      console.error("[leave/compliance/check] Annual leave window status unavailable:", windowError)
    }
    const annualSubmissionWindow = getAnnualLeaveWindowState(annualWindowSettings)

    return NextResponse.json({
      compliance,
      annualSubmissionWindow: {
        leaveYear: annualSubmissionWindow.leaveYear,
        deadline: annualSubmissionWindow.deadline,
        deadlinePassed: annualSubmissionWindow.deadlinePassed,
        isOpen: annualSubmissionWindow.isOpen,
      },
      reminders,
      escalations,
      daysLeft,
      isReminderPeriod: isAnnualLeaveReminderPeriod(),
      timestamp: new Date().toISOString(),
    })
  } catch (error) {
    console.error('[leave/compliance/check] Error:', error)
    return NextResponse.json(
      { error: 'Failed to check leave compliance' },
      { status: 500 }
    )
  }
}
