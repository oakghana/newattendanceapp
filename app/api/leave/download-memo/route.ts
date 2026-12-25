import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getLeaveMemoAccess } from '@/lib/leave-memo-access'
import { jsPDF } from 'jspdf'
import fs from 'fs'
import path from 'path'
import { calculateAnnualLeaveMemoBreakdown, calculateAnnualLeaveMemoDates, extractAlreadyEnjoyedDays, getNextWorkingDay } from '@/lib/annual-leave-calculator'
import { resolveEntitlementFromProfile } from '@/lib/annual-leave-entitlement'
import { ensureMemoSecurity, type MemoType } from '@/lib/memo-security'

function mapLeaveTypeToMemoType(leaveTypeKey: string): MemoType {
  const key = String(leaveTypeKey || '').toLowerCase()
  const known = new Set([
    'annual', 'casual', 'sick', 'maternity', 'paternity', 'study', 'compassionate', 'part', 'no_pay', 'absence',
  ])
  if (known.has(key)) return `leave_${key}` as MemoType
  return 'leave_generic'
}

// ── helpers ────────────────────────────────────────────────────────────────

function fmtLong(raw: string | null | undefined): string {
  if (!raw) return '—'
  return new Date(raw).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric',
  })
}

function fmtOrdinal(raw: string | null | undefined): string {
  if (!raw) return '—'
  const d = new Date(raw)
  const day = d.getDate()
  const suffix = ['th', 'st', 'nd', 'rd'][((day % 100 - 20 + 80) % 80 < 4 ? (day % 100 - 20 + 80) % 80 : day % 10 < 4 ? day % 10 : 0)] || 'th'
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
    .replace(/^(\d+)/, `${day}${suffix}`)
}

function fmtShort(raw: string | null | undefined): string {
  if (!raw) return '—'
  return new Date(raw).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
  })
}

function computeResumeDate(endRaw: string, leaveType?: string, holidayDates: string[] = []): string {
  const isCalendarLeave = leaveType === 'maternity' || leaveType === 'paternity'
  const d = isCalendarLeave ? new Date(`${endRaw}T00:00:00`) : getNextWorkingDay(endRaw, holidayDates)
  if (isCalendarLeave) d.setDate(d.getDate() + 1)
  return d.toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  })
}

function leaveTypeLabel(key: string): string {
  return (key || 'annual')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase())
}

// ── route ──────────────────────────────────────────────────────────────────

export async function GET(request: NextRequest) {
  try {
    const requestId = request.nextUrl.searchParams.get('request_id') || request.nextUrl.searchParams.get('leave_plan_request_id')
    const memoToken = request.nextUrl.searchParams.get('memo_token') || ''
    if (!requestId && !memoToken) {
      return NextResponse.json({ error: 'request_id or memo_token is required' }, { status: 400 })
    }

    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    const admin = await createAdminClient()

    let requestQuery = admin
      .from('leave_plan_requests')
      .select(`
        id, user_id, leave_type_key, status, workflow_route, workflow_stage, staff_category,
        preferred_start_date, preferred_end_date, adjusted_start_date, adjusted_end_date,
        requested_days, adjusted_days, entitlement_days,
        prior_leave_days_deducted, holiday_days_deducted, travelling_days_added, leave_year_period,
        hr_approver_id, hr_approver_name, hr_approved_at, hr_signature_data_url, hr_signature_text,
        submitted_at, created_at, memo_subject, memo_body, memo_draft_subject, memo_draft_body,
        memo_reference, memo_reference_locked, memo_token
      `)
    requestQuery = requestId ? requestQuery.eq('id', requestId) : requestQuery.eq('memo_token', memoToken)
    const { data: req, error: reqErr } = await requestQuery.maybeSingle()

    if (reqErr || !req) {
      return NextResponse.json({ error: 'Leave request not found' }, { status: 404 })
    }
    const resolvedRequestId = String(req.id)
    if (memoToken && String(req.memo_token || '') !== memoToken) {
      return NextResponse.json({ error: 'Invalid or expired memo token.' }, { status: 401 })
    }

    const { data: callerProfile } = user
      ? await admin.from('user_profiles').select('role').eq('id', user.id).maybeSingle()
      : { data: null }
    const callerRole = String(callerProfile?.role || '').toLowerCase().trim().replace(/[-\s]+/g, '_')
    const isApplicant = Boolean(user && String(req.user_id) === user.id)
    const memoAuthorizedRoles = new Set([
      'admin', 'administrator', 'it_admin', 'department_head', 'hod', 'regional_manager', 'regional_manager_officer',
      'hr', 'hr_office', 'hr_leave_office', 'leave_loan_officer', 'hr_executive', 'manager_hr', 'director_hr',
      'regional_hr', 'regional_hr_officer', 'regional_hr_office', 'regional_hr_leave_office', 'regional_leave_office',
      'hr_records', 'hr_records_officer', 'hr_records_manager', 'accounts_executive', 'secretary', 'loan_office',
    ])
    if (!isApplicant && !memoAuthorizedRoles.has(callerRole) && !memoToken) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // ── Staff profile ────────────────────────────────────────────────────────
    const { data: staff } = await admin
      .from('user_profiles')
      .select('first_name, last_name, employee_id, department_id, position, staff_category, date_of_appointment, years_of_service')
      .eq('id', req.user_id)
      .maybeSingle()

    const memoAccess = getLeaveMemoAccess({
      status: String(req.status || ''),
      workflowStage: String(req.workflow_stage || ''),
      workflowRoute: String(req.workflow_route || ''),
      leaveType: String(req.leave_type_key || ''),
      leaveStartDate: String(req.adjusted_start_date || req.preferred_start_date || ''),
      staffCategory: String(req.staff_category || staff?.staff_category || ''),
      staffPosition: String(staff?.position || ''),
      memoReference: String(req.memo_reference || ''),
      referenceNumber: String(req.reference_number || ''),
      memoReferenceLocked: Boolean(req.memo_reference_locked),
    })
    if (!memoAccess.canDownload) {
      return NextResponse.json({ error: memoAccess.reason || 'This leave memo is not available yet.' }, { status: 423 })
    }

    // ── HR-adjusted outstanding balance ───────────────────────────────────────
    // Leave Office adjustments are stored separately from the original request.
    // Read the matching year so memo generation uses the latest carryover value.
    const { data: outstandingBalance } = await admin
      .from('outstanding_leave_balances')
      .select('entitlement_days, used_this_period, carryover_to_next_year')
      .eq('user_id', req.user_id)
      .eq('leave_year_period', req.leave_year_period)
      .maybeSingle()

    // ── Department ────────────────────────────────────────────────────────────
    let departmentName = 'N/A'
    const deptId = staff?.department_id
    if (deptId) {
      const { data: dept } = await admin
        .from('departments')
        .select('name')
        .eq('id', deptId)
        .single()
      if (dept) departmentName = dept.name || 'N/A'
    }

    // ── HR Approver ───────────────────────────────────────────────────────────
    let signerName = req.hr_approver_name || ''
    let signerPosition = ''
    // Resolution order:
    // 1. hr_signature_data_url on the request row (captured at approval time)
    // 2. user_profiles.signature_data_url (current profile signature)
    // 3. approval_signature_registry (registry fallback)
    let signerSigDataUrl: string | null = req.hr_signature_data_url || null

    if (req.hr_approver_id) {
      const { data: hrProfile } = await admin
        .from('user_profiles')
        .select('first_name, last_name, position, signature_data_url')
        .eq('id', req.hr_approver_id)
        .single()
      if (hrProfile) {
        signerName = `${hrProfile.first_name || ''} ${hrProfile.last_name || ''}`.trim() || signerName
        signerPosition = hrProfile.position || ''
        // Only use profile signature as fallback if row-level sig is absent
        if (!signerSigDataUrl) signerSigDataUrl = hrProfile.signature_data_url || null
      }

      // Fallback: approval_signature_registry
      if (!signerSigDataUrl) {
        const { data: regSig } = await admin
          .from('approval_signature_registry')
          .select('signature_data_url')
          .eq('user_id', req.hr_approver_id)
          .eq('is_active', true)
          .order('created_at', { ascending: false })
          .limit(1)
          .single()
        if (regSig?.signature_data_url) signerSigDataUrl = regSig.signature_data_url
      }
    }
    if (!signerName) signerName = 'HR EXECUTIVE'
    if (!signerPosition) signerPosition = 'HUMAN RESOURCE MANAGER'

    // ── Memo record (optional) ─��──────────────────────────────────────────────
    const { data: memo } = await admin
      .from('leave_payment_memos')
      .select('signer_name, signer_position, signature_data_url, leave_period_start, leave_period_end, approved_days, created_at')
      .eq('leave_plan_request_id', resolvedRequestId)
      .maybeSingle()

    if (memo?.signer_name && !req.hr_approver_id) signerName = memo.signer_name
    if (memo?.signer_position && !signerPosition) signerPosition = memo.signer_position
    if (memo?.signature_data_url && !signerSigDataUrl) signerSigDataUrl = memo.signature_data_url

    // ── Last-resort: search registry by any active HR signer matching the name ─
    if (!signerSigDataUrl && signerName) {
      try {
        // Find the user_id for the signer by full_name in unified_user_management
        const { data: signerUser } = await admin
          .from('unified_user_management')
          .select('user_id')
          .ilike('full_name', `%${signerName.trim()}%`)
          .limit(1)
          .maybeSingle()
        if (signerUser?.user_id) {
          const { data: lastResortSig } = await admin
            .from('approval_signature_registry')
            .select('signature_data_url')
            .eq('user_id', signerUser.user_id)
            .eq('is_active', true)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()
          if (lastResortSig?.signature_data_url) signerSigDataUrl = lastResortSig.signature_data_url
          // Also try user_profiles.signature_data_url
          if (!signerSigDataUrl) {
            const { data: signerProfile } = await admin
              .from('user_profiles')
              .select('signature_data_url')
              .eq('id', signerUser.user_id)
              .maybeSingle()
            if (signerProfile?.signature_data_url) signerSigDataUrl = signerProfile.signature_data_url
          }
        }
      } catch (signatureFallbackError) {
        console.warn('[leave-download-memo] Signature fallback failed:', signatureFallbackError)
      }
    }

    // ── Computed values ───────────────────────────────────────────────────────
    const staffFullName = staff ? `${staff.first_name || ''} ${staff.last_name || ''}`.trim() : 'Unknown'
    const employeeId = staff?.employee_id || 'N/A'
    const position = staff?.position || ''

    const startRaw = req.adjusted_start_date || req.preferred_start_date
    const leaveTypeKey = String(req.leave_type_key || 'annual').toLowerCase()
    const isAnnualLeave = ['annual', 'annual_leave'].includes(leaveTypeKey)
    const isCalendarLeave = leaveTypeKey === 'maternity' || leaveTypeKey === 'paternity'
    let annualHolidayDates: string[] = []
    if (isAnnualLeave) {
      const { data: holidayRows } = await admin.from('ghana_public_holidays').select('holiday_date')
      annualHolidayDates = (holidayRows || []).map((holiday: any) => String(holiday.holiday_date).slice(0, 10))
    }
    const storedGrantedDays = Number(req.adjusted_days ?? req.requested_days ?? 0)
    // The current staff profile is the source of truth for annual entitlement.
    const entitlementProfile = staff
    const resolvedEntitlement = isAnnualLeave && entitlementProfile
      ? resolveEntitlementFromProfile(entitlementProfile)
      : null
    const storedEntitledDays = Number(req.entitlement_days ?? 0)
    const adjustedEntitlementDays = isAnnualLeave
      ? Number(outstandingBalance?.entitlement_days ?? 0)
      : 0
    const outstandingDays = isAnnualLeave
      ? Math.max(0, Number(
          (req as any).outstanding_leave_days_added
          ?? (req as any).outstanding_leave_days
          ?? outstandingBalance?.carryover_to_next_year
          ?? outstandingBalance?.entitlement_days
          ?? 0,
        ))
      : 0
    const travelDays = isAnnualLeave
      ? (resolvedEntitlement?.travelDays ?? Number(req.travelling_days_added || 2))
      : Number(req.travelling_days_added || 0)
    const breakdown = isAnnualLeave
      ? calculateAnnualLeaveMemoBreakdown({
          baseEntitlementDays: resolvedEntitlement?.annualLeaveDays ?? 36,
          daysAlreadyEnjoyed: req.prior_leave_days_deducted != null
            ? Number(req.prior_leave_days_deducted || 0)
            : extractAlreadyEnjoyedDays((req as any).adjustment_reason),
          outstandingDays,
          travellingDays: travelDays || 2,
        })
      : null
    const entitlementDays = isAnnualLeave
      ? (breakdown!.baseEntitlementDays + breakdown!.outstandingDays)
      : (storedEntitledDays || storedGrantedDays)
    const annualDates = isAnnualLeave
      ? calculateAnnualLeaveMemoDates({
          startDate: startRaw,
          entitlementDays,
          // Recalculate annual grant from entitlement, deductions, and travel;
          // stored request totals may be legacy 22/24-day values.
          grantedDays: breakdown?.grantedDays ?? null,
      // The breakdown already subtracts enjoyed days from the base entitlement.
      // Pass zero here so the inclusive date calculator does not subtract them again.
      daysAlreadyEnjoyed: 0,
      travellingDays: breakdown?.travellingDays ?? (travelDays || 2),
      holidayDates: annualHolidayDates,
        })
      : null
    const endRaw = isCalendarLeave && startRaw && (storedEntitledDays || storedGrantedDays) > 0
      ? (() => {
          const end = new Date(startRaw)
          end.setDate(end.getDate() + (storedEntitledDays || storedGrantedDays) - 1)
          return end.toISOString().slice(0, 10)
        })()
      : isAnnualLeave
? (annualDates?.endDate.toISOString().slice(0, 10) || req.adjusted_end_date || req.preferred_end_date)
  : (req.adjusted_end_date || req.preferred_end_date)
    const grantedDays = isCalendarLeave
      ? (storedEntitledDays || storedGrantedDays)
      : (annualDates?.grantedDays ?? breakdown?.grantedDays ?? storedGrantedDays)
    const entitledDays = annualDates?.entitlementDays ?? storedEntitledDays
    const entitledLabel = breakdown
      ? [
          `${breakdown.baseEntitlementDays}`,
          breakdown.outstandingDays > 0 ? `${breakdown.outstandingDays} outstanding day${breakdown.outstandingDays !== 1 ? 's' : ''}` : '',
          breakdown.travellingDays > 0 ? `${breakdown.travellingDays} travelling day${breakdown.travellingDays !== 1 ? 's' : ''}` : '',
          annualDates?.publicHolidayDays ? `${annualDates.publicHolidayDays} public holiday day${annualDates.publicHolidayDays !== 1 ? 's' : ''}` : '',
        ].filter(Boolean).join(' plus ')
      : travelDays > 0
        ? `${entitledDays} plus ${travelDays} travelling day${travelDays !== 1 ? 's' : ''}`
        : String(entitledDays)
    const remarks = [
      annualDates?.daysAlreadyEnjoyed ? `${annualDates.daysAlreadyEnjoyed} day(s) already enjoyed` : "",
      annualDates?.publicHolidayDays ? `${annualDates.publicHolidayDays} public holiday day(s) added to the granted total` : "",
      travelDays > 0 ? `${travelDays} travelling day${travelDays !== 1 ? 's' : ''} added` : "",
    ].filter(Boolean).join("; ")
    
    const leaveTypeName = leaveTypeLabel(leaveTypeKey)
    const yearLabel = req.leave_year_period || String(new Date(startRaw || req.created_at).getFullYear())
    
    // Generate subject line: Annual leave uses "ADVICE FOR YYYY/YYYY", non-annual uses "RE: APPLICATION FOR..."
    let subjectLine: string
    if (isAnnualLeave) {
      subjectLine = `${leaveTypeName.toUpperCase()} LEAVE ADVICE FOR ${yearLabel}`
    } else {
      // Every non-annual leave memo starts with RE: followed by the leave name.
      subjectLine = `RE: ${leaveTypeName.toUpperCase()} LEAVE`
    }

    const letterDate = req.hr_approved_at || memo?.created_at || new Date().toISOString()
    const refSuffix = resolvedRequestId.split('-').pop()?.toUpperCase().slice(0, 6) || 'MEMO'
    const refNumber = `QCC/HRD/ANL/${yearLabel}/${refSuffix}`

    // ── Serialized staff date label for the serial field ─────────────────────
    const submittedAt = req.submitted_at || req.created_at
    const serialDate = submittedAt
      ? new Date(submittedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
          .replace(/ /g, '').toLowerCase()
      : ''
    const serial = employeeId !== 'N/A' ? employeeId : serialDate

    // ── Logo ───────────────────────────────────────────────────��──────────────
    let logoBase64: string | null = null
    try {
      const logoPath = path.join(process.cwd(), 'public', 'logos', 'qcc-logo.png')
      const logoData = fs.readFileSync(logoPath)
      logoBase64 = `data:image/png;base64,${logoData.toString('base64')}`
    } catch {
      try {
        const logoPath2 = path.join(process.cwd(), 'public', 'qcc-logo.png')
        const logoData2 = fs.readFileSync(logoPath2)
        logoBase64 = `data:image/png;base64,${logoData2.toString('base64')}`
      } catch { /* no logo — will skip */ }
    }

    // ── HR Signature image ────────────────────────────────────────────────────
    let sigImageBase64: string | null = null
    if (signerSigDataUrl) {
      sigImageBase64 = signerSigDataUrl // already a data URL from DB
    }

    // ════════════════════════════════════════════════════════════════��══════
    // BUILD PDF — Official QCC/COCOBOD format
    // ═══════════════════════════════════════════════════════════════════════
    const doc = new jsPDF({ unit: 'mm', format: 'a4' })
    const pageW = doc.internal.pageSize.getWidth()   // 210
    const pageH = doc.internal.pageSize.getHeight()  // 297
    const mL = 20  // left margin
    const mR = pageW - 20  // right margin
    const contentW = mR - mL
    let y = 13

    // ── Letterhead ────────────────────────────────────────────────────────────
    const headerTopY = y  // y = 13

    // Org name CENTRED (draw first so logo overlays cleanly)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(13)
    doc.setTextColor(0, 0, 0)
    doc.text('QUALITY CONTROL COMPANY LTD.', pageW / 2, headerTopY + 7, { align: 'center' })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.text('(COCOBOD)', pageW / 2, headerTopY + 14, { align: 'center' })

    // Address RIGHT — black text, not grey
    doc.setFontSize(8.5)
    doc.setTextColor(0, 0, 0)
    doc.text('P.O. Box M54', mR, headerTopY + 5, { align: 'right' })
    doc.text('Accra', mR, headerTopY + 10, { align: 'right' })
    doc.text('Ghana', mR, headerTopY + 15, { align: 'right' })

    // Logo LEFT (drawn last so it sits on top)
    if (logoBase64) {
      try {
        doc.addImage(logoBase64, 'PNG', mL, headerTopY, 22, 22)
      } catch { /* skip logo if format issue */ }
    }

    y = headerTopY + 28

    // Solid green accent bar
    doc.setFillColor(26, 110, 26)
    doc.rect(mL, y, contentW, 1.5, 'F')
    y += 6

    // ── Ref + Date — green text ───────────────────────────────────────────────
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(26, 110, 26)
    doc.text(`Our Ref No:  ${refNumber}`, mL, y)
    doc.setTextColor(0)
    doc.text(`Date:  ${fmtLong(letterDate)}`, mR, y, { align: 'right' })
    y += 5

    // Thin rule
    doc.setDrawColor(200)
    doc.setLineWidth(0.3)
    doc.line(mL, y, mR, y)
    y += 6

    // ── Addressee ─────────────────────────��──────────────────────────────────
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(0)
    doc.text(`${staffFullName.toUpperCase()}  (S/NO.:  ${serial})`, mL, y)
    y += 5
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(26, 110, 26)
    if (position) { doc.text(position.toUpperCase(), mL, y); y += 5 }
    doc.text(departmentName.toUpperCase(), mL, y)
    y += 5
    doc.setTextColor(0)
    y += 3

    // ── THRO ─────────────────────────────────────────────────────────────────
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.text('THRO:', mL, y)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(26, 110, 26)
    doc.text(`THE ${departmentName.toUpperCase()} HEAD`, mL + 14, y)
    y += 5
    doc.text('QUALITY CONTROL COMPANY LIMITED', mL + 14, y)
    y += 5
    doc.text(departmentName.toUpperCase(), mL + 14, y)
    doc.setTextColor(0)
    y += 10

    // ── Subject — bold + underline ──────────────────��─────────────────────────
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.text(subjectLine, mL, y)
    const subW = doc.getTextWidth(subjectLine)
    doc.setDrawColor(0)
    doc.setLineWidth(0.4)
    doc.line(mL, y + 1, mL + subW, y + 1)
    y += 10

    // ── Body — official QCC wording ───────────────────────────────────────────
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(0)

    // Different opening for annual vs non-annual leave
    let openingText: string
    if (isAnnualLeave) {
      openingText = `In accordance with COCOBOD's vacation leave policy, we wish to inform you that approval has been granted for you to proceed on your ${leaveTypeName.toLowerCase()} leave in respect of the year January to December ${yearLabel}.`
    } else {
      // Non-annual: standard format like the sample memos
      const submitDate = new Date(req.created_at || new Date()).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
      const dayLabel = isCalendarLeave ? 'calendar day(s)' : 'working day(s)'
      openingText = `We acknowledge receipt of your letter dated ${submitDate} in relation to the above-mentioned subject and wish to inform you that approval has been granted for you to proceed on ${grantedDays} ${dayLabel} ${leaveTypeName.toLowerCase()} leave with effect from ${fmtOrdinal(startRaw)} to ${fmtOrdinal(endRaw)}.`
    }
    const openingLines = doc.splitTextToSize(openingText, contentW)
    doc.text(openingLines, mL, y)
    y += openingLines.length * 5 + 4

    // ── Leave details: TABLE FORMAT FOR ANNUAL ONLY, SIMPLE FOR OTHERS ────────
    const showTable = leaveTypeKey === "annual"  // ONLY annual leave gets table

    if (showTable) {
    // ── Leave details table (ANNUAL LEAVE ONLY) ──────────────────────────────
    doc.text('Your leave details are shown below.', mL, y)
    y += 8
    
    const tableX = mL
    const colWidths = [40, 35, 35, 35, contentW - 145]
    const rowH = 7
    const headers = ['Number of Days\nEntitled', 'Number of Days\nGranted', 'From', 'To', 'Remarks']
    const values = [entitledLabel, String(grantedDays), fmtShort(startRaw), fmtShort(endRaw), remarks]

    // Header row — re-apply fill colour inside every cell to avoid jsPDF state drift
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setLineWidth(0.3)
    const hdrPadX = 2
    const hdrPadY = 4.5
    const hdrLineH = 4.5
    let cx = tableX
    headers.forEach((h, i) => {
      // Split on explicit \n then also wrap long lines within column width
      const rawLines = h.split('\n')
      const hdrLines: string[] = []
      rawLines.forEach(rl => {
        const wrapped: string[] = doc.splitTextToSize(rl, colWidths[i] - hdrPadX * 2)
        hdrLines.push(...wrapped)
      })
      doc.setFillColor(240, 240, 240)
      doc.setDrawColor(160, 160, 160)
      doc.setTextColor(0, 0, 0)
      doc.rect(cx, y, colWidths[i], rowH * 2, 'FD')
      hdrLines.forEach((ln, li) => {
        doc.text(ln, cx + hdrPadX, y + hdrPadY + li * hdrLineH)
      })
      cx += colWidths[i]
    })
    y += rowH * 2

    // Data row — wrap text inside each cell so nothing overflows
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(0, 0, 0)
    const cellPadX = 2   // horizontal padding inside cell
    const cellPadY = 4.5 // top padding for first text line
    const lineH = 4.5    // line height for wrapped text

    // Pre-wrap all values and measure the tallest cell to set uniform row height
    const wrappedValues = values.map((v, i) =>
      doc.splitTextToSize(String(v), colWidths[i] - cellPadX * 2)
    )
    const maxLines = Math.max(...wrappedValues.map(w => w.length))
    const dataRowH = Math.max(rowH, cellPadY + maxLines * lineH + 2)

    cx = tableX
    wrappedValues.forEach((lines, i) => {
      doc.setFillColor(255, 255, 255)
      doc.setDrawColor(160, 160, 160)
      doc.rect(cx, y, colWidths[i], dataRowH, 'FD')
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(0, 0, 0)
      lines.forEach((ln: string, li: number) => {
        doc.text(ln, cx + cellPadX, y + cellPadY + li * lineH)
      })
      cx += colWidths[i]
    })
    y += dataRowH

    // Totals row
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(0, 0, 0)
    cx = tableX
    colWidths.forEach((w, i) => {
      doc.setFillColor(255, 255, 255)
      doc.setDrawColor(160, 160, 160)
      doc.rect(cx, y, w, rowH, 'FD')
      if (i === 1) doc.text(String(grantedDays), cx + 2, y + 5)
      cx += w
    })
    y += rowH + 6
    } else {
      // ── Non-annual leave: no table, details already in opening paragraph ───
    }

    // ── Resume duty — official QCC wording ───────────────────────────────────
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(0)
    doc.text(`You are to resume duty on ${computeResumeDate(endRaw, leaveTypeKey, annualHolidayDates)}.`, mL, y)
    y += 8

    // ── Closing ───────────────────────────────────────────────────────────────
    doc.text('We wish you a pleasant and relaxing vacation.', mL, y)
    y += 14

    // ── Signature block ─────────��─────────────────────────────────────────────
    if (sigImageBase64) {
      try {
        doc.addImage(sigImageBase64, 'PNG', mL, y, 35, 12)
        y += 14
      } catch { y += 0 }
    }
    doc.setDrawColor(80)
    doc.setLineWidth(0.3)
    doc.line(mL, y, mL + 58, y)
    y += 5
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.text(signerName.toUpperCase(), mL, y)
    y += 5
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(26, 110, 26)
    doc.text(signerPosition.toUpperCase(), mL, y)
    y += 5
    doc.setTextColor(0)
    doc.text('FOR: MANAGING DIRECTOR', mL, y)
    y += 12

    // ── CC ────────────────────────────────────────────────────────────────────
    doc.setFontSize(8.5)
    doc.text('cc:', mL, y)
    const ccItems = ['Managing Director', 'Deputy Managing Director', 'HR Leave Office', 'File']
    ccItems.forEach((item, i) => {
      doc.text(item, mL + 10, y + (i * 5))
    })
    y += ccItems.length * 5 + 4

    // ── Footer ────────────────────────────────────────────────────────────���───
    const footerY = pageH - 14
    doc.setDrawColor(0)
    doc.setLineWidth(0.4)
    doc.line(mL, footerY - 4, mR, footerY - 4)
    doc.setFontSize(7)
    doc.setTextColor(100)
    doc.text(
      'Tel: +233-571-461-114  |  Fax: GA-005-8378  |  Email: info@qccgh.com  |  www.qccgh.com',
      pageW / 2,
      footerY,
      { align: 'center' },
    )

    // ─── Anti-forgery security stamp: verification code + QR code ─────────────
    try {
      const memoSecurity = await ensureMemoSecurity({
        memoType: mapLeaveTypeToMemoType(req.leave_type_key),
        memoId: String(req.id),
        fields: {
          status: req.status,
          leaveType: req.leave_type_key,
          applicant: staffFullName,
          hrApprovedAt: req.hr_approved_at,
        },
        referenceNumber: String(req.id),
        staffId: String(req.user_id || ''),
        staffName: staffFullName,
        lock: true,
      })

      const qrSize = 16
      const qrX = pageW - mR - qrSize
      const qrY = pageH - 34
      if (memoSecurity.qrDataUrl) {
        doc.addImage(memoSecurity.qrDataUrl, 'PNG', qrX, qrY, qrSize, qrSize)
      }

    } catch (securityError) {
      console.error('[v0] Failed to stamp leave memo security data:', securityError)
    }

    // ── Output ────────────────────────────────────────────────────────────────
    const pdfBuffer = Buffer.from(doc.output('arraybuffer') as ArrayBuffer)
    const fileName = `Leave_Memo_${staffFullName.replace(/\s+/g, '_')}_${Date.now()}.pdf`

    return new NextResponse(pdfBuffer as any, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': pdfBuffer.length.toString(),
      },
    })
  } catch (error) {
    console.error('[v0] Exception in download-memo API:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
