"use client"

import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { useRouter } from "next/navigation"
import {
  getCurrentLocation,
  safeGetCurrentLocation,
  getAveragedLocation,
  validateAttendanceLocation,
  validateCheckoutLocation,
  calculateDistance,
  detectWindowsLocationCapabilities,
  clearGeolocationCache,
  type LocationData,
  type ProximitySettings,
  type GeoSettings,
  reverseGeocode,
} from "@/lib/geolocation"
import { getDeviceInfo } from "@/lib/device-info"
import type { QRCodeData } from "@/lib/qr-code"
import { useRealTimeLocations } from "@/hooks/use-real-time-locations"
import { useDeviceRadiusSettings } from "@/hooks/use-device-radius-settings"
import { createClient } from "@/lib/supabase/client"
import { toast } from "@/hooks/use-toast"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import {
  MapPin,
  LogIn,
  LogOut,
  QrCode,
  RefreshCw,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Laptop,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { LocationCodeDialog } from "@/components/dialogs/location-code-dialog"
import { QRScannerDialog } from "@/components/dialogs/qr-scanner-dialog"
import { FlashMessage } from "@/components/notifications/flash-message"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Label } from "@/components/ui/label"
import { ToastAction } from "@/components/ui/toast"
import { clearAttendanceCache, shouldClearCache, setCachedDate } from "@/lib/utils/attendance-cache"
import { cn } from "@/lib/utils"
import { requiresLatenessReason, requiresEarlyCheckoutReason, isExemptFromAttendanceReasons, canCheckInAtTime, canCheckOutAtTime, canAutoCheckoutOutOfRange, getCheckInDeadline, getCheckOutDeadline, isSecurityDept, isOperationalDept, isTransportDept, isOvernightShiftDept } from "@/lib/attendance-utils"
import { validateAttendanceReason, countMeaningfulWords, hasExcessiveConsecutiveWhitespace, hasRepeatedConsecutiveCharacters } from "@/lib/meaningful-text"
import { DeviceActivityHistory } from "@/components/attendance/device-activity-history"
import { ActiveSessionTimer } from "@/components/attendance/active-session-timer"
import {
  getPasswordEnforcementMessage,
  isPasswordChangeRequired,
} from "@/lib/security"
import { DEFAULT_RUNTIME_FLAGS, type RuntimeFlags } from "@/lib/runtime-flags"
import { clearLocationCache as clearFastLocationCache } from "@/lib/geolocation-fast"
import { ANNIVERSARY_CHECK_IN_EVENT } from "@/lib/anniversary"

const DEVICE_SHARING_WARNING_STORAGE_KEY = "qcc_pending_device_sharing_warning"

function notifyAnniversaryCheckIn() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ANNIVERSARY_CHECK_IN_EVENT))
  }
}

interface GeofenceLocation {
  id: string
  name: string
  address?: string
  latitude: number
  longitude: number
  radius_meters: number
}

interface UserProfile {
  id: string
  first_name: string
  last_name: string
  employee_id: string
  position: string
  role?: string
  assigned_location_id?: string
  departments?: {
    name: string
    code: string
  }
}

interface AssignedLocationInfo {
  location: GeofenceLocation
  distance?: number
  isAtAssignedLocation: boolean
  name: string // Added for convenience
  check_in_start_time?: string | null
  check_out_end_time?: string | null
}

interface AttendanceRecorderProps {
  todayAttendance?: {
    id: string
    check_in_time: string
    check_out_time?: string
    work_hours?: number
    check_in_location_name?: string
    check_out_location_name?: string
    is_remote_location?: boolean
    different_checkout_location?: boolean
  } | null
  geoSettings?: GeoSettings
  canCheckIn?: boolean
  canCheckOut?: boolean
  previewRangeResolved?: boolean
  previewInRange?: boolean | null
  className?: string
  userLeaveStatus?: "active" | "pending" | "rejected" | null
}

// Placeholder for WindowsCapabilities, assuming it's defined elsewhere or inferred
type WindowsCapabilities = ReturnType<typeof detectWindowsLocationCapabilities>

const REFRESH_PAUSE_DURATION = 50000 // 50 seconds instead of 120000 (2 minutes)
  const MINIMUM_OFF_PREMISES_CHECKOUT_HOURS = 8

function isOffPremisesFallbackError(message: string) {
  const normalized = String(message || "").toLowerCase()
  return (
    normalized.includes("within") ||
    normalized.includes("location") ||
    normalized.includes("range") ||
    normalized.includes("outside") ||
    normalized.includes("geofence") ||
    normalized.includes("gps")
  )
}

// Helper function to get ordinal suffix for numbers (1st, 2nd, 3rd, etc.)
function getOrdinalSuffix(num: number): string {
  const j = num % 10
  const k = num % 100
  if (j === 1 && k !== 11) {
    return "st"
  }
  if (j === 2 && k !== 12) {
    return "nd"
  }
  if (j === 3 && k !== 13) {
    return "rd"
  }
  return "th"
}

export function AttendanceRecorder({
  todayAttendance: initialTodayAttendance,
  geoSettings,
  canCheckIn: initialCanCheckIn,
  canCheckOut: initialCanCheckOut,
  previewRangeResolved = false,
  previewInRange = null,
  className,
  userLeaveStatus,
}: AttendanceRecorderProps) {
  const router = useRouter()
  const [isCheckingIn, setIsCheckingIn] = useState(false)
  const [checkingMessage, setCheckingMessage] = useState("")
  const [runtimeFlags, setRuntimeFlags] = useState<RuntimeFlags>(DEFAULT_RUNTIME_FLAGS)

  const [isLoading, setIsLoading] = useState(false)
  const [userLocation, setUserLocation] = useState<LocationData | null>(null)
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null)
  const [assignedLocationInfo, setAssignedLocationInfo] = useState<AssignedLocationInfo | null>(null)
  const {
    locations: realTimeLocations, // Renamed from `locations` to avoid conflict with propLocations
    loading: locationsLoading,
    error: locationsError,
    isConnected,
  } = useRealTimeLocations()
  const { settings: deviceRadiusSettings, loading: deviceRadiusLoading } = useDeviceRadiusSettings()
  const [proximitySettings, setProximitySettings] = useState<ProximitySettings>({
    checkInProximityRange: 50,
    defaultRadius: 20,
    requireHighAccuracy: true,
    allowManualOverride: false,
  })
  const isAdministrator = ["admin", "administrator"].includes(
    String(userProfile?.role || "").trim().toLowerCase().replace(/[\s-]+/g, "_")
  )

  const [locationValidation, setLocationValidation] = useState<{
    canCheckIn: boolean
    canCheckOut?: boolean
    nearestLocation?: GeofenceLocation
    distance?: number
    message: string
    accuracyWarning?: string
    criticalAccuracyIssue?: boolean
    allLocations?: { location: GeofenceLocation; distance: number }[]
    availableLocations?: { location: GeofenceLocation; distance: number }[]
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [showSuccessDialog, setShowSuccessDialog] = useState(false)
  const [successDialogMessage, setSuccessDialogMessage] = useState("")
  const [showQRScanner, setShowQRScanner] = useState(false)
  const [qrScanMode, setQrScanMode] = useState<"checkin" | "checkout">("checkin")
  const [locationPermissionStatus, setLocationPermissionStatus] = useState<{
    granted: boolean | null
    message: string
  }>({ granted: null, message: "" })
  const [showLocationHelp, setShowLocationHelp] = useState(false)
  const [windowsCapabilities, setWindowsCapabilities] = useState<ReturnType<
    typeof detectWindowsLocationCapabilities
  > | null>(null)
  const [currentDate, setCurrentDate] = useState(new Date().toISOString().split("T")[0])
  const [showEarlyCheckoutDialog, setShowEarlyCheckoutDialog] = useState(false)
  const [earlyCheckoutReason, setEarlyCheckoutReason] = useState("")
  const [earlyCheckoutProvedBy, setEarlyCheckoutProvedBy] = useState("")
  const [loginIssueRecoveryCheckout, setLoginIssueRecoveryCheckout] = useState(false)
  const [earlyCheckoutReasonRequired, setEarlyCheckoutReasonRequired] = useState(true)
  // "early" = before standard end time, "out_of_location" = server rejected checkout needing a location reason
  const [checkoutReasonContext, setCheckoutReasonContext] = useState<"early" | "out_of_location">("early")
  const [pendingCheckoutData, setPendingCheckoutData] = useState<{
    location: LocationData | null
    nearestLocation: any
  } | null>(null)
  const [showLatenessDialog, setShowLatenessDialog] = useState(false)
  const [latenessReason, setLatenessReason] = useState("")
  const [latenessProvedBy, setLatenessProvedBy] = useState("")
  const [showOffPremisesReasonDialog, setShowOffPremisesReasonDialog] = useState(false)
  const [offPremisesReason, setOffPremisesReason] = useState("")
  const [pendingOffPremisesLocation, setPendingOffPremisesLocation] = useState<LocationData | null>(null)
  const [hasPendingOffPremisesRequest, setHasPendingOffPremisesRequest] = useState(false)
  const [overnightOpenAttendance, setOvernightOpenAttendance] = useState<any | null>(null)
  const [overnightAttendanceConfirmed, setOvernightAttendanceConfirmed] = useState(false)
  // Tracks whether the overnight open-session lookup has finished. Auto check-in MUST wait
  // for this to resolve — otherwise it can race ahead and create a duplicate check-in while
  // an overnight (security/transport) session is still open from a previous day.
  const [overnightCheckLoading, setOvernightCheckLoading] = useState(false)
  // 'checkin' | 'checkout' - reused by the off-premises reason dialog
  // off-premises request mode is no longer needed; only check-in requests are supported

  // Off-premises CHECKOUT state (separate from check-in off-premises flow)
  const [showOffPremisesCheckoutDialog, setShowOffPremisesCheckoutDialog] = useState(false)
  const [offPremisesCheckoutReason, setOffPremisesCheckoutReason] = useState("")
  const [pendingOffPremisesCheckoutData, setPendingOffPremisesCheckoutData] = useState<{ location: any; nearestLocation: any } | null>(null)
  // Track when user went off-grid (out of all registered locations after check-in)
  const [offGridSince, setOffGridSince] = useState<Date | null>(null)
    // true = direct checkout (5h+), false = send approval request
    const [pendingOffPremisesIsDirectCheckout, setPendingOffPremisesIsDirectCheckout] = useState(false)

  const [pendingCheckInData, setPendingCheckInData] = useState<{
    location: LocationData | null
    nearestLocation: any
    qrCodeUsed: boolean
    qrTimestamp: string | null
  } | null>(null)
  const [showCodeEntry, setShowCodeEntry] = useState(false)
  const [showScanner, setShowScanner] = useState(false)
  const [isProcessing, setIsProcessing] = useState(false)
  const [showLocationCodeDialog, setShowLocationCodeDialog] = useState(false) // Added

  const [showSuccessPopup, setShowSuccessPopup] = useState(false)
  const [successMessage, setSuccessMessage] = useState("")
  const [showAnnualLeavePrompt, setShowAnnualLeavePrompt] = useState(false)

  const [detectedLocationName, setDetectedLocationName] = useState<string | null>(null)

  const [locationPermissionStatusSimplified, setLocationPermissionStatusSimplified] = useState<{
    granted: boolean
    message: string
  }>({
    granted: false,
    message: "Click 'Get Current Location' to enable GPS-based attendance",
  })

  const [recentCheckIn, setRecentCheckIn] = useState(false)
  const [recentCheckOut, setRecentCheckOut] = useState(false)
  const [localTodayAttendance, setLocalTodayAttendance] = useState(initialTodayAttendance)
  const [attendanceStateResolved, setAttendanceStateResolved] = useState(Boolean(initialTodayAttendance))

  const checkoutDisplayLocation = (() => {
    const locationName = localTodayAttendance?.check_out_location_name?.trim()
    if (!locationName) return null
    if (/^off[-‑ ]premises(?: \(reason provided\))?$/i.test(locationName)) return null
    if (/^(unknown location|location)$/i.test(locationName)) return null
    return locationName
  })()
  // Keep a ref always in sync so async closures see the latest value
  useEffect(() => { localTodayAttendanceRef.current = localTodayAttendance }, [localTodayAttendance])
  const [pendingDeviceSharingWarning, setPendingDeviceSharingWarning] = useState<string | null>(null)
  const serverClockRef = useRef<{ baseServerMs: number; basePerfMs: number } | null>(null)
  const [, setSystemClockTick] = useState(0)
  const autoCheckoutAttemptedRef = useRef(false)
  const autoCheckInAttemptedRef = useRef(false)
  const autoTriggeredOffPremisesRef = useRef(false)
  // Stores the latest handleCheckInOutsidePremises so the auto-check-in effect can call it
  const handleCheckInOutsidePremisesRef = useRef<(() => Promise<void>) | null>(null)
  const localTodayAttendanceRef = useRef(initialTodayAttendance)
  const [autoCheckInFailureCount, setAutoCheckInFailureCount] = useState(0)

  const [checkoutTimeReached, setCheckoutTimeReached] = useState(false)
  // remote checkout timer disabled (only normal checkouts allowed)

  const [isCheckInProcessing, setIsCheckInProcessing] = useState(false)
  const [lastCheckInAttempt, setLastCheckInAttempt] = useState<number>(0)
  const [deviceInfo, setDeviceInfo] = useState(() => getDeviceInfo())
  const [timeRestrictionWarning, setTimeRestrictionWarning] = useState<{ type: 'checkin' | 'checkout'; message: string } | null>(null)

  const clearPendingDeviceSharingWarning = useCallback(() => {
    try {
      window.sessionStorage.removeItem(DEVICE_SHARING_WARNING_STORAGE_KEY)
    } catch {
      // Ignore storage failures and continue attendance flow.
    }
    setPendingDeviceSharingWarning(null)
  }, [])

  const loadRuntimeFlags = useCallback(async () => {
    try {
      const response = await fetch("/api/settings/runtime", { cache: "no-store" })
      if (!response.ok) {
        setRuntimeFlags(DEFAULT_RUNTIME_FLAGS)
        return
      }

      const data = (await response.json()) as { flags?: RuntimeFlags }
      setRuntimeFlags(data.flags ?? DEFAULT_RUNTIME_FLAGS)
    } catch {
      setRuntimeFlags(DEFAULT_RUNTIME_FLAGS)
    }
  }, [])

  const getSystemNow = useCallback(() => {
    const clock = serverClockRef.current
    if (!clock) {
      return new Date()
    }

    const elapsedMs = performance.now() - clock.basePerfMs
    return new Date(clock.baseServerMs + elapsedMs)
  }, [])

  useEffect(() => {
    let isCancelled = false

    const syncServerTime = async () => {
      try {
        const response = await fetch("/api/system-time", { cache: "no-store" })
        if (!response.ok) return

        const payload = (await response.json()) as { utcEpochMs?: number }
        if (typeof payload?.utcEpochMs !== "number") return

        serverClockRef.current = {
          baseServerMs: payload.utcEpochMs,
          basePerfMs: performance.now(),
        }

        if (!isCancelled) {
          setSystemClockTick((value) => value + 1)
        }
      } catch {
        // Keep fallback clock and retry on next sync cycle.
      }
    }

    void syncServerTime()

    const tickId = setInterval(() => {
      if (!isCancelled && serverClockRef.current) {
        setSystemClockTick((value) => value + 1)
      }
    }, 1000)

    const syncId = setInterval(() => {
      void syncServerTime()
    }, 60_000)

    return () => {
      isCancelled = true
      clearInterval(tickId)
      clearInterval(syncId)
    }
  }, [])

  useEffect(() => {
    void loadRuntimeFlags()
  }, [loadRuntimeFlags])

  // Never leave a late-arrival prompt visible after attendance has already been recorded.
  useEffect(() => {
    if (localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time) {
      setShowLatenessDialog(false)
      setPendingCheckInData(null)
      setLatenessReason("")
      setLatenessProvedBy("")
    }
  }, [localTodayAttendance?.check_in_time, localTodayAttendance?.check_out_time])

  // Check time restrictions and show warnings
  useEffect(() => {
    const now = getSystemNow()
    const userDept = userProfile?.departments
    const userRole = userProfile?.role

    const canCheckIn = canCheckInAtTime(now, userDept, userRole)
    const attendanceTimeConfig = {
      latenessReasonDeadline: runtimeFlags.latenessReasonDeadline,
      checkoutCutoffTime: runtimeFlags.checkoutCutoffTime,
      exemptPrivilegedRolesFromReason: runtimeFlags.exemptPrivilegedRolesFromReason,
    }
    const canCheckOut = canCheckOutAtTime(now, userDept, userRole, attendanceTimeConfig)

    if (!canCheckIn && !localTodayAttendance?.check_in_time) {
      setTimeRestrictionWarning({
        type: 'checkin',
        message: `Check-in is only allowed before ${getCheckInDeadline()}. Your department does not have exemptions for late check-ins.`
      })
    } else if (!canCheckOut && localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time) {
      setTimeRestrictionWarning({
        type: 'checkout',
        message: `Check-out is only allowed before ${getCheckOutDeadline(attendanceTimeConfig)}. Your department does not have exemptions for late check-outs.`
      })
    } else {
      setTimeRestrictionWarning(null)
    }
  }, [userProfile, localTodayAttendance, getSystemNow])

  // Check if cache should be cleared (new day)
  useEffect(() => {
    if (shouldClearCache()) {
      console.log("[v0] New day detected - clearing attendance cache")
      clearAttendanceCache()

      // Reset local state
      setLocalTodayAttendance(null)
      setRecentCheckIn(false)
      setRecentCheckOut(false)

      // Fetch fresh data
      fetchTodayAttendance()
      // fetchLeaveStatus() // Fetch leave status again on new day

      // Update cached date
      const today = getSystemNow().toISOString().split("T")[0]
      setCachedDate(today)
    }
  }, [getSystemNow]) // Run once on component mount

  useEffect(() => {
    const checkDateChange = setInterval(() => {
      if (shouldClearCache()) {
        console.log("[v0] Date changed while app is active - clearing cache")
        clearAttendanceCache()

        // Reset local state
        setLocalTodayAttendance(null)
        setRecentCheckIn(false)
        setRecentCheckOut(false)

        // Fetch fresh data
        fetchTodayAttendance()
        // fetchLeaveStatus() // Fetch leave status again on date change

        // Update cached date
        const today = getSystemNow().toISOString().split("T")[0]
        setCachedDate(today)
      }
    }, 60000) // Check every minute

    return () => clearInterval(checkDateChange)
  }, [getSystemNow])

  const [flashMessage, setFlashMessage] = useState<{
    message: string
    type: "success" | "error" | "info" | "warning"
      actions?: Array<{ label: string; onClick: () => void; variant?: "default" | "outline" | "destructive" | "secondary" }>
    } | null>(null)

  const [refreshTimer, setRefreshTimer] = useState<number | null>(null)

  const [minutesUntilCheckout, setMinutesUntilCheckout] = useState<number | null>(null)

  const fetchTodayAttendance = async () => {
    try {
      const supabase = createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()

      if (!user) return

      const today = getSystemNow().toISOString().split("T")[0]

      const { data, error } = await supabase
        .from("attendance_records")
        .select("*")
        .eq("user_id", user.id)
        .gte("check_in_time", `${today}T00:00:00`)
        .lte("check_in_time", `${today}T23:59:59`)
        .order("check_in_time", { ascending: false })
        .limit(1)
        .maybeSingle()

      if (error) {
        console.error("[v0] Error fetching today's attendance:", error)
        return
      }

      if (data) {
        setLocalTodayAttendance(data)
      } else {
        setLocalTodayAttendance(null)
      }
    } catch (error) {
      console.error("[v0] Error in fetchTodayAttendance:", error)
    }
  }

  const promptAnnualLeaveAfterCheckIn = async () => {
    try {
      const response = await fetch("/api/leave/compliance/check")
      if (!response.ok) return
      const compliance = await response.json()
      const leaveCompliance = compliance.compliance
      const hasSubmittedAnnualLeave = leaveCompliance?.hasSubmitted === true || Boolean(leaveCompliance?.submissionStatus)
      const isEligibleForReminder = leaveCompliance?.isAnnualLeaveReminder === true && !hasSubmittedAnnualLeave && leaveCompliance?.isLocked !== true

      if (isEligibleForReminder) {
        setShowAnnualLeavePrompt(true)
      }
    } catch (error) {
      console.warn("[v0] Could not load annual leave prompt after check-in:", error)
    }
  }

  const handleManualCheckInSuccess = async () => {
    setAutoCheckInFailureCount(0)
    setShowLocationCodeDialog(false)
    await fetchTodayAttendance()
    notifyAnniversaryCheckIn()
    setFlashMessage({
      message: "Manual check-in recorded successfully.",
      type: "success",
    })
  }



  useEffect(() => {
    // Overnight/at-post staff must be checked for any open session, including a
    // prior-day session, before a new check-in is allowed.
    // BEFORE auto check-in is allowed to run. Without this, a staff member still genuinely
    // at post can get auto-checked-in again the next day, creating a duplicate open session.
    if (!userProfile || !isOvernightShiftDept(userProfile.departments)) {
      setOvernightCheckLoading(false)
      return
    }

    let active = true
    setOvernightCheckLoading(true)
    const loadOvernightAttendance = async () => {
      const supabase = createClient()
      const { data, error } = await supabase
        .from("attendance_records")
        .select("id, check_in_time, check_out_time, check_in_location_name")
        .eq("user_id", userProfile.id)
        .is("check_out_time", null)
        .order("check_in_time", { ascending: false })
        .limit(1)
        .maybeSingle()

      if (active) {
        const openRecord = data
        // Any open record blocks a new check-in until the previous session is closed.
        if (!error) setOvernightOpenAttendance(openRecord || null)
        setOvernightCheckLoading(false)
      }
    }

    void loadOvernightAttendance()
    return () => {
      active = false
    }
  }, [userProfile])

  // SMART LEAVE HANDLING: query leave_plan_requests directly because
  // user_profiles.leave_status is not reliably updated on HR approval.
  const [isOnLeave, setIsOnLeave] = useState(false)
  useEffect(() => {
    let active = true
    const checkActiveLeave = async () => {
      try {
        const supabase = createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) return
        const today = new Date().toISOString().split('T')[0]
        const { data } = await supabase
          .from('leave_plan_requests')
          .select('id')
          .eq('user_id', user.id)
          .in('status', ['hr_approved', 'on_leave'])
          .lte('adjusted_start_date', today)
          .gte('adjusted_end_date', today)
          .limit(1)
        if (active) setIsOnLeave(!!(data && data.length > 0))
      } catch {
        // Silently fail — default is not-on-leave so check-in isn't incorrectly blocked
      }
    }
    void checkActiveLeave()
    return () => { active = false }
  }, [])
  
  // Default canCheckIn to true if not explicitly set, allowing staff to check in any time after midnight
  // MUST also verify user is within proximity range (matches checkout validation logic)
  // Out-of-range users must use the off-premises flow regardless of role/department.
  const canCheckInButton =
    (initialCanCheckIn ?? true) &&
    !recentCheckIn &&
    !localTodayAttendance?.check_in_time &&
    !isOnLeave &&
    (locationValidation?.canCheckIn === true ||
      (locationValidation === null && previewRangeResolved && previewInRange === true))
  const effectiveCanCheckIn =
    locationValidation?.canCheckIn ??
    (previewRangeResolved && typeof previewInRange === "boolean" ? previewInRange : undefined)
  // On first load, keep both check-in choices visible until range state is resolved.
  const isResolvingCheckInRange = typeof effectiveCanCheckIn !== "boolean"
  const showRegularCheckInButton = isResolvingCheckInRange || effectiveCanCheckIn === true
  const showOffPremisesCheckInButton = isResolvingCheckInRange || effectiveCanCheckIn === false
  const manualCheckInFallbackEnabled =
    !localTodayAttendance?.check_in_time && autoCheckInFailureCount > 0 && effectiveCanCheckIn !== false
  
  const workedHoursForCheckoutPolicy = localTodayAttendance?.check_in_time
    ? (getSystemNow().getTime() - new Date(localTodayAttendance.check_in_time).getTime()) / (1000 * 60 * 60)
    : 0
  const nowMinutesForCheckoutPolicy = getSystemNow().getHours() * 60 + getSystemNow().getMinutes()
  const checkoutPolicyBypass = workedHoursForCheckoutPolicy >= 7 || nowMinutesForCheckoutPolicy >= 17 * 60 + 30

  // Keep checkout CTA available once staff is checked in; the handler will decide
  // whether it is direct checkout or off-premises request based on live policy.
  const canCheckOutButton =
    (initialCanCheckOut ?? true) &&
    !recentCheckOut &&
    !!localTodayAttendance?.check_in_time &&
    !localTodayAttendance?.check_out_time &&
    !isOnLeave

  // [DEBUG] Log checkout button state for real device monitoring
  if (localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time) {
    console.log("[v0] CHECKOUT_BUTTON_STATE", {
      enabled: canCheckOutButton,
      checkoutTimeReached,
      onOfficialDutyOutside: localTodayAttendance?.on_official_duty_outside_premises,
      locationCanCheckOut: locationValidation?.canCheckOut,
      device: deviceInfo?.type,
      timestamp: new Date().toISOString(),
    })
  }

  const handleQRScanSuccess = async (qrData: QRCodeData) => {
    console.log("[v0] QR scan successful, mode:", qrScanMode)
    setShowQRScanner(false)

    if (qrScanMode === "checkin") {
      await handleQRCheckIn(qrData)
    } else {
      await handleQRCheckOut(qrData)
    }
  }

  const handleQRCheckIn = async (qrData: QRCodeData) => {
    setIsLoading(true)
    setError(null)
    setSuccess(null)

    try {
      console.log("[v0] Processing QR check-in with data:", qrData)

      const response = await fetch("/api/attendance/qr-checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          location_id: qrData.locationId,
          qr_timestamp: qrData.timestamp,
          userLatitude: qrData.userLatitude,
          userLongitude: qrData.userLongitude,
          device_info: getDeviceInfo(),
        }),
      })

      const result = await response.json()
      console.log("[v0] QR check-in API response:", result)

      if (!response.ok) {
        const errorMsg = result.message || result.error || "Failed to check in with QR code"
        throw new Error(errorMsg)
      }

      setSuccess("✓ Checked in successfully with QR code!")
      notifyAnniversaryCheckIn()
      console.log("[v0] QR check-in successful")

      // mutate() // Assuming mutate is a function from SWR or similar, not defined here, so commented out.

      // Show success popup
      setTimeout(() => {
        setSuccess(null)
      }, 5000)
    } catch (error: any) {
      console.error("[v0] QR check-in error:", error)
      const errorMessage = error?.message || "Failed to check in with QR code"
      setError(errorMessage)

      toast({
        title: "Check-in Failed",
        description: errorMessage,
        variant: "destructive",
        duration: 8000,
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleQRCheckOut = async (qrData: QRCodeData) => {
    setIsLoading(true)
    setError(null)
    setSuccess(null)

    try {
      console.log("[v0] Processing QR check-out with data:", qrData)

      const response = await fetch("/api/attendance/qr-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          location_id: qrData.locationId,
          qr_timestamp: qrData.timestamp,
          userLatitude: qrData.userLatitude,
          userLongitude: qrData.userLongitude,
          device_info: getDeviceInfo(),
        }),
      })

      const result = await response.json()
      console.log("[v0] QR check-out API response:", result)

      if (!response.ok) {
        const errorMsg = result.message || result.error || "Failed to check out with QR code"
        throw new Error(errorMsg)
      }

      clearAttendanceCache()
      clearGeolocationCache()
      clearFastLocationCache()
      setUserLocation(null)
      setLocationValidation(null)
      setSuccess("✓ Checked out successfully with QR code!")
      console.log("[v0] QR check-out successful")

      // mutate() // Assuming mutate is a function from SWR or similar, not defined here, so commented out.

      // Show success popup
      setTimeout(() => {
        setSuccess(null)
      }, 5000)
    } catch (error: any) {
      console.error("[v0] QR check-out error:", error)
      const errorMessage = error?.message || "Failed to check out with QR code"
      void logAttendanceFailure({
        attemptType: "qr_checkout",
        failureMessage: errorMessage,
        latitude: qrData?.userLatitude ?? null,
        longitude: qrData?.userLongitude ?? null,
        accuracy: null,
      })
      setError(errorMessage)

      toast({
        title: "Check-out Failed",
        description: errorMessage,
        variant: "destructive",
        duration: 8000,
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleUseQRCode = (mode: "checkin" | "checkout") => {
    // Redirect to QR Events page with mode parameter
    window.location.href = `/dashboard/qr-events?mode=${mode}`
  }

  useEffect(() => {
    fetchUserProfile()
    loadProximitySettings()
    void fetchTodayAttendance().finally(() => setAttendanceStateResolved(true))
    const capabilities = detectWindowsLocationCapabilities()
    setWindowsCapabilities(capabilities)
    console.log("[v0] Windows location capabilities detected:", capabilities)

    // Initialize device info
    setDeviceInfo(getDeviceInfo())

    const autoLoadLocation = async () => {
      const shouldSilentlyLoadLocation = Boolean(
        initialTodayAttendance?.check_in_time && !initialTodayAttendance?.check_out_time,
      )

      if (!shouldSilentlyLoadLocation) {
        console.log("[v0] Skipping automatic GPS load until attendance action is needed")
        return
      }

      try {
        console.log("[v0] Silently loading location for active attendance session...")
        const { location } = await safeGetCurrentLocation(true)
        if (location) {
          setUserLocation(location)
          setLocationPermissionStatus({ granted: true, message: "Location access granted" })
          console.log("[v0] Silent location load succeeded:", location)
        }
      } catch (error) {
        console.log("[v0] Silent location load skipped; user can use QR or refresh manually:", error)
      }
    }

    autoLoadLocation()
  }, [])

  useEffect(() => {
    if (userLocation?.latitude && userLocation?.longitude) {
      reverseGeocode(userLocation.latitude, userLocation.longitude)
        .then((name) => {
          console.log("[v0] Detected location name:", name)
          setDetectedLocationName(name)
        })
        .catch((err) => console.error("[v0] Failed to get location name:", err))
    }
  }, [userLocation])

  useEffect(() => {
    loadProximitySettings()
  }, [])

  useEffect(() => {
    const checkDateChange = () => {
      const newDate = getSystemNow().toISOString().split("T")[0]
      if (newDate !== currentDate) {
        console.log("[v0] Date changed from", currentDate, "to", newDate)
        setCurrentDate(newDate)
        window.location.reload()
      }
    }

    const interval = setInterval(checkDateChange, 60000)

    return () => clearInterval(interval)
  }, [currentDate, getSystemNow])

  useEffect(() => {
    if (localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time) {
      const checkInTime = new Date(localTodayAttendance.check_in_time)
      const now = getSystemNow()
      const hoursSinceCheckIn = (now.getTime() - checkInTime.getTime()) / (1000 * 60 * 60)

      if (hoursSinceCheckIn < MINIMUM_OFF_PREMISES_CHECKOUT_HOURS) {
        const minutesLeft = Math.ceil((MINIMUM_OFF_PREMISES_CHECKOUT_HOURS - hoursSinceCheckIn) * 60)
        setMinutesUntilCheckout(minutesLeft)

        const interval = setInterval(() => {
          const now2 = getSystemNow()
          const hours2 = (now2.getTime() - checkInTime.getTime()) / (1000 * 60 * 60)
          if (hours2 >= MINIMUM_OFF_PREMISES_CHECKOUT_HOURS) {
            setMinutesUntilCheckout(null)
            setCheckoutTimeReached(true)
            clearInterval(interval)
          } else {
            setMinutesUntilCheckout(Math.ceil((MINIMUM_OFF_PREMISES_CHECKOUT_HOURS - hours2) * 60))
          }
        }, 60000)

        return () => clearInterval(interval)
      } else {
        setMinutesUntilCheckout(null)
        setCheckoutTimeReached(true)
      }
      // previously there was off-premises checkout timer logic here, but remote
      // checkouts are disabled so we no longer track it.
    } else {
      setMinutesUntilCheckout(null)
      setCheckoutTimeReached(false)
    }
  }, [localTodayAttendance?.check_in_time, localTodayAttendance?.check_out_time, getSystemNow])

  useEffect(() => {
    const checkCheckoutTime = () => {
      if (localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time) {
        const checkInTime = new Date(localTodayAttendance.check_in_time)
        const now = getSystemNow()
        const hoursSinceCheckIn = (now.getTime() - checkInTime.getTime()) / (1000 * 60 * 60)
        setCheckoutTimeReached(hoursSinceCheckIn >= MINIMUM_OFF_PREMISES_CHECKOUT_HOURS)
      } else {
        setCheckoutTimeReached(false)
      }
    }

    checkCheckoutTime()
    const interval = setInterval(checkCheckoutTime, 60000)
    return () => clearInterval(interval)
  }, [localTodayAttendance, getSystemNow])

  useEffect(() => {
    const hasActiveSession = !!localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time
    if (!hasActiveSession) {
      setOffGridSince(null)
      return
    }

    if (!locationValidation?.canCheckOut) {
      setOffGridSince((prev) => prev ?? getSystemNow())
      return
    }

    setOffGridSince(null)
  }, [locationValidation?.canCheckOut, localTodayAttendance?.check_in_time, localTodayAttendance?.check_out_time, getSystemNow])

  useEffect(() => {
    const clearLocationState = async () => {
      clearGeolocationCache()
      clearFastLocationCache()
      setDetectedLocationName(null)
      setUserLocation(null)

      try {
        const { location } = await safeGetCurrentLocation(false)
        if (location) {
          setUserLocation(location)
          setLocationPermissionStatus({ granted: true, message: "Location refreshed automatically" })
          setLocationPermissionStatusSimplified({ granted: true, message: "Location refreshed automatically" })
        }
      } catch (error) {
        console.warn("[v0] Automatic 30-minute location refresh failed:", error)
      }
    }

    const interval = setInterval(() => {
      void clearLocationState()
    }, 30 * 60 * 1000)

    return () => clearInterval(interval)
  }, [])

  const loadProximitySettings = async () => {
    try {
      const response = await fetch("/api/settings")
      if (response.ok) {
        const data = await response.json()
        if (data.systemSettings?.geo_settings) {
          const geoSettings = data.systemSettings.geo_settings
          setProximitySettings({
            checkInProximityRange: Number.parseInt(geoSettings.checkInProximityRange) || 50,
            defaultRadius: Number.parseInt(geoSettings.defaultRadius) || 20,
            requireHighAccuracy: geoSettings.requireHighAccuracy ?? true,
            allowManualOverride: geoSettings.allowManualOverride ?? false,
          })
          console.log("[v0] Loaded proximity settings:", {
            checkInProximityRange: Number.parseInt(geoSettings.checkInProximityRange) || 50,
            defaultRadius: Number.parseInt(geoSettings.defaultRadius) || 20,
          })
        }
      }
    } catch (error) {
      console.error("[v0] Failed to load proximity settings:", error)
    }
  }

  useEffect(() => {
    if (
      userLocation?.latitude &&
      userLocation?.longitude &&
      realTimeLocations &&
      realTimeLocations.length > 0 &&
      userProfile?.assigned_location_id
    ) {
      const assignedLocation = realTimeLocations.find((loc) => loc.id === userProfile.assigned_location_id)
      if (assignedLocation) {
        const distance = calculateDistance(
          userLocation.latitude,
          userLocation.longitude,
          assignedLocation.latitude,
          assignedLocation.longitude,
        )
        const isAtAssignedLocation = distance <= assignedLocation.radius_meters

        setAssignedLocationInfo({
          location: assignedLocation,
          distance: Math.round(distance),
          isAtAssignedLocation,
          name: assignedLocation.name,
          check_in_start_time: assignedLocation.check_in_start_time,
          check_out_end_time: assignedLocation.check_out_end_time,
        })

        console.log("[v0] Assigned location info:", {
          name: assignedLocation.name,
          distance: Math.round(distance),
          isAtAssignedLocation,
          radius: assignedLocation.radius_meters,
        })
      }
    }
  }, [userLocation, realTimeLocations, userProfile])

  useEffect(() => {
    if (userLocation && realTimeLocations && realTimeLocations.length > 0) {
      console.log(
        "[v0] All available locations:",
        realTimeLocations.map((l) => ({
          name: l.name,
          address: l.address,
          lat: l.latitude,
          lng: l.longitude,
          radius: l.radius_meters,
        })),
      )

      console.log("[v0] User location:", {
        lat: userLocation.latitude,
        lng: userLocation.longitude,
        accuracy: userLocation.accuracy,
      })

      const locationDistances = realTimeLocations
        .map((location) => {
          const distance = calculateDistance(
            userLocation.latitude,
            userLocation.longitude,
            location.latitude,
            location.longitude,
          )
          return {
            location,
            distance: Math.round(distance),
          }
        })
        .sort((a, b) => a.distance - b.distance)

      console.log("[v0] Distance to each location:", locationDistances)

      // Get device-specific radius from settings based on device type
      const deviceInfo = getDeviceInfo()
      let checkInRadius: number | undefined
      let checkOutRadius: number | undefined
      
      if (deviceRadiusSettings) {
        if (deviceInfo.device_type === "mobile") {
          checkInRadius = deviceRadiusSettings.mobile.checkIn
          checkOutRadius = deviceRadiusSettings.mobile.checkOut
        } else if (deviceInfo.device_type === "tablet") {
          checkInRadius = deviceRadiusSettings.tablet.checkIn
          checkOutRadius = deviceRadiusSettings.tablet.checkOut
        } else if (deviceInfo.device_type === "laptop") {
          checkInRadius = deviceRadiusSettings.laptop.checkIn
          checkOutRadius = deviceRadiusSettings.laptop.checkOut
        } else if (deviceInfo.device_type === "desktop") {
          checkInRadius = deviceRadiusSettings.desktop.checkIn
          checkOutRadius = deviceRadiusSettings.desktop.checkOut
        }
      }

      console.log("[v0] Using device radius:", { checkInRadius, checkOutRadius, deviceType: deviceInfo.device_type })

      const validation = validateAttendanceLocation(userLocation, realTimeLocations, proximitySettings, checkInRadius)
      const checkoutValidation = validateCheckoutLocation(userLocation, realTimeLocations, checkOutRadius)

      console.log("[v0] Location validation result:", validation)
      console.log("[v0] Check-out validation result:", checkoutValidation)
      console.log(
        "[v0] Locations data:",
        realTimeLocations.map((l) => ({ name: l.name, radius: l.radius_meters })),
      )
      console.log("[v0] Validation message:", validation.message)
      console.log("[v0] Can check in:", validation.canCheckIn)
      console.log("[v0] Can check out:", checkoutValidation.canCheckOut)
      console.log("[v0] Distance:", validation.distance)
      console.log("[v0] Nearest location being checked:", validation.nearestLocation?.name)
      console.log("[v0] Using checkout proximity range:", checkOutRadius)

      const criticalAccuracyIssue =
        userLocation.accuracy > 1000 || (windowsCapabilities?.isWindows && userLocation.accuracy > 100)
      let accuracyWarning = ""
      if (criticalAccuracyIssue) {
        accuracyWarning = `Your current GPS accuracy (${userLocation.accuracy.toFixed(0)}m) is critically low. For accurate attendance, please use the QR code option or ensure you are in an open area with clear sky view.`
      } else if (userLocation.accuracy > 100) {
        accuracyWarning = `Your current GPS accuracy (${userLocation.accuracy.toFixed(0)}m) is moderate. For best results, ensure you have a clear view of the sky or move closer to your assigned location.`
      }

      setLocationValidation({
        ...validation,
        canCheckIn: validation.canCheckIn,
        canCheckOut: checkoutValidation.canCheckOut,
        allLocations: locationDistances,
        criticalAccuracyIssue,
        accuracyWarning,
      })
    }
  }, [userLocation, realTimeLocations, proximitySettings, windowsCapabilities, deviceRadiusSettings, userProfile])

  const fetchUserProfile = async () => {
    try {
      console.log("[v0] Fetching user profile...")
      const supabase = createClient()

      try {
        const {
          data: { user },
        } = await supabase.auth.getUser()

        if (!user) {
          console.log("[v0] No authenticated user found")
          return
        }

        const { data: profileData, error } = await supabase
          .from("user_profiles")
          .select(`
            id,
            first_name,
            last_name,
            employee_id,
            position,
            role,
            assigned_location_id,
            password_changed_at,
            departments (
              name,
              code
            )
          `)
          .eq("id", user.id)
          .single()

        if (error) {
          console.error("[v0] Failed to fetch user profile:", error)
          return
        }

        setUserProfile(profileData)
        console.log("[v0] User profile loaded:", {
          name: `${profileData.first_name} ${profileData.last_name}`,
          employee_id: profileData.employee_id,
          position: profileData.position,
          role: profileData.role,
          assigned_location_id: profileData.assigned_location_id,
          department: profileData.departments?.name,
          password_changed_at: profileData.password_changed_at,
        })

        const mustChangePassword =
          runtimeFlags.passwordEnforcementEnabled &&
          (Boolean(user.user_metadata?.force_password_change) || isPasswordChangeRequired(profileData.password_changed_at))

        if (mustChangePassword) {
          console.log("[v0] Monthly password change required, redirecting to profile")
          toast({
            title: "Password Change Required",
            description: getPasswordEnforcementMessage(),
            variant: "destructive",
          })
          router.push("/dashboard/profile?forceChange=true&reason=monthly")
          return
        }
      } catch (authError) {
        console.error("[v0] Supabase auth error:", authError)
        if (!window.location.hostname.includes("vusercontent.net")) {
          setError("Authentication error. Please refresh the page.")
        }
      }
      // After loading profile, check for any pending off-premises requests for today
      try {
        const supabase2 = createClient()
        const {
          data: { user: currentUser },
        } = await supabase2.auth.getUser()
        if (currentUser?.id) {
          const today = getSystemNow().toISOString().split("T")[0]
          const { data: pendingReq, error: pendingErr } = await supabase2
            .from("pending_offpremises_checkins")
            .select("*")
            .eq("user_id", currentUser.id)
            .gte("created_at", `${today}T00:00:00`)
            .lte("created_at", `${today}T23:59:59`)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle()

          if (pendingErr) {
            console.warn("[v0] Could not check pending off-premises request:", pendingErr)
          } else if (pendingReq) {
            // Determine if the request is still awaiting approval. Be defensive about schema.
            const isPending = (pendingReq.status && String(pendingReq.status).toLowerCase() === "pending") || (!pendingReq.approved_at && !pendingReq.rejected_at)
            setHasPendingOffPremisesRequest(Boolean(isPending))
            console.log("[v0] Pending off-premises request for today:", Boolean(isPending))
          } else {
            setHasPendingOffPremisesRequest(false)
          }
        }
      } catch (err) {
        console.warn("[v0] Error checking pending off-premises request:", err)
      }
    } catch (error) {
      console.error("[v0] Error fetching user profile:", error)
      if (!window.location.hostname.includes("vusercontent.net")) {
        setError("Failed to load user profile. Please refresh the page.")
      }
    }
  }

  const getCurrentLocationData = async () => {
    setIsLoading(true)
    setError(null)

    try {
      const capabilities = detectWindowsLocationCapabilities()
      console.log("[v0] Browser:", capabilities.browserName)

      const useSampling = capabilities.browserName === "Opera" || capabilities.hasKnownIssues

      console.log(`[v0] Using ${useSampling ? "multi-sample" : "single"} GPS reading...`)
      const location = useSampling ? await getAveragedLocation(3) : await getCurrentLocation()

      setUserLocation(location)

      setLocationPermissionStatus({ granted: true, message: "Location access granted" })
      setLocationPermissionStatusSimplified({ granted: true, message: "Location access granted" })
      return location
    } catch (error) {
      console.warn("[v0] Failed to get location:", error)
      const errorMessage =
        error instanceof Error ? error.message : "Unable to access location. Please enable GPS or use QR code option."
      setError(errorMessage)
      setLocationPermissionStatus({
        granted: false,
        message: errorMessage,
      })
      setLocationPermissionStatusSimplified({
        granted: false,
        message: errorMessage,
      })

      // Show contextual help UI
      setShowLocationHelp(true)

      // If this is a timeout / Windows Location Services failure, nudge the user to use QR code
      try {
        const lowered = (errorMessage || "").toString().toLowerCase()
        if (lowered.includes("timed out") || lowered.includes("windows location services")) {
          toast({
            title: "GPS timed out",
            description: "Use the QR code option for instant check-in/check-out or try GPS again.",
            variant: "default",
            action: (
              <ToastAction altText="Open QR scanner" onClick={() => setShowQRScanner(true)}>Open QR scanner</ToastAction>
            ),
            duration: 12000,
          })
        }
      } catch (toastErr) {
        console.error('[v0] Failed to show QR suggestion toast:', toastErr)
      }

      return null
    } finally {
      setIsLoading(false)
    }
  }

  const inferFailureReason = (message: string) => {
    const lowered = (message || "").toLowerCase()
    if (lowered.includes("within") && lowered.includes("location")) return "out_of_range"
    if (lowered.includes("could not retrieve current location") || lowered.includes("gps")) return "location_unavailable"
    if (lowered.includes("unauthorized") || lowered.includes("session expired")) return "auth_error"
    if (lowered.includes("already checked in") || lowered.includes("duplicate")) return "duplicate_attempt"
    if (lowered.includes("pending")) return "pending_request_exists"
    if (lowered.includes("time") || lowered.includes("deadline")) return "time_restriction"
    return "unknown"
  }

  const logAttendanceFailure = async (params: {
    attemptType:
      | "manual_checkin"
      | "offpremises_checkin"
      | "manual_checkout"
      | "offpremises_checkout"
      | "qr_checkout"
      | "auto_checkout"
    failureMessage: string
    latitude?: number | null
    longitude?: number | null
    accuracy?: number | null
    nearestLocationName?: string | null
    nearestLocationDistanceM?: number | null
  }) => {
    try {
      const response = await fetch("/api/attendance/checkin-failure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...params,
          failureReason: inferFailureReason(params.failureMessage),
          deviceType: getDeviceInfo()?.device_type || null,
          deviceInfo: getDeviceInfo(),
        }),
      })
      const result = await response.json().catch(() => null)
      if (result?.escalationSent) {
        toast({
          title: "IT Department notified",
          description: "Your Regional/Location IT Admin has been contacted and will reach out shortly to help resolve this. Please reply to the support email with any extra details — we are on it.",
        })
      }
    } catch (logErr) {
      console.warn("[v0] Failed to log attendance failure event:", logErr)
    }
  }

  const handleCheckIn = async () => {
    console.log("[v0] Check-in initiated")
    let resolvedNearestLocation: any = null
    let effectiveLocation: LocationData | null = userLocation
    const checkInData: any = {}

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      toast({
        title: "Internet connection required",
        description: "You must be online and within range for the app to authenticate and record your check-in.",
        variant: "destructive",
      })
      return
    }

    if (isCheckInProcessing) {
      console.log("[v0] Check-in already in progress - ignoring duplicate request")
      return
    }

    const now = Date.now()
    if (now - lastCheckInAttempt < 3000) {
      console.log("[v0] Check-in attempted too soon after last attempt - ignoring")
      toast({
        title: "Please Wait",
        description: "Processing your previous check-in request...",
        variant: "default",
      })
      return
    }

    if (localTodayAttendance?.check_in_time) {
      const checkInTime = new Date(localTodayAttendance.check_in_time).toLocaleTimeString()
      toast({
        title: "Already Checked In",
        description: `You checked in today at ${checkInTime}. You cannot check in twice.`,
        variant: "destructive",
        duration: 5000,
      })
      return
    }

    setIsCheckInProcessing(true)
    setLastCheckInAttempt(now)
    setRecentCheckIn(true) // Disable button immediately

    try {
      console.log("[v0] Starting check-in process...")
      setIsCheckingIn(true)
      setCheckingMessage("Processing check-in...")
      setError(null)
      setFlashMessage(null)

      const deviceInfo = getDeviceInfo()
      console.log("[v0] Device info:", deviceInfo)

      checkInData.device_info = deviceInfo

      // Always attempt a fresh GPS reading, but keep the cached reading when the fresh one
      // is significantly less accurate to avoid false out-of-range errors.
      const currentLocation = await getCurrentLocationData()
      if (currentLocation) {
        if (
          currentLocation.accuracy > 1500 &&
          userLocation &&
          userLocation.accuracy < currentLocation.accuracy
        ) {
          console.log("[v0] handleCheckIn: fresh GPS is less accurate than cached state - using cached userLocation", {
            freshAccuracy: currentLocation.accuracy,
            cachedAccuracy: userLocation.accuracy,
          })
          effectiveLocation = userLocation
        } else {
          effectiveLocation = currentLocation
        }
      }

      if (!effectiveLocation) {
        throw new Error("Could not retrieve current location.")
      }

      checkInData.latitude = effectiveLocation.latitude
      checkInData.longitude = effectiveLocation.longitude
      // The API rejects GPS check-ins without a fresh reading timestamp. Keep this
      // alongside the coordinates so every check-in path sends the authoritative fix.
      checkInData.accuracy = effectiveLocation.accuracy ?? null
      checkInData.location_timestamp = effectiveLocation.timestamp ?? Date.now()
      checkInData.location_source = "browser_geolocation"

      // Reuse the same shared validator that powers the live badge/button so the click action
      // cannot disagree with the on-screen "Within Range" state.
      if (realTimeLocations && realTimeLocations.length > 0) {
        let checkInRadius: number | undefined
        if (deviceRadiusSettings) {
          if (deviceInfo.device_type === "mobile") {
            checkInRadius = deviceRadiusSettings.mobile.checkIn
          } else if (deviceInfo.device_type === "tablet") {
            checkInRadius = deviceRadiusSettings.tablet.checkIn
          } else if (deviceInfo.device_type === "laptop") {
            checkInRadius = deviceRadiusSettings.laptop.checkIn
          } else if (deviceInfo.device_type === "desktop") {
            checkInRadius = deviceRadiusSettings.desktop.checkIn
          }
        }

        let liveValidation = validateAttendanceLocation(
          effectiveLocation,
          realTimeLocations,
          proximitySettings,
          checkInRadius,
        )

        const sharedValidationAllowsCheckIn =
          locationValidation?.canCheckIn === true && !!locationValidation?.nearestLocation

        // The continuous location state powers the visible badge. If a one-shot refresh
        // briefly jumps outside the geofence, submit the same cached coordinates the badge
        // already approved instead of sending a contradictory location to the API.
        if (sharedValidationAllowsCheckIn && !liveValidation.canCheckIn && userLocation && effectiveLocation !== userLocation) {
          effectiveLocation = userLocation
          checkInData.latitude = effectiveLocation.latitude
          checkInData.longitude = effectiveLocation.longitude
          liveValidation = validateAttendanceLocation(
            effectiveLocation,
            realTimeLocations,
            proximitySettings,
            checkInRadius,
          )
        }

        const effectiveValidation = sharedValidationAllowsCheckIn
          ? {
              ...liveValidation,
              canCheckIn: true,
              nearestLocation: locationValidation?.nearestLocation || liveValidation.nearestLocation,
              distance: locationValidation?.distance ?? liveValidation.distance,
              message: locationValidation?.message || liveValidation.message,
            }
          : liveValidation

        console.log("[v0] Check-in proximity validation:", {
          liveNearestLocation: liveValidation.nearestLocation?.name,
          liveDistance: liveValidation.distance,
          liveCanCheckIn: liveValidation.canCheckIn,
          sharedCanCheckIn: locationValidation?.canCheckIn,
          sharedNearestLocation: locationValidation?.nearestLocation?.name,
          sharedDistance: locationValidation?.distance,
          usingSharedValidation: sharedValidationAllowsCheckIn,
        })

        if (effectiveValidation.canCheckIn && effectiveValidation.nearestLocation) {
          resolvedNearestLocation = effectiveValidation.nearestLocation
          checkInData.location_id = resolvedNearestLocation.id
        } else if (isAdministrator && liveValidation.nearestLocation) {
          // Administrators do not need off-premises check-in approval or a reason.
          resolvedNearestLocation = liveValidation.nearestLocation
          checkInData.location_id = resolvedNearestLocation.id
        } else {
          // Capture nearest location for failure logging even when out of range
          resolvedNearestLocation = effectiveValidation.nearestLocation ?? liveValidation.nearestLocation ?? null
          const radiusLabel = checkInRadius ?? proximitySettings.checkInProximityRange ?? 50
          throw new Error(`You must be within ${radiusLabel}m of a valid location to check in.`)
        }
      } else {
        const sharedValidationAllowsCheckIn =
          locationValidation?.canCheckIn === true && !!locationValidation?.nearestLocation

        if (sharedValidationAllowsCheckIn) {
          resolvedNearestLocation = locationValidation.nearestLocation
          checkInData.location_id = resolvedNearestLocation.id
          console.warn("[v0] realTimeLocations unavailable in handleCheckIn; using shared validation fallback")
        } else if (isAdministrator && locationValidation?.nearestLocation) {
          resolvedNearestLocation = locationValidation.nearestLocation
          checkInData.location_id = resolvedNearestLocation.id
        } else {
          throw new Error("Location list is still loading or unavailable. Please tap Refresh Attendance Status and try again.")
        }
      }

  // Attendance may have completed while location/GPS work was still resolving.
  // Re-check the authoritative local session before opening any late-arrival prompt.
  if (localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time) {
    setShowLatenessDialog(false)
    setPendingCheckInData(null)
    setIsCheckingIn(false)
    setIsCheckInProcessing(false)
    return
  }

  // Check if check-in is after 9:00 AM (late arrival)
  const checkInTime = getSystemNow()
      const latenessRequired = requiresLatenessReason(checkInTime, userProfile?.departments, userProfile?.role, {
        latenessReasonDeadline: runtimeFlags.latenessReasonDeadline,
        exemptPrivilegedRolesFromReason: runtimeFlags.exemptPrivilegedRolesFromReason,
      })
      const [dlHour, dlMin] = (runtimeFlags.latenessReasonDeadline ?? "09:00").split(":").map(Number)
      const isLateArrival = checkInTime.getHours() > dlHour || (checkInTime.getHours() === dlHour && checkInTime.getMinutes() > dlMin)

      // Require lateness reason only on weekdays and for non‑security staff
      if (isLateArrival && latenessRequired) {
        console.log("[v0] Late arrival detected (weekday & not exempt) - showing reason dialog")
        setPendingCheckInData({
          location: {
            latitude: checkInData.latitude,
            longitude: checkInData.longitude,
            accuracy: 10,
          },
          nearestLocation: resolvedNearestLocation,
          qrCodeUsed: false,
          qrTimestamp: null,
        })
        setShowLatenessDialog(true)
        setIsCheckingIn(false)
        setIsCheckInProcessing(false)
        setRecentCheckIn(false)
        return
      }

      // If late but user is exempt (Security or weekend), proceed
      if (isLateArrival && !latenessRequired) {
        console.log("[v0] Late arrival detected but user is exempt (Security or weekend) — proceeding without reason prompt")
      }

      // Use extracted check-in API function
      await performCheckInAPI(
        {
          latitude: checkInData.latitude,
          longitude: checkInData.longitude,
          accuracy: checkInData.accuracy,
          timestamp: checkInData.location_timestamp,
          source: checkInData.location_source,
        },
        resolvedNearestLocation,
        ""
      )

    } catch (error: any) {
      console.error("[v0] Check-in error:", error)
      const errorMessage = error?.message || "Failed to check in. Please try again."
      void logAttendanceFailure({
        attemptType: "manual_checkin",
        failureMessage: errorMessage,
        latitude: checkInData?.latitude ?? effectiveLocation?.latitude ?? null,
        longitude: checkInData?.longitude ?? effectiveLocation?.longitude ?? null,
        accuracy: effectiveLocation?.accuracy ?? null,
        nearestLocationName: resolvedNearestLocation?.name ?? null,
        nearestLocationDistanceM:
          resolvedNearestLocation && effectiveLocation
            ? calculateDistance(
                effectiveLocation.latitude,
                effectiveLocation.longitude,
                resolvedNearestLocation.latitude,
                resolvedNearestLocation.longitude,
              )
            : null,
      })
        const isRangeOrGpsError =
          errorMessage.toLowerCase().includes("within") ||
          errorMessage.toLowerCase().includes("location") ||
          errorMessage.toLowerCase().includes("range") ||
          errorMessage.toLowerCase().includes("could not retrieve") ||
          errorMessage.toLowerCase().includes("gps")
        setFlashMessage({
          message: errorMessage,
          type: "error",
          actions: isRangeOrGpsError
            ? [{ label: "Check In Outside Premises", onClick: handleCheckInOutsidePremises, variant: "outline" as const }]
            : undefined,
        })

      setTimeout(() => {
        setRecentCheckIn(false)
      }, 3000)
    } finally {
      setIsCheckingIn(false)
      setCheckingMessage("")
      setTimeout(() => {
        setIsCheckInProcessing(false)
      }, 2000)
    }
  }

  const handleCheckInOutsidePremises = async () => {
    // Prevent a duplicate off-premises request: if one is already pending approval
    // (or the user is already checked in), do not re-open the reason dialog.
    if (hasPendingOffPremisesRequest || localTodayAttendance?.check_in_time) {
      setShowOffPremisesReasonDialog(false)
      toast({
        title: "Request Already Submitted",
        description: "You already have an off-premises check-in request awaiting approval. Please wait for a decision before submitting another.",
        variant: "default",
      })
      return
    }

    if (isCheckingIn || isProcessing) {
      toast({
        title: "Processing",
        description: "Please wait while your request is being processed...",
        variant: "default",
      })
      return
    }

    setIsCheckingIn(true)
    setCheckingMessage("Getting your current location...")

    try {
      const currentLocation = await getCurrentLocationData()
      if (!currentLocation) {
        throw new Error("Could not retrieve current location. Please ensure GPS is enabled.")
      }

      // Store the location and show reason dialog
      setPendingOffPremisesLocation(currentLocation)
      setOffPremisesReason("")
      setShowOffPremisesReasonDialog(true)
      setIsCheckingIn(false)
      setCheckingMessage("")
    } catch (error: any) {
      console.error("[v0] Error preparing off-premises request:", error)
      const errorMessage = error?.message || "Failed to prepare off-premises request. Please try again."
      setFlashMessage({
        message: errorMessage,
        type: "error",
      })
      setIsCheckingIn(false)
      setCheckingMessage("")
    }
  }
  // Keep ref current so the auto check-in effect can safely call this without stale closure issues
  handleCheckInOutsidePremisesRef.current = handleCheckInOutsidePremises

  const handleSendOffPremisesRequest = async () => {
    if (!pendingOffPremisesLocation) return
    const reasonValidation = validateAttendanceReason(offPremisesReason, "Off-premises reason")
    if (!isExemptFromAttendanceReasons(userProfile?.role) && !reasonValidation.ok) {
      toast({
        title: "Reason Required",
        description: "Please add a clear reason for your off-premises duty.",
        variant: "destructive",
      })
      return
    }

    setIsCheckingIn(true)
    setCheckingMessage("Sending request to managers...")
    setShowOffPremisesReasonDialog(false)

    try {
      const currentLocation = pendingOffPremisesLocation

      // Check auth FIRST before any slow network calls
      const supabase = createClient()
      let currentUser: any = null

      try {
        const {
          data: { user },
        } = await supabase.auth.getUser()
        currentUser = user
      } catch (getUserError) {
        console.warn("[v0] getUser() failed during off-premises check-in:", getUserError)
      }

      if (!currentUser?.id) {
        try {
          const {
            data: { user: refreshedUser },
            error: refreshError,
          } = await supabase.auth.refreshSession()
          if (refreshError) {
            console.warn("[v0] refreshSession() returned error during off-premises check-in:", refreshError)
          }
          currentUser = refreshedUser ?? null
        } catch (refreshError) {
          console.warn("[v0] refreshSession() threw during off-premises check-in:", refreshError)
        }
      }

      // Fallback to already loaded profile id when auth helpers are temporarily inconsistent.
      if (!currentUser?.id && userProfile?.id) {
        currentUser = { id: userProfile.id }
      }

      if (!currentUser?.id) {
        throw new Error("Session expired. Please refresh the page and log in again.")
      }

      console.log("[v0] User authenticated:", { user_id: currentUser?.id })

      let locationName = "Unknown Location"
      let locationDisplayName = ""
      try {
        const geoResult = await Promise.race([
          reverseGeocode(currentLocation.latitude, currentLocation.longitude),
          new Promise<null>((_, reject) => setTimeout(() => reject(new Error("geocode timeout")), 2500)),
        ])
        if (geoResult) {
          locationName = (geoResult as any).address || (geoResult as any).display_name || "Unknown Location"
          locationDisplayName = (geoResult as any).display_name || locationName
        } else {
          locationName = `${currentLocation.latitude.toFixed(4)}, ${currentLocation.longitude.toFixed(4)}`
          locationDisplayName = locationName
        }
      } catch {
        locationName = `${currentLocation.latitude.toFixed(4)}, ${currentLocation.longitude.toFixed(4)}`
        locationDisplayName = locationName
      }

      const payload = {
        current_location: {
          latitude: currentLocation.latitude,
          longitude: currentLocation.longitude,
          accuracy: currentLocation.accuracy,
          name: locationName,
          display_name: locationDisplayName,
        },
        device_info: getDeviceInfo(),
        user_id: currentUser.id,
        reason: reasonValidation.normalized,
        request_type: 'checkin', // only check-in requests allowed
      }
      
      console.log("[v0] Sending off-premises check-in request:", payload)

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(new DOMException("Request timed out after 30 seconds.", "TimeoutError")), 30_000)

      const response = await fetch("/api/attendance/check-in-outside-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }).finally(() => {
        clearTimeout(timeoutId)
      })

      console.log("[v0] API response status:", response.status, response.statusText)

      let result: any = {}
      let rawBody: string | null = null
      try {
        rawBody = await response.text()
        try {
          result = rawBody ? JSON.parse(rawBody) : {}
        } catch (jsonErr) {
          console.warn("[v0] Response body not JSON, keeping raw text", jsonErr)
        }
      } catch (err) {
        console.warn("[v0] Failed to read API response body", err)
      }

      console.log("[v0] API response body:", result, "raw:", rawBody)

      if (response.status === 409 && result?.duplicate) {
        setHasPendingOffPremisesRequest(true)
        setPendingOffPremisesLocation(null)
        setOffPremisesReason("")
        toast({
          title: "Request Already Pending",
          description: result.error || "Your off-premises request is already awaiting approval.",
          className: "border-amber-400 bg-amber-50 text-amber-900",
        })
        return
      }

      if (!response.ok) {
        // prefer an explicit error string if available, fall back to raw text or status
        const errMsg = result?.error || result?.message || rawBody || `HTTP ${response.status}`
        console.error("[v0] Off-premises request failed:", {
          status: response.status,
          statusText: response.statusText,
          body: result,
          rawBody,
        })
        throw new Error(errMsg)
      }

      toast({
        title: "Off-Premises Request Sent",
        description: `Your request (ID: ${result.request_id || "N/A"}) has been sent to your approvers and is awaiting approval. You will be notified when a decision is made.`,
        action: (
          <ToastAction altText="View notifications" asChild>
            <a href="/dashboard/notifications">View Notifications</a>
          </ToastAction>
        ),
        className: "border-emerald-400 bg-emerald-50 text-emerald-900",
      })
      // Prevent duplicate requests by disabling check-in buttons until request is resolved
      setHasPendingOffPremisesRequest(true)

      setPendingOffPremisesLocation(null)
      setOffPremisesReason("")

      // Refresh attendance status after submitting off-premises request
      // `handleRefreshStatus` was removed/renamed — call the established refetch instead.
      setTimeout(() => {
        fetchTodayAttendance()
      }, 2000)

    } catch (error: any) {
      const message =
        error?.name === "AbortError"
          ? "Request timed out after 30 seconds. Please check your internet and try again."
          : (error?.message || "Failed to send confirmation request. Please try again.")
      void logAttendanceFailure({
        attemptType: "offpremises_checkin",
        failureMessage: message,
        latitude: pendingOffPremisesLocation?.latitude ?? null,
        longitude: pendingOffPremisesLocation?.longitude ?? null,
        accuracy: pendingOffPremisesLocation?.accuracy ?? null,
      })
      setFlashMessage({
        message,
        type: "error",
      })
      toast({
        title: "Error",
        description: message,
        variant: "destructive",
      })
    } finally {
      setIsCheckingIn(false)
      setCheckingMessage("")
    }
  }

  const handleCheckOut = async () => {
    if (!localTodayAttendance?.check_in_time || localTodayAttendance?.check_out_time) {
      setFlashMessage({
        message:
          "You need to check in first before you can check out. Please complete your check-in to start your shift.",
        type: "info",
      })
      return
    }

    // ensure we know who is checking out
    if (!userProfile?.id) {
      console.warn("[v0] Attempting checkout without user profile")
      setFlashMessage({
        message: "Unable to identify current user. Please refresh and try again.",
        type: "error",
      })
      return
    }

    const userId = userProfile.id

    // Determine if the user started in an approved remote/off‑premises 
    setIsLoading(true)
    let checkoutLocationForFailure: LocationData | null = null
    let checkoutNearestLocationForFailure: any = null
    try {
      // OPTIMIZATION: Fetch location data ONCE and reuse everywhere
      let locationData = await getCurrentLocationData()
      if (!locationData) {
        setIsLoading(false)
        return
      }
      checkoutLocationForFailure = locationData

      // If the fresh GPS reading has significantly worse accuracy than our cached
      // userLocation state (which already powered the "Within Range" badge), prefer
      // the cached reading.  This avoids the inconsistency where the badge shows
      // "Within Range" but the checkout button then fails because a new GPS poll
      // happened to return a coarse/IP-based position.
      if (
        locationData.accuracy > 1500 &&
        userLocation &&
        userLocation.accuracy < locationData.accuracy
      ) {
        console.log('[v0] handleCheckOut: fresh GPS is less accurate than cached state — using cached userLocation', {
          freshAccuracy: locationData.accuracy,
          cachedAccuracy: userLocation.accuracy,
        })
        locationData = userLocation
      }

      // Get device-specific checkout radius
      let checkOutRadius: number | undefined
      if (deviceRadiusSettings) {
        if (deviceInfo.device_type === "mobile") {
          checkOutRadius = deviceRadiusSettings.mobile.checkOut
        } else if (deviceInfo.device_type === "tablet") {
          checkOutRadius = deviceRadiusSettings.tablet.checkOut
        } else if (deviceInfo.device_type === "laptop") {
          checkOutRadius = deviceRadiusSettings.laptop.checkOut
        } else if (deviceInfo.device_type === "desktop") {
          checkOutRadius = deviceRadiusSettings.desktop.checkOut
        }
      }
      
      // OPTIMIZATION: Validate location ONCE
      let checkoutValidation = validateCheckoutLocation(locationData, realTimeLocations || [], checkOutRadius)

      // Keep the coordinates used by the API aligned with the continuous in-range UI state
      // when a transient one-shot GPS reading drifts outside the geofence.
      if (!checkoutValidation.canCheckOut && locationValidation?.canCheckOut === true && userLocation) {
        locationData = userLocation
        checkoutLocationForFailure = locationData
        checkoutValidation = validateCheckoutLocation(locationData, realTimeLocations || [], checkOutRadius)
      }

      // [DEBUG] Log fresh GPS validation for device monitoring
      console.log("[v0] FRESH_CHECKOUT_VALIDATION", {
        canCheckOut: checkoutValidation.canCheckOut,
        userLocation: { lat: locationData.latitude, lon: locationData.longitude, accuracy: locationData.accuracy },
        device: deviceInfo?.type,
        checkOutRadius,
        timestamp: new Date().toISOString(),
      })

      // Fallback: if validation fails but the client-side nearest-location check (used by the UI badge)
      // indicates the user is within range, allow checkout. This keeps the badge and button behavior
      // consistent when device radius settings or rounding differ between helpers.
      if (!checkoutValidation.canCheckOut && realTimeLocations && realTimeLocations.length > 0) {
        try {
          const deviceInfoLocal = deviceInfo || getDeviceInfo()
          // derive proximity radius similarly to `location-preview-card` and `useDeviceRadiusSettings`
          let proximityRadius = 100
          if (deviceRadiusSettings) {
            if (deviceInfoLocal.device_type === "mobile") {
              proximityRadius = deviceRadiusSettings.mobile.checkOut
            } else if (deviceInfoLocal.device_type === "tablet") {
              proximityRadius = deviceRadiusSettings.tablet.checkOut
            } else if (deviceInfoLocal.device_type === "laptop") {
              proximityRadius = deviceRadiusSettings.laptop.checkOut
            } else if (deviceInfoLocal.device_type === "desktop") {
              proximityRadius = deviceRadiusSettings.desktop.checkOut
            }
          } else if (deviceInfoLocal.isMobile || deviceInfoLocal.isTablet) {
            proximityRadius = 400
          } else if (deviceInfoLocal.isLaptop) {
            proximityRadius = 700
          } else {
            proximityRadius = 1000
          }

          const distances = (realTimeLocations || [])
            .map((loc) => ({
              location: loc,
              distance: calculateDistance(locationData.latitude, locationData.longitude, loc.latitude, loc.longitude),
            }))
            .sort((a, b) => a.distance - b.distance)

          const nearest = distances[0]
          if (nearest && nearest.distance <= proximityRadius) {
            console.log('[v0] Fallback proximity check passed - allowing checkout based on nearest location', { nearest: nearest.location.name, distance: nearest.distance, proximityRadius })
            checkoutValidation = {
              canCheckOut: true,
              nearestLocation: nearest.location,
              distance: nearest.distance,
              message: `Allowed by fallback proximity (${proximityRadius}m)`,
            } as any
          }
        } catch (fallbackErr) {
          console.warn('[v0] Fallback proximity check failed or errored:', fallbackErr)
        }
      }

      // Enforce business rule: any user within 100m ("less than 101") is in-range.
      // This prevents unnecessary off-premises reason prompts for near-boundary readings.
      if (!checkoutValidation.canCheckOut && typeof checkoutValidation.distance === "number" && checkoutValidation.distance <= 100) {
        checkoutValidation = {
          ...checkoutValidation,
          canCheckOut: true,
          message: "Allowed within standard 100m range",
        } as any
      }

      // Check if early checkout is needed
      const now = getSystemNow()
      const checkoutHour = now.getHours()
      const checkoutMinutes = now.getMinutes()

      const assignedLocation = realTimeLocations?.find(loc => loc.id === userProfile?.assigned_location_id)
      const checkOutEndTime = assignedLocation?.check_out_end_time || "17:00"
      const requireEarlyCheckoutReason = assignedLocation?.require_early_checkout_reason ?? true
      const effectiveRequireEarlyCheckoutReason = requiresEarlyCheckoutReason(now, requireEarlyCheckoutReason, userProfile?.role, userProfile?.departments)

      const [endHour, endMinute] = checkOutEndTime.split(":").map(Number)
      const checkoutEndTimeMinutes = endHour * 60 + (endMinute || 0)
      const currentTimeMinutes = checkoutHour * 60 + checkoutMinutes
      const isBeforeCheckoutTime = currentTimeMinutes < checkoutEndTimeMinutes
      const checkInTimeDate = localTodayAttendance?.check_in_time
        ? new Date(localTodayAttendance.check_in_time)
        : null
      const hoursWorkedSoFar = checkInTimeDate
        ? (now.getTime() - checkInTimeDate.getTime()) / (1000 * 60 * 60)
        : 0
  const workedNinePlusHoursForReason = hoursWorkedSoFar >= 8
  // Nine hours completes the standard workday; shorter shifts need one meaningful reason.
  setEarlyCheckoutReasonRequired(Boolean(effectiveRequireEarlyCheckoutReason) && !workedNinePlusHoursForReason)
      const workedNinePlusHours = hoursWorkedSoFar >= 8
      const normalizedDepartmentName = String(userProfile?.departments?.name || userProfile?.departments?.code || "").toLowerCase()
      const isSecurityOperationsOrTransport = isSecurityDept(userProfile?.departments) || isOperationalDept(userProfile?.departments) || isTransportDept(userProfile?.departments) || /security|operation|transport/.test(normalizedDepartmentName)
      const isWithinPremises = checkoutValidation.canCheckOut || locationValidation?.canCheckOut === true
      const normalizedRole = String(userProfile?.role || "").trim().toLowerCase().replace(/[\s-]+/g, "_")
      if (normalizedRole === "department_head" && hoursWorkedSoFar < 2) {
        setFlashMessage({
          message: `Department Heads must complete the mandatory 2-hour working period before checking out. ${Math.max(1, Math.ceil((2 - hoursWorkedSoFar) * 60))} minutes remaining.`,
          type: "error",
        })
        setIsLoading(false)
        return
      }
      if (isWithinPremises && isSecurityOperationsOrTransport && !window.confirm("You are currently within QCC premises. Do you want to continue with a new working session by checking out now? Select Cancel if you will remain at work.")) {
        setIsLoading(false)
        return
      }
      const isApprovedOffPremisesStarter = Boolean(
        localTodayAttendance?.on_official_duty_outside_premises || localTodayAttendance?.is_remote_location,
      )
      console.log("[v0] Processing checkout request with location policy")

      // Administrators do not need off-premises checkout approval or a reason.
      // Let them continue through the normal checkout path even when GPS is out of range.
      if (!checkoutValidation.canCheckOut && !isAdministrator) {
        if (!checkoutTimeReached) {
          // [DEBUG] Log blocked checkout (insufficient time)
          console.log("[v0] CHECKOUT_ROUTING_DECISION", {
            decision: "BLOCKED_MIN_2_HOURS",
            minutesWorked: localTodayAttendance?.check_in_time
              ? Math.floor((Date.now() - new Date(localTodayAttendance.check_in_time).getTime()) / 60000)
              : 0,
            required: MINIMUM_OFF_PREMISES_CHECKOUT_HOURS * 60,
            device: deviceInfo?.type,
            timestamp: new Date().toISOString(),
          })
          setFlashMessage({
            message: `Minimum ${MINIMUM_OFF_PREMISES_CHECKOUT_HOURS} hours required before out-of-range check-out. ${minutesUntilCheckout ? `${minutesUntilCheckout} minutes remaining.` : ''}`,
            type: "error",
          })
          setIsLoading(false)
          return
        }

        // GPS drift check — trust continuous UI validator over one-shot snapshot
        const uiSaysInRange = locationValidation?.canCheckOut === true
        if (uiSaysInRange) {
          console.log("[v0] CHECKOUT_ROUTING_DECISION", {
            decision: "DIRECT_CHECKOUT_UI_OVERRIDE",
            reason: "GPS drift detected; UI validator confirms in-range",
            freshValidation: checkoutValidation.canCheckOut,
            uiValidation: locationValidation?.canCheckOut,
            device: deviceInfo?.type,
            timestamp: new Date().toISOString(),
          })
          // fall through to regular checkout path below
        } else {
          // Completing the nine-hour work requirement is sufficient for checkout.
          // Do not apply the off-premises window or location-reason dialog to a completed shift.
          if (workedNinePlusHours) {
            console.log("[v0] CHECKOUT_ROUTING_DECISION", {
              decision: "DIRECT_OFFPREMISES_CHECKOUT_NINE_HOURS",
              hoursWorked: hoursWorkedSoFar.toFixed(2),
              outOfRange: true,
              device: deviceInfo?.type,
              timestamp: new Date().toISOString(),
            })
            await performCheckoutAPI(locationData, null, "", null, false, loginIssueRecoveryCheckout)
            return
          }

          const offPremisesEnabled = runtimeFlags.offPremisesCheckoutEnabled
          const [opStartH, opStartM] = (runtimeFlags.offPremisesCheckoutStartTime ?? "15:00").split(":").map(Number)
          const [opEndH, opEndM] = (runtimeFlags.offPremisesCheckoutEndTime ?? "23:59").split(":").map(Number)
          const opStartMins = opStartH * 60 + opStartM
          const opEndMins = opEndH * 60 + opEndM
          const isWithinOffPremisesWindow = currentTimeMinutes >= opStartMins && currentTimeMinutes <= opEndMins

          if (!offPremisesEnabled) {
              console.log("[v0] CHECKOUT_ROUTING_DECISION", {
                decision: "BLOCKED_OFF_PREMISES_DISABLED",
                device: deviceInfo?.type,
                timestamp: new Date().toISOString(),
              })
              setFlashMessage({
                message: "Off-premises check-out is currently disabled. Please return within an approved QCC location to complete check-out.",
                type: "error",
              })
              setIsLoading(false)
              return
          } else if (!isWithinOffPremisesWindow) {
              console.log("[v0] CHECKOUT_ROUTING_DECISION", {
                decision: "BLOCKED_OFF_PREMISES_WINDOW",
                windowStart: runtimeFlags.offPremisesCheckoutStartTime ?? "15:00",
                windowEnd: runtimeFlags.offPremisesCheckoutEndTime ?? "23:59",
                currentTime: new Date().toLocaleTimeString(),
                hoursWorked: hoursWorkedSoFar.toFixed(2),
                device: deviceInfo?.type,
                timestamp: new Date().toISOString(),
              })
              const windowStart = runtimeFlags.offPremisesCheckoutStartTime ?? "15:00"
              const windowEnd = runtimeFlags.offPremisesCheckoutEndTime ?? "23:59"
              setFlashMessage({
                message: `Off-premises check-out requests are accepted between ${windowStart} and ${windowEnd}. Return within range to check out directly, or try again from ${windowStart}.`,
                type: "error",
              })
              setIsLoading(false)
              return
          } else {
              console.log("[v0] CHECKOUT_ROUTING_DECISION", {
                decision: isApprovedOffPremisesStarter && workedNinePlusHours ? "DIRECT_OFFPREMISES_CHECKOUT" : "OFFPREMISES_DIALOG",
                hoursWorked: hoursWorkedSoFar.toFixed(2),
                outOfRange: true,
                device: deviceInfo?.type,
                timestamp: new Date().toISOString(),
              })
              const effectiveCheckOutRadius2 = checkOutRadius ?? proximitySettings.checkInProximityRange
              let nearestLocForDialog = null
              if (realTimeLocations && realTimeLocations.length > 0) {
                const locationDistances2 = realTimeLocations
                  .map((loc) => ({
                    location: loc,
                    distance: calculateDistance(locationData.latitude, locationData.longitude, loc.latitude, loc.longitude),
                  }))
                  .sort((a, b) => a.distance - b.distance)
                nearestLocForDialog = locationDistances2[0]?.location ?? null
              }
              setPendingOffPremisesCheckoutData({ location: locationData, nearestLocation: nearestLocForDialog })
              setPendingOffPremisesIsDirectCheckout(isApprovedOffPremisesStarter && workedNinePlusHours)
              setOffPremisesCheckoutReason("")
              setShowOffPremisesCheckoutDialog(true)
              setIsLoading(false)
              return
          }
        }
      }

      console.log("[v0] Location validation passed - proceeding with checkout")

      // Find nearest location first (reuse for both paths)
      const effectiveCheckOutRadius = checkOutRadius ?? proximitySettings.checkInProximityRange
      let nearestLocation = null
      if (realTimeLocations && realTimeLocations.length > 0) {
        if (userProfile?.assigned_location_id && assignedLocationInfo?.isAtAssignedLocation) {
          nearestLocation = realTimeLocations.find((loc) => loc.id === userProfile.assigned_location_id)
        } else {
          const locationDistances = realTimeLocations
            .map((loc) => {
              const distance = calculateDistance(
                locationData.latitude,
                locationData.longitude,
                loc.latitude,
                loc.longitude,
              )
              return { location: loc, distance: Math.round(distance) }
            })
            .sort((a, b) => a.distance - b.distance)
            .filter(({ distance }) => distance <= effectiveCheckOutRadius)

          nearestLocation = locationDistances[0]?.location
        }
      }
      checkoutNearestLocationForFailure = nearestLocation

      // SMART LOGIC: If checkout time PASSED, no location rule, early-reason not required, user is Security, or user has worked >= 9 hours — skip modal and checkout immediately
      // This is the "one-tap" optimization - no unnecessary modal delays
      const checkInTimeForHours = localTodayAttendance && localTodayAttendance.check_in_time ? new Date(localTodayAttendance.check_in_time) : null
      const hoursSinceCheckIn = checkInTimeForHours ? (now.getTime() - checkInTimeForHours.getTime()) / (1000 * 60 * 60) : 0

  if (!isBeforeCheckoutTime || !effectiveRequireEarlyCheckoutReason || hoursSinceCheckIn >= 8 || workedNinePlusHours) {
  console.log("[v0] SMART CHECKOUT: Checkout time passed, exempt, or worked at least 9 hours - immediate checkout", { hoursSinceCheckIn })
        await performCheckoutAPI(locationData, nearestLocation, "", null, false, loginIssueRecoveryCheckout)
        return
      }

      // If checkout time is NOT reached and reason required, show modal
      // Store pending checkout data and show dialog - THEN release loading
      setPendingCheckoutData({ location: locationData, nearestLocation })
      // if we reach here the modal will be shown; clear any previous reason
      setEarlyCheckoutReason("")
      setShowEarlyCheckoutDialog(true)
      setIsLoading(false)
    } catch (error) {
      setIsLoading(false)
      const message = error instanceof Error ? error.message : "Checkout failed. Please try again."
      void logAttendanceFailure({
        attemptType: "manual_checkout",
        failureMessage: message,
        latitude: checkoutLocationForFailure?.latitude ?? null,
        longitude: checkoutLocationForFailure?.longitude ?? null,
        accuracy: checkoutLocationForFailure?.accuracy ?? null,
        nearestLocationName: checkoutNearestLocationForFailure?.name ?? null,
        nearestLocationDistanceM:
          checkoutNearestLocationForFailure && checkoutLocationForFailure
            ? calculateDistance(
                checkoutLocationForFailure.latitude,
                checkoutLocationForFailure.longitude,
                checkoutNearestLocationForFailure.latitude,
                checkoutNearestLocationForFailure.longitude,
              )
            : null,
      })
      setFlashMessage({
        message,
        type: "error",
      })
    }
  }

  // OPTIMIZATION: Extracted checkout API call into separate function for cleaner flow
  const performCheckoutAPI = async (
    locationData: any,
    nearestLocation: any,
    reason: string,
    provedBy: string | null = null,
    autoCheckout = false,
    loginRecovery = false,
  ) => {
    const doCheckoutFetch = () => fetch("/api/attendance/check-out", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-type": deviceInfo.device_type || "desktop",
      },
      body: JSON.stringify({
        latitude: locationData.latitude,
        longitude: locationData.longitude,
        accuracy: locationData.accuracy,
        location_source: locationData.source,
        location_name: nearestLocation?.name || "Unknown Location",
        early_checkout_reason: autoCheckout ? null : (reason || null),
        early_checkout_proved_by: autoCheckout ? null : (provedBy || null),
        auto_checkout: autoCheckout,
        auto_checkout_reason: autoCheckout ? reason : null,
        login_issue_recovery: loginRecovery,
      }),
    })

    try {
      let response = await doCheckoutFetch()

      // If 401, try a silent token refresh and retry once
      if (response.status === 401) {
        const supabase = createClient()
        await supabase.auth.refreshSession()
        response = await doCheckoutFetch()
      }

      const result = await response.json()

      if (result.success && result.data) {
        console.log("[v0] Checkout successful:", result.data)

        setLocalTodayAttendance(result.data)
        setOvernightOpenAttendance(null)
        setOvernightAttendanceConfirmed(false)
        setAutoCheckInFailureCount(0)
        clearAttendanceCache()
        clearGeolocationCache()
        clearFastLocationCache()
        setUserLocation(null)
        setLocationValidation(null)

        setRecentCheckOut(true)
        setTimeout(() => setRecentCheckOut(false), 3000)

        // Show a toast to confirm the checkout was persisted
        try {
          const checkInTime = new Date(result.data.check_in_time)
          const checkOutTime = new Date(result.data.check_out_time)
          const workHours = ((checkOutTime.getTime() - checkInTime.getTime()) / (1000 * 60 * 60)).toFixed(2)
          toast({
            title: autoCheckout ? "Automatic check-out recorded" : "Check-out recorded",
            description: autoCheckout
              ? `You were automatically checked out at ${result.data.check_out_location_name || nearestLocation?.name || 'your current location'} after 4:00 PM.`
              : `Checked out from ${result.data.check_out_location_name || nearestLocation?.name || 'location'}. Worked ${workHours} hours.`,
          })
        } catch (e) {
          // swallow toast errors
          console.warn('[v0] Toast error', e)
        }

        const checkInTime = new Date(result.data.check_in_time)
        const checkOutTime = new Date(result.data.check_out_time)
        const workHours = ((checkOutTime.getTime() - checkInTime.getTime()) / (1000 * 60 * 60)).toFixed(2)

        setFlashMessage({
          message: autoCheckout
            ? `You were automatically checked out after 4:00 PM because you were outside the approved location range. Total work hours: ${workHours} hours.`
            : `Checkout successful. Total work hours: ${workHours} hours.`,
          type: autoCheckout ? "info" : "success",
        })

        setEarlyCheckoutReason("")
        setLoginIssueRecoveryCheckout(false)
        setPendingCheckoutData(null)

        // Refetch to verify checkout was recorded
        setTimeout(() => {
          fetchTodayAttendance()
        }, 500)
      } else if (result.requiresOutOfLocationReason || result.requiresEarlyCheckoutReason) {
        // API wants a reason — show the reason modal instead of the error banner
        setPendingCheckoutData((prev) => prev ?? { location: locationData, nearestLocation })
        setEarlyCheckoutReasonRequired(true)
        setCheckoutReasonContext(result.requiresOutOfLocationReason ? "out_of_location" : "early")
        setEarlyCheckoutReason("")
        setShowEarlyCheckoutDialog(true)
        return
      } else if (result.error) {
        throw new Error(result.error)
      } else {
        throw new Error("Invalid checkout response from server")
      }
    } catch (err) {
      console.error("[v0] Checkout error:", err)
      const message = err instanceof Error ? err.message : "Checkout failed. Please try again."
      void logAttendanceFailure({
        attemptType: autoCheckout ? "auto_checkout" : "manual_checkout",
        failureMessage: message,
        latitude: locationData?.latitude ?? null,
        longitude: locationData?.longitude ?? null,
        accuracy: locationData?.accuracy ?? null,
        nearestLocationName: nearestLocation?.name ?? null,
        nearestLocationDistanceM:
          nearestLocation && locationData
            ? calculateDistance(
                locationData.latitude,
                locationData.longitude,
                nearestLocation.latitude,
                nearestLocation.longitude,
              )
            : null,
      })
      throw err
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    if (!runtimeFlags.autoCheckoutEnabled) {
      autoCheckoutAttemptedRef.current = false
      return
    }

    if (!localTodayAttendance?.check_in_time || localTodayAttendance?.check_out_time) {
      autoCheckoutAttemptedRef.current = false
      return
    }

    const attemptAutomaticCheckout = async () => {
      if (autoCheckoutAttemptedRef.current || isLoading || recentCheckOut) return

      const hoursWorked = localTodayAttendance?.check_in_time
        ? (Date.now() - new Date(localTodayAttendance.check_in_time).getTime()) / (1000 * 60 * 60)
        : 0

      const eligibleForAutoCheckout = canAutoCheckoutOutOfRange({
        now: getSystemNow(),
        hasCheckedIn: !!localTodayAttendance?.check_in_time,
        hasCheckedOut: !!localTodayAttendance?.check_out_time,
        isOutOfRange: locationValidation?.canCheckOut === false,
        isOnLeave,
        hasMetMinimumTime: hoursWorked >= 7,
        hoursWorked,
        dept: currentUserProfile?.departments,
      })

      if (!eligibleForAutoCheckout) return

      autoCheckoutAttemptedRef.current = true
      setIsLoading(true)

      try {
        let locationData = await getCurrentLocationData()
        if (!locationData && userLocation) {
          locationData = userLocation
        }

        if (!locationData) {
          throw new Error("Current location unavailable for automatic checkout")
        }

        let checkOutRadius: number | undefined
        if (deviceRadiusSettings) {
          if (deviceInfo.device_type === "mobile") {
            checkOutRadius = deviceRadiusSettings.mobile.checkOut
          } else if (deviceInfo.device_type === "tablet") {
            checkOutRadius = deviceRadiusSettings.tablet.checkOut
          } else if (deviceInfo.device_type === "laptop") {
            checkOutRadius = deviceRadiusSettings.laptop.checkOut
          } else if (deviceInfo.device_type === "desktop") {
            checkOutRadius = deviceRadiusSettings.desktop.checkOut
          }
        }

        const autoValidation = validateCheckoutLocation(locationData, realTimeLocations || [], checkOutRadius)

        if (autoValidation.canCheckOut) {
          autoCheckoutAttemptedRef.current = false
          setIsLoading(false)
          return
        }

        await performCheckoutAPI(
          locationData,
          autoValidation.nearestLocation || null,
          "Automatic check-out after 4:00 PM while outside the approved location range.",
          null,
          true,
        )
      } catch (error) {
        console.warn("[v0] Automatic out-of-range checkout skipped:", error)
        autoCheckoutAttemptedRef.current = false
        setIsLoading(false)
      }
    }

    attemptAutomaticCheckout()
    const interval = setInterval(attemptAutomaticCheckout, 60000)

    return () => clearInterval(interval)
  }, [
    runtimeFlags.autoCheckoutEnabled,
    localTodayAttendance?.check_in_time,
    localTodayAttendance?.check_out_time,
    locationValidation?.canCheckOut,
    isOnLeave,
    checkoutTimeReached,
    userLocation,
    realTimeLocations,
    deviceRadiusSettings,
    deviceInfo.device_type,
    isLoading,
    recentCheckOut,
  ])

  useEffect(() => {
    // Auto check-in is disabled by default; admin must enable it via runtime controls
    if (!runtimeFlags.autoCheckInEnabled) return

    // Never prompt for off-premises work until today's attendance record is known.
    if (!attendanceStateResolved) return

    // Never fire auto check-in before we know whether an overnight (security/transport)
    // session is still open — otherwise this can race ahead of that lookup and create a
    // duplicate check-in while the staff member is still genuinely at post.
    if (overnightCheckLoading) return

    // A completed checkout is a terminal state for the day. Do not reset the
    // auto-check-in guards when the completed record arrives after checkout;
    // doing so allowed the geofence watcher to start a second session.
    if (localTodayAttendance?.check_out_time || recentCheckOut) {
      autoCheckInAttemptedRef.current = true
      autoTriggeredOffPremisesRef.current = false
      return
    }

    if (localTodayAttendance?.check_in_time || hasPendingOffPremisesRequest || isOnLeave || (overnightOpenAttendance && !overnightAttendanceConfirmed)) {
      autoCheckInAttemptedRef.current = false
      autoTriggeredOffPremisesRef.current = false
      setAutoCheckInFailureCount((prev) => (prev === 0 ? prev : 0))
      return
    }

    const attemptAutomaticCheckIn = async () => {
      // Guard against stale closure: re-check using the always-current ref
      if (localTodayAttendanceRef.current?.check_in_time || localTodayAttendanceRef.current?.check_out_time || recentCheckOut) return

      if (
        autoCheckInAttemptedRef.current ||
        isLoading ||
        isCheckingIn ||
        isProcessing ||
        recentCheckIn ||
        isCheckInProcessing ||
        !userProfile ||
        !realTimeLocations ||
        realTimeLocations.length === 0
      ) {
        return
      }

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        return
      }

      const now = getSystemNow()
      if (!canCheckInAtTime(now, userProfile?.departments, userProfile?.role)) {
        return
      }

      const latenessRequiredAuto = requiresLatenessReason(now, userProfile?.departments, userProfile?.role, {
        latenessReasonDeadline: runtimeFlags.latenessReasonDeadline,
        exemptPrivilegedRolesFromReason: runtimeFlags.exemptPrivilegedRolesFromReason,
      })
      const [dlHour2, dlMin2] = (runtimeFlags.latenessReasonDeadline ?? "09:00").split(":").map(Number)
      const isLateArrival = now.getHours() > dlHour2 || (now.getHours() === dlHour2 && now.getMinutes() > dlMin2)
      const hasActiveAttendanceSession = Boolean(localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time)
  const needsAutomaticLatenessReason = !hasActiveAttendanceSession && isLateArrival && latenessRequiredAuto

      // If UI/location preview has already resolved user is out-of-range, auto-open off-premises first.
      if (effectiveCanCheckIn === false && !autoTriggeredOffPremisesRef.current) {
        autoTriggeredOffPremisesRef.current = true
        setAutoCheckInFailureCount(0)
        await handleCheckInOutsidePremisesRef.current?.()
        toast({
          title: "Off-Premises Check-In Ready",
          description: "You are outside range. Off-premises check-in has been opened for you.",
          duration: 8000,
        })
        return
      }

      try {
        // Automatic check-in must use a fresh GPS reading. Reusing the page's cached
        // location can exceed the server's five-minute freshness limit and causes a
        // generic automatic failure even when the user is currently at work.
        const { location, error: locationError } = await safeGetCurrentLocation(false)
        if (!location) {
          const message = locationError?.message || "Unable to get your current location. Please allow location access and try again."
          autoCheckInAttemptedRef.current = false
          toast({
            title: "Automatic check-in needs your location",
            description: message.split("\n")[0],
            variant: "destructive",
            duration: 9000,
          })
          return
        }
        const locationData = location
        setUserLocation(location)

        let checkInRadius: number | undefined
        if (deviceRadiusSettings) {
          if (deviceInfo.device_type === "mobile") {
            checkInRadius = deviceRadiusSettings.mobile.checkIn
          } else if (deviceInfo.device_type === "tablet") {
            checkInRadius = deviceRadiusSettings.tablet.checkIn
          } else if (deviceInfo.device_type === "laptop") {
            checkInRadius = deviceRadiusSettings.laptop.checkIn
          } else if (deviceInfo.device_type === "desktop") {
            checkInRadius = deviceRadiusSettings.desktop.checkIn
          }
        }

        const validation = validateAttendanceLocation(locationData, realTimeLocations || [], checkInRadius)

        if (!validation.canCheckIn || !validation.nearestLocation) {
          // User is out of range — always prioritize off-premises check-in.
          if (!autoTriggeredOffPremisesRef.current) {
            autoTriggeredOffPremisesRef.current = true
            setAutoCheckInFailureCount(0)
            await handleCheckInOutsidePremisesRef.current?.()
            toast({
              title: "Off-Premises Check-In Ready",
              description: "Automatic check-in is not possible from this location. Off-premises check-in has been opened for you.",
              duration: 8000,
            })
          }
          return
        }

        const nearestForCheckIn = validation.nearestLocation
        if (!nearestForCheckIn) return

        if (needsAutomaticLatenessReason) {
          autoCheckInAttemptedRef.current = false
          setPendingCheckInData({
            location: locationData,
            nearestLocation: nearestForCheckIn,
            qrCodeUsed: false,
            qrTimestamp: null,
          })
          setShowLatenessDialog(true)
          toast({
            title: "Reason required for late check-in",
            description: "Your location was verified. Enter a lateness reason to complete check-in.",
            duration: 8000,
          })
          return
        }

        autoCheckInAttemptedRef.current = true
        setRecentCheckIn(true)
        setIsCheckingIn(true)
        setCheckingMessage("Automatic check-in...")

        await performCheckInAPI(locationData, nearestForCheckIn, "")
        setAutoCheckInFailureCount(0)

        toast({
          title: "Automatic check-in recorded",
          description: `You were automatically checked in because you are online and within range of ${validation.nearestLocation.name}.`,
        })
      } catch (error) {
        console.warn("[v0] Automatic in-range check-in skipped:", error)
        const errorMessage = error instanceof Error ? error.message : "Automatic check-in was unsuccessful."
        autoCheckInAttemptedRef.current = false
        setAutoCheckInFailureCount((prev) => prev + 1)
        setRecentCheckIn(false)

        // Smart fallback: when location/range blocks automatic check-in, open off-premises flow first.
        if ((effectiveCanCheckIn === false || isOffPremisesFallbackError(errorMessage)) && !autoTriggeredOffPremisesRef.current) {
          autoTriggeredOffPremisesRef.current = true
          setAutoCheckInFailureCount(0)
          await handleCheckInOutsidePremisesRef.current?.()
          toast({
            title: "Off-Premises Check-In Ready",
            description: "Automatic check-in is not possible right now. Off-premises check-in has been opened for you.",
            duration: 8000,
          })
        } else {
          toast({
            title: "Automatic Check-In Failed",
            description: `${errorMessage} Switching to manual check-in — please use the button below.`,
            variant: "destructive",
            duration: 8000,
          })
        }
      } finally {
        setIsCheckingIn(false)
        setCheckingMessage("")
      }
    }

    void attemptAutomaticCheckIn()

    const onlineHandler = () => {
      autoCheckInAttemptedRef.current = false
      void attemptAutomaticCheckIn()
    }

    if (typeof window !== "undefined") {
      window.addEventListener("online", onlineHandler)
    }

    const interval = setInterval(() => {
      void attemptAutomaticCheckIn()
    }, 60000)

    return () => {
      clearInterval(interval)
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onlineHandler)
      }
    }
  }, [
    runtimeFlags.autoCheckInEnabled,
    attendanceStateResolved,
    localTodayAttendance?.check_in_time,
    hasPendingOffPremisesRequest,
    isOnLeave,
    isLoading,
    isCheckingIn,
    isProcessing,
    recentCheckIn,
    isCheckInProcessing,
    userProfile,
    userLocation,
    realTimeLocations,
    deviceRadiusSettings,
    deviceInfo.device_type,
    effectiveCanCheckIn,
    overnightOpenAttendance,
    overnightAttendanceConfirmed,
  ])

  // Extracted check-in API call for lateness dialog flow
  const performCheckInAPI = async (locationData: any, nearestLocation: any, reason: string, provedBy: string | null = null) => {
    try {
      clearPendingDeviceSharingWarning()
      const deviceInfo = getDeviceInfo()
      const checkInData: any = {
        device_info: deviceInfo,
        latitude: locationData.latitude,
        longitude: locationData.longitude,
        accuracy: locationData.accuracy,
        location_timestamp: locationData.timestamp || Date.now(),
        location_source: locationData.source || null,
        location_id: nearestLocation?.id,
        lateness_reason: reason || null,
      }

      if (provedBy) {
        checkInData.lateness_proved_by = provedBy
      }

      const doCheckInFetch = () => fetch("/api/attendance/check-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-cache, no-store, must-revalidate",
          Pragma: "no-cache",
        },
        body: JSON.stringify(checkInData),
      })

      let response = await doCheckInFetch()

      // If 401, silently refresh token and retry once
      if (response.status === 401) {
        const supabase = createClient()
        await supabase.auth.refreshSession()
        response = await doCheckInFetch()
      }

      const result = await response.json()
      console.log("[v0] Check-in API response:", result)

      if (!response.ok) {
        // Handle completed work for the day with friendly message
        if (result.alreadyCompleted && result.details) {
          console.log("[v0] User has already completed work for today")

          setFlashMessage({
            message: `Work completed! You worked ${result.details.workHours} hours today.`,
            type: "success",
          })

          await fetchTodayAttendance()

          toast({
            title: "✓ You're Done for Today!",
            description: `You checked in at ${result.details.checkInTime} and checked out at ${result.details.checkOutTime}. You worked ${result.details.workHours} hours. Great job! See you tomorrow.`,
            className: "bg-green-50 border-green-400 text-green-900 dark:bg-green-900/20 dark:border-green-700 dark:text-green-200",
            duration: 10000,
          })
        } else if (result.error?.includes("DUPLICATE CHECK-IN BLOCKED") || result.error?.includes("already checked in")) {
          console.log("[v0] Duplicate check-in prevented by server - still on duty")
          await fetchTodayAttendance()
          setFlashMessage(null)
        } else {
          throw new Error(result.error || "Failed to check in")
        }
        return
      }

      console.log("[v0] ✓ Check-in successful")

      const savedAttendance = result.attendance ?? result.data
      if (savedAttendance) {
        // Add device sharing warning to the attendance data if present
        const attendanceWithWarning = {
          ...savedAttendance,
          device_sharing_warning: result.deviceSharingWarning?.message || null
        }
        setLocalTodayAttendance(attendanceWithWarning)
        // Toast confirm check-in persisted
        try {
          toast({
            title: "Check-in recorded",
            description: `Checked in at ${attendanceWithWarning.check_in_location_name || nearestLocation?.name || 'location'}`,
          })
        } catch (e) {
          console.warn('[v0] Toast error', e)
        }
      }

      setFlashMessage({
        message: result.message || "Successfully checked in!",
        type: "success",
      })

      // Refresh attendance data
      await fetchTodayAttendance()
      await promptAnnualLeaveAfterCheckIn()
      window.setTimeout(notifyAnniversaryCheckIn, 900)

      // Clear attendance cache
      clearAttendanceCache()

      // Show device sharing warning if applicable (highest priority)
      if (result.deviceSharingWarning) {
        toast({
          title: "⚠️ Shared Device Detected",
          description: result.deviceSharingWarning.message,
          variant: "default",
          className: "bg-yellow-50 border-yellow-400 text-yellow-900 dark:bg-yellow-900/20 dark:border-yellow-700 dark:text-yellow-200",
          duration: 10000,
        })
      }

      setLatenessReason("")
      setPendingCheckInData(null)

      // Refetch to verify check-in was recorded
      setTimeout(() => {
        fetchTodayAttendance()
      }, 500)
    } catch (err) {
      console.error("[v0] Check-in error:", err)
      throw err
    } finally {
      setIsCheckingIn(false)
      setIsCheckInProcessing(false)
      setRecentCheckIn(false)
    }
  }


  const reasonFieldHint = "Please briefly explain your reason."
  const reasonLiveStatus = (value: string | null | undefined) => {
    const safeValue = String(value ?? "")
    if (hasExcessiveConsecutiveWhitespace(safeValue)) {
      return { ok: false, text: "Please write a clear reason." }
    }
    if (hasRepeatedConsecutiveCharacters(safeValue)) {
      return { ok: false, text: "Please write a clear reason." }
    }
  const letters = safeValue.replace(/[^a-z]/gi, "").length
  if (letters >= 8) return { ok: true, text: "Ready to submit." }
    return { ok: false, text: safeValue.trim() ? "Please add a little more detail." : "Please enter a reason." }
  }

  const handleEarlyCheckoutConfirm = async () => {
    let normalizedEarlyReason = ""
    const earlyReason = String(earlyCheckoutReason || "")
    if (earlyCheckoutReasonRequired || earlyReason.trim().length > 0) {
      const reasonValidation = validateAttendanceReason(earlyReason, "Early checkout reason")
      if (earlyCheckoutReasonRequired && !reasonValidation.ok) {
        setFlashMessage({
          message: reasonValidation.error || "Please provide a valid reason for early checkout before proceeding.",
          type: "error",
        })
        return
      }
      if (!earlyCheckoutReasonRequired && earlyReason.trim().length > 0 && !reasonValidation.ok) {
        setFlashMessage({
          message: reasonValidation.error || "If you provide a reason, it must be detailed and meaningful.",
          type: "error",
        })
        return
      }
      if (reasonValidation.ok) normalizedEarlyReason = reasonValidation.normalized
    }

    const prover = String(earlyCheckoutProvedBy || "").trim()

    setShowEarlyCheckoutDialog(false)
    setIsLoading(true)

    try {
      const { location, nearestLocation } = pendingCheckoutData

      // Use optimized checkout function with reason and prover
      await performCheckoutAPI(location, nearestLocation, normalizedEarlyReason, prover || null, false, loginIssueRecoveryCheckout)
    } catch (error) {
      console.error("[v0] Early checkout error:", error)
      setFlashMessage({
        message: error instanceof Error ? error.message : "Failed to check out. Please try again.",
        type: "error",
      })
    }
  }
  
  const handleEarlyCheckoutCancel = () => {
    // Close the early checkout dialog and reset related state
    setShowEarlyCheckoutDialog(false)
    setEarlyCheckoutReason("")
    setEarlyCheckoutProvedBy("")
    setPendingCheckoutData(null)
    setIsLoading(false)
  }

  const handleOffPremisesCheckoutConfirm = async () => {
    if (!pendingOffPremisesCheckoutData) return
    const isDirectCheckout = pendingOffPremisesIsDirectCheckout
    const reasonValidation = isDirectCheckout
      ? { ok: true, normalized: "", error: null }
      : validateAttendanceReason(offPremisesCheckoutReason, "Off-premises checkout reason")
    if (!reasonValidation.ok) {
      toast({ title: "Reason required", description: "Please add a clear reason for checking out off-premises.", variant: "destructive" })
      return
    }
    const { location, nearestLocation: nearestLocFromDialog } = pendingOffPremisesCheckoutData
    setShowOffPremisesCheckoutDialog(false)
    setPendingOffPremisesIsDirectCheckout(false)
    setPendingOffPremisesCheckoutData(null)
    if (isDirectCheckout) {
      setIsLoading(true)
      try {
        await performCheckoutAPI(location, nearestLocFromDialog, "", null, false, false)
        void fetch("/api/attendance/check-in-outside-request", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            current_location: { latitude: location.latitude, longitude: location.longitude, accuracy: location.accuracy ?? 10, name: nearestLocFromDialog?.name || `${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}` },
            device_info: getDeviceInfo(),
            reason: "Auto-approved direct off-premises checkout after approved remote start",
            request_type: "checkout_direct",
            auto_approved: true,
          }),
        }).catch(() => {})
      } catch (err) {
        setFlashMessage({ message: err instanceof Error ? err.message : "Check-out failed.", type: "error", actions: [{ label: "Retry", onClick: handleCheckOut, variant: "outline" as const }] })
      }
      setOffPremisesCheckoutReason("")
      setIsLoading(false)
      return
    }
    setIsLoading(true)

    try {
      // Check auth FIRST before any slow network calls
      const supabase = createClient()
      let currentUser: any = null

      try {
        const {
          data: { user },
        } = await supabase.auth.getUser()
        currentUser = user
      } catch (getUserError) {
        console.warn("[v0] getUser() failed during off-premises check-out:", getUserError)
      }

      if (!currentUser?.id) {
        try {
          const {
            data: { user: refreshedUser },
            error: refreshError,
          } = await supabase.auth.refreshSession()
          if (refreshError) {
            console.warn("[v0] refreshSession() returned error during off-premises check-out:", refreshError)
          }
          currentUser = refreshedUser ?? null
        } catch (refreshError) {
          console.warn("[v0] refreshSession() threw during off-premises check-out:", refreshError)
        }
      }

      // Fallback to already loaded profile id when auth helpers are temporarily inconsistent.
      if (!currentUser?.id && userProfile?.id) {
        currentUser = { id: userProfile.id }
      }

      if (!currentUser?.id) {
        throw new Error("Session expired. Please refresh the page and log in again.")
      }

      let locationName = "Unknown Location"
      let locationDisplayName = ""
      try {
        const geoResult = await Promise.race([
          reverseGeocode(location.latitude, location.longitude),
          new Promise<null>((_, reject) => setTimeout(() => reject(new Error("geocode timeout")), 2500)),
        ])
        if (geoResult) {
          locationName = (geoResult as any).address || (geoResult as any).display_name || "Unknown Location"
          locationDisplayName = (geoResult as any).display_name || locationName
        } else {
          locationName = `${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}`
          locationDisplayName = locationName
        }
      } catch {
        locationName = `${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}`
        locationDisplayName = locationName
      }

      const offGridHoursBeforeRequest = offGridSince
        ? Number(((getSystemNow().getTime() - offGridSince.getTime()) / (1000 * 60 * 60)).toFixed(2))
        : null

      const payload = {
        current_location: {
          latitude: location.latitude,
          longitude: location.longitude,
          accuracy: location.accuracy,
          name: locationName,
          display_name: locationDisplayName,
        },
        device_info: getDeviceInfo(),
        user_id: currentUser.id,
        reason: reasonValidation.normalized,
        request_type: "checkout",
        off_grid_hours_before_request: offGridHoursBeforeRequest,
        off_grid_started_at: offGridSince ? offGridSince.toISOString() : null,
      }

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 30_000)

      const response = await fetch("/api/attendance/check-in-outside-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }).finally(() => {
        clearTimeout(timeoutId)
      })

      let result: any = {}
      let rawBody: string | null = null
      try {
        rawBody = await response.text()
        try {
          result = rawBody ? JSON.parse(rawBody) : {}
        } catch {
          // Non-JSON response can happen on proxy/dev errors; keep raw text for diagnostics.
        }
      } catch {
        // If body read fails, we still surface HTTP status below.
      }

      if (!response.ok) {
        const errMsg = result?.error || result?.message || rawBody || `HTTP ${response.status}`
        throw new Error(errMsg)
      }

      if (result && (result.success === false || !result.request_id)) {
        throw new Error(result.error || result.message || "Request was not successful")
      }

      setFlashMessage({
        message: "Off-premises check-out request sent. Your department head/supervisor has been notified.",
        type: "success",
      })

      toast({
        title: "Request Sent",
        description: "Your off-premises check-out request is pending approval by your supervisors.",
        className: "border-emerald-400 bg-emerald-50 text-emerald-900",
      })

      setHasPendingOffPremisesRequest(true)
      setTimeout(() => {
        fetchTodayAttendance()
      }, 1500)
    } catch (error) {
      const timedOut = (error as any)?.name === "AbortError" || (error as any)?.name === "TimeoutError"
      if (!timedOut) console.error("[v0] Off-premises checkout error:", error)
      const message =
        timedOut
          ? "Request timed out after 30 seconds. Please check your internet and try again."
          : error instanceof Error
            ? error.message
            : "Failed to check out. Please try again."
      void logAttendanceFailure({
        attemptType: "offpremises_checkout",
        failureMessage: message,
        latitude: location?.latitude ?? null,
        longitude: location?.longitude ?? null,
        accuracy: location?.accuracy ?? null,
      })
      setFlashMessage({
        message,
        type: "error",
      })
    } finally {
      setOffPremisesCheckoutReason("")
      setIsLoading(false)
    }
  }
  const handleLatenessConfirm = async () => {
  const reasonValidation = validateAttendanceReason(latenessReason, "Late arrival reason")
  if (!isExemptFromAttendanceReasons(userProfile?.role) && !reasonValidation.ok) {
      setFlashMessage({
        message: reasonValidation.error || "Please provide a valid reason for your late arrival before proceeding.",
        type: "error",
      })
      return
    }
    
    const latenessProver = String(latenessProvedBy || "").trim()

    setShowLatenessDialog(false)
    setIsCheckingIn(true)

    try {
      const { location, nearestLocation } = pendingCheckInData

      // Use optimized check-in function with reason and prover
      await performCheckInAPI(location, nearestLocation, reasonValidation.normalized, latenessProver || null)
    } catch (error) {
      console.error("[v0] Late check-in error:", error)
      setFlashMessage({
        message: error instanceof Error ? error.message : "Failed to check in. Please try again.",
        type: "error",
      })
    }
  }

  const handleLatenessCancel = () => {
    setShowLatenessDialog(false)
    setLatenessReason("")
    setLatenessProvedBy("")
    setPendingCheckInData(null)
    setIsCheckingIn(false)
    setIsCheckInProcessing(false)
    setRecentCheckIn(false)
  }

  const getFormattedCheckoutTime = () => {
    const assignedLoc = realTimeLocations?.find(loc => loc.id === userProfile?.assigned_location_id)
    const checkOutTime = assignedLoc?.check_out_end_time || "17:00"
    const [hours, minutes] = checkOutTime.split(":").map(Number)
    const period = hours >= 12 ? "PM" : "AM"
    const displayHours = hours % 12 || 12
    const formattedTime = `${displayHours}:${minutes.toString().padStart(2, '0')} ${period}`
    const locationName = assignedLoc?.name || "your location"
    return `You are checking out before the standard ${formattedTime} end time for ${locationName}`
  }

  const handleRefreshLocations = async () => {
    setIsLoading(true)
    setError(null)
    try {
      console.log("[v0] Manually refreshing location...")
      const { location, error: locationError } = await safeGetCurrentLocation()

      if (!location) {
        const errorMessage = locationError?.message || "Unable to access location. Please enable GPS or use QR code option."
        console.warn("[v0] Failed to refresh location:", errorMessage)
        setError(errorMessage)
        setLocationPermissionStatus({ granted: false, message: errorMessage })
        setLocationPermissionStatusSimplified({ granted: false, message: errorMessage })
        setShowLocationHelp(true)
        return
      }

      setUserLocation(location)

      if (location.accuracy > 1000) {
        setError(
          `GPS accuracy is critically poor (${(location.accuracy / 1000).toFixed(1)}km) - Use QR code for reliable attendance.`,
        )
      } else if (location.accuracy > 500) {
        setError(`GPS accuracy is poor (${Math.round(location.accuracy)}m). Consider using QR code for best results.`)
      } else {
        setSuccess(`Location refreshed successfully. Accuracy: ${Math.round(location.accuracy)}m`)
        setTimeout(() => setSuccess(null), 3000)
      }

      setLocationPermissionStatus({ granted: true, message: "Location access granted" })
      setLocationPermissionStatusSimplified({ granted: true, message: "Location access granted" })
      console.log("[v0] Location refreshed successfully")
    } catch (error) {
      console.error("[v0] Failed to refresh location:", error)
      const errorMessage =
        error instanceof Error ? error.message : "Unable to access location. Please enable GPS or use QR code option."
      setError(errorMessage)
      setLocationPermissionStatus({ granted: false, message: errorMessage })
      setLocationPermissionStatusSimplified({ granted: false, message: errorMessage })
      setShowLocationHelp(true)
    } finally {
      setIsLoading(false)
    }
  }

  const checkInDate = localTodayAttendance?.check_in_time
    ? new Date(localTodayAttendance.check_in_time).toISOString().split("T")[0]
    : null

  const isFromPreviousDay = checkInDate && checkInDate !== currentDate

  const isCheckedIn = localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time && !isFromPreviousDay
  const isCheckedOut = localTodayAttendance?.check_out_time
  const isCompletedForDay =
  localTodayAttendance?.check_in_time && localTodayAttendance?.check_out_time && !isFromPreviousDay

  // A late-arrival reason belongs only to the pending check-in flow. If attendance
  // has already been recorded or completed, never leave a stale dialog on screen.
  useEffect(() => {
    if ((isCheckedIn || isCompletedForDay) && showLatenessDialog) {
      setShowLatenessDialog(false)
      setPendingCheckInData(null)
      setLatenessReason("")
      setLatenessProvedBy("")
    }
  }, [isCheckedIn, isCompletedForDay, showLatenessDialog])
  
  const defaultMode = canCheckInButton ? "checkin" : canCheckOutButton ? "checkout" : null

  const handleLocationSelect = (location: GeofenceLocation) => {
    console.log("Location selected:", location.name)
    // Logic to handle location selection, e.g., pre-filling a form or triggering an action
  }

  return (
    <div className={cn("space-y-6", className)}>
      {showAnnualLeavePrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="annual-leave-prompt-title">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-background shadow-2xl">
            <div className="flex items-center gap-4 bg-primary px-6 py-5 text-primary-foreground">
              <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-primary-foreground/15">
                <CheckCircle2 className="size-6" aria-hidden="true" />
              </div>
              <div>
                <p className="text-sm font-medium text-primary-foreground/75">Attendance recorded</p>
                <h2 id="annual-leave-prompt-title" className="text-xl font-semibold">Plan your annual leave</h2>
              </div>
            </div>
            <div className="flex flex-col gap-5 p-6">
              <p className="text-sm leading-6 text-muted-foreground">Your check-in is complete. Annual leave submissions are now open—submit your plan early to support timely review and leave grant payment processing.</p>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
                <p className="font-semibold">Annual leave submission reminder</p>
                <p className="mt-1 leading-5">Please submit your 2027 annual leave plan by December 14, 2026.</p>
              </div>
              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <Button variant="outline" onClick={() => setShowAnnualLeavePrompt(false)}>Remind me later</Button>
                <Button onClick={() => router.push("/dashboard/leave-management?tab=leave-planning")} className="bg-amber-600 text-white hover:bg-amber-700">Submit annual leave plan</Button>
              </div>
            </div>
          </div>
        </div>
      )}
      {flashMessage && (
        <Card className={cn("mb-4 shadow-sm", flashMessage.type === 'success' ? 'border-l-4 border-l-emerald-500 bg-emerald-50 dark:bg-emerald-900/40' : flashMessage.type === 'error' ? 'border-l-4 border-l-rose-500 bg-rose-50 dark:bg-rose-900/40' : flashMessage.type === 'warning' ? 'border-l-4 border-l-amber-500 bg-amber-50 dark:bg-amber-900/40' : 'border-l-4 border-l-blue-400 bg-blue-50 dark:bg-blue-900/30')}>
          <CardContent className="p-4">
            <div className="flex items-start gap-3">
              <div className={cn("flex-shrink-0 rounded-full p-2 mt-0.5", flashMessage.type === 'success' ? 'bg-emerald-100 dark:bg-emerald-800/50' : flashMessage.type === 'error' ? 'bg-rose-100 dark:bg-rose-800/50' : flashMessage.type === 'warning' ? 'bg-amber-100 dark:bg-amber-800/50' : 'bg-blue-100 dark:bg-blue-800/50')}>
                {flashMessage.type === 'success' ? <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-300" /> : flashMessage.type === 'error' ? <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-300" /> : flashMessage.type === 'warning' ? <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-300" /> : <Info className="h-4 w-4 text-blue-600 dark:text-blue-300" />}
              </div>
              <div className="flex-1 min-w-0">
                <p className={cn("text-sm font-semibold", flashMessage.type === 'success' ? 'text-emerald-900 dark:text-emerald-100' : flashMessage.type === 'error' ? 'text-rose-900 dark:text-rose-100' : flashMessage.type === 'warning' ? 'text-amber-900 dark:text-amber-100' : 'text-blue-900 dark:text-blue-100')}>
                  {flashMessage.type === 'success' ? 'Success' : flashMessage.type === 'error' ? 'Action Required' : flashMessage.type === 'warning' ? 'Notice' : 'Info'}
                </p>
                <p className={cn("text-xs mt-0.5 leading-relaxed", flashMessage.type === 'success' ? 'text-emerald-800 dark:text-emerald-200' : flashMessage.type === 'error' ? 'text-rose-800 dark:text-rose-200' : flashMessage.type === 'warning' ? 'text-amber-800 dark:text-amber-200' : 'text-blue-800 dark:text-blue-200')}>{flashMessage.message}</p>
                {flashMessage.actions && flashMessage.actions.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-3">
                    {flashMessage.actions.map((action, idx) => (
                      <Button
                        key={idx}
                        size="sm"
                        variant={action.variant === "destructive" ? "destructive" : "outline"}
                        onClick={() => { setFlashMessage(null); action.onClick() }}
                        className={cn("h-7 text-xs font-medium", flashMessage.type === 'error' ? 'border-rose-300 text-rose-800 hover:bg-rose-100 dark:border-rose-700 dark:text-rose-200' : 'border-amber-300 text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200')}
                      >
                        {action.label}
                      </Button>
                    ))}
                    <Button size="sm" variant="ghost" onClick={() => setFlashMessage(null)} className="h-7 text-xs text-muted-foreground">Dismiss</Button>
                  </div>
                )}
              </div>
              <Button variant="ghost" size="sm" onClick={() => setFlashMessage(null)} className="h-6 w-6 p-0 rounded-full flex-shrink-0 text-muted-foreground hover:text-foreground -mt-1 -mr-1">✕</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {hasPendingOffPremisesRequest && !localTodayAttendance?.check_in_time && (
        <Alert className="mb-4 bg-amber-50 border-amber-200">
          <AlertTitle className="text-amber-800">Off‑Premises Request Pending</AlertTitle>
          <AlertDescription className="text-amber-700">
            Your request has been submitted successfully. You have sent an off‑premises check‑in request for today. Please wait for your supervisor to review and approve it. You will not be able to submit another request until a decision has been made.
          </AlertDescription>
        </Alert>
      )}

      {isCompletedForDay && (
        <div className="rounded-lg border-2 border-emerald-500 bg-gradient-to-br from-emerald-50 via-green-50 to-teal-50 dark:from-emerald-950/30 dark:via-green-950/30 dark:to-teal-950/30 p-6 shadow-lg">
          <div className="flex items-center gap-3 mb-4">
            <div className="h-12 w-12 rounded-full bg-emerald-500 flex items-center justify-center">
              <CheckCircle2 className="h-7 w-7 text-white" />
            </div>
            <div>
              <h3 className="text-xl font-bold text-emerald-900 dark:text-emerald-100">✅ Attendance Complete!</h3>
              <p className="text-sm text-emerald-700 dark:text-emerald-300 font-medium">
                Your work session has been successfully recorded
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-white/60 dark:bg-black/30 rounded-lg p-4 border border-emerald-200 dark:border-emerald-800">
            <div className="bg-white/50 dark:bg-gray-900/50 rounded-lg p-3">
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">Check-In Time</p>
              <p className="text-sm font-semibold text-gray-900 dark:text-white">
                {new Date(localTodayAttendance.check_in_time).toLocaleTimeString("en-US", {
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: true,
                })}
              </p>
              <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-1">
                📍 {localTodayAttendance.check_in_location_name}
              </p>
            </div>

            <div className="bg-white/50 dark:bg-gray-900/50 rounded-lg p-3">
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">Check-Out Time</p>
              <p className="text-sm font-semibold text-gray-900 dark:text-white">
                {new Date(localTodayAttendance.check_out_time).toLocaleTimeString("en-US", {
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: true,
                })}
              </p>
              {checkoutDisplayLocation && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-1">
                  {checkoutDisplayLocation}
                </p>
              )}
            </div>

            <div className="bg-white/50 dark:bg-gray-900/50 rounded-lg p-3">
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">Work Hours</p>
              <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                {localTodayAttendance.work_hours?.toFixed(2) || "0.00"} hours
              </p>
            </div>

            <div className="bg-white/50 dark:bg-gray-900/50 rounded-lg p-3">
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">Status</p>
              <p className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">Completed for Today</p>
            </div>
          </div>

          {refreshTimer !== null && refreshTimer > 0 && (
            <div className="mt-4 text-center text-sm text-emerald-700 dark:text-emerald-300">
              Status will refresh in {Math.floor(refreshTimer / 60)}:{(refreshTimer % 60).toString().padStart(2, "0")}
            </div>
          )}

          <div className="mt-4 text-center">
            <p className="text-sm text-emerald-800 dark:text-emerald-200 font-medium">
              🎉 Great work today! Your attendance has been successfully recorded.
            </p>
            <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-1">
              You can view your full attendance history in the reports section.
            </p>
          </div>
        </div>
      )}

      {pendingDeviceSharingWarning && !(localTodayAttendance as any)?.device_sharing_warning && (
        <Alert className="bg-yellow-50 border-yellow-400 dark:bg-yellow-900/60 dark:border-yellow-500/50 mb-4">
          <AlertTriangle className="h-5 w-5 text-yellow-600 dark:text-yellow-300" />
          <AlertTitle className="text-yellow-800 dark:text-yellow-100 font-semibold">
            ⚠️ Shared Device Detected
          </AlertTitle>
          <AlertDescription className="text-yellow-700 dark:text-yellow-200">
            {pendingDeviceSharingWarning}
          </AlertDescription>
        </Alert>
      )}

      {(localTodayAttendance as any)?.device_sharing_warning && (
        <Alert className="bg-yellow-50 border-yellow-400 dark:bg-yellow-900/60 dark:border-yellow-500/50 mb-4">
          <AlertTriangle className="h-5 w-5 text-yellow-600 dark:text-yellow-300" />
          <AlertTitle className="text-yellow-800 dark:text-yellow-100 font-semibold">
            ⚠️ Shared Device Detected
          </AlertTitle>
          <AlertDescription className="text-yellow-700 dark:text-yellow-200">
            {(localTodayAttendance as any).device_sharing_warning}
          </AlertDescription>
        </Alert>
      )}


      {/* Time Restriction Warning — only shown for check-in restriction */}
      {timeRestrictionWarning && timeRestrictionWarning.type === 'checkin' && (
        <Alert className="bg-red-50 border-red-200 dark:bg-red-900/30 dark:border-red-500/30">
          <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400" />
          <AlertTitle className="text-red-800 dark:text-red-200 font-semibold">
            Check-In Window Closed
          </AlertTitle>
          <AlertDescription className="text-red-700 dark:text-red-300">
            Regular check-in is only allowed before {getCheckInDeadline()}. If you are on official duty outside your registered location, click "Check In Outside Premises" to request manager confirmation.
            <br />
            <small className="text-red-600 dark:text-red-400 mt-2 block">
              Please use the "Check In Outside Premises" button to request manager confirmation if you are working outside your registered location.
            </small>
          </AlertDescription>
        </Alert>
      )}

      {/* Actions Section */}
      {!isCompletedForDay && (
        <Card className={cn("w-full", className)}>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  {localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time
                    ? "Today's Attendance"
                    : localTodayAttendance?.check_out_time
                      ? "Attendance Complete"
                      : "Today's Attendance"}
                </CardTitle>
                <CardDescription>Record your check-in and check-out for today</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Active Session Timer - Show when checked in but not checked out */}
            {localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time && (
              (() => {
                const checkInLocationData = realTimeLocations?.find(
                  (loc) => loc.id === localTodayAttendance.check_in_location_id
                )
                // Consider them off-premises only while still out of range; once locationValidation allows checkout we revert to normal
                return (
                  <ActiveSessionTimer
                    checkInTime={localTodayAttendance.check_in_time}
                    checkInLocation={checkInLocationData?.name || "Unknown Location"}
                    checkOutLocation={assignedLocationInfo?.name}
                    minimumWorkMinutes={MINIMUM_OFF_PREMISES_CHECKOUT_HOURS * 60}
                    locationCheckInTime={checkInLocationData?.check_in_start_time}
                    locationCheckOutTime={checkInLocationData?.check_out_end_time}
                    onCheckOut={handleCheckOut}
                    canCheckOut={Boolean(locationValidation?.canCheckOut || checkoutPolicyBypass)}
                    allowImmediateCheckout={Boolean(locationValidation?.canCheckOut || checkoutPolicyBypass)}
                    isCheckingOut={isLoading}
                    userDepartment={userProfile?.departments}
                    userRole={userProfile?.role}
                    runtimeConfig={{
                      latenessReasonDeadline: runtimeFlags.latenessReasonDeadline,
                      checkoutCutoffTime: runtimeFlags.checkoutCutoffTime,
                      exemptPrivilegedRolesFromReason: runtimeFlags.exemptPrivilegedRolesFromReason,
                    }}
                    getNow={getSystemNow}
                  />
                )
              })()
            )}

            {/* Check-in/Check-out Buttons */}
            <div className="space-y-4">
              {!localTodayAttendance?.check_in_time && (
                <>
                  <div className="grid grid-cols-1 gap-3">
                    {/* While location is resolving, show both options; once resolved, keep only the valid one. */}
                    {showRegularCheckInButton && (
                    <Button
                      onClick={handleCheckIn}
                      disabled={
                        !canCheckInButton || isCheckingIn || isProcessing || isLoading || !canCheckInAtTime(getSystemNow(), userProfile?.departments, userProfile?.role) || hasPendingOffPremisesRequest
                      }
                      className="bg-blue-600 hover:bg-blue-700 text-white shadow-lg relative overflow-hidden group disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-blue-600"
                      size="lg"
                      title={!canCheckInAtTime(getSystemNow(), userProfile?.departments, userProfile?.role) ? `Check-in only allowed before ${getCheckInDeadline()}` : "Check in to your assigned location"}
                    >
                      <div className="absolute inset-0 bg-gradient-to-r from-blue-600 to-cyan-600 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                      <div className="relative z-10 flex items-center justify-center w-full">
                        {isCheckingIn ? (
                          <>
                            <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                            {checkingMessage || "Checking In..."}
                          </>
                    ) : (
                      <>
                        <LogIn className="mr-2 h-5 w-5" />
                        Check In
                      </>
                    )}
                      </div>
                    </Button>
                    )}
                    
                    {showOffPremisesCheckInButton && (
                      <Button
                        onClick={handleCheckInOutsidePremises}
                        disabled={isCheckingIn || isProcessing || hasPendingOffPremisesRequest || isResolvingCheckInRange}
                        variant="outline"
                        className="border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-600 dark:text-amber-400 dark:hover:bg-amber-950"
                        size="lg"
                      >
                        {isCheckingIn ? (
                          <>
                            <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                            Requesting...
                          </>
                        ) : (
                          <>
                            <MapPin className="mr-2 h-5 w-5" />
                            {isResolvingCheckInRange ? "Checking location..." : "Check In Outside Premises"}
                          </>
                        )}
                      </Button>
                    )}
                  </div>

                  {manualCheckInFallbackEnabled && (
                    <Alert className="border-red-300 bg-red-50 dark:border-red-700 dark:bg-red-950/40">
                      <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400" />
                      <AlertTitle className="text-red-800 dark:text-red-200 font-semibold text-base">
                        Automatic check-in failed — Manual check-in required
                      </AlertTitle>
                      <AlertDescription className="text-red-700 dark:text-red-300 space-y-3 mt-2">
                        <p className="text-sm">
                          We were unable to check you in automatically. Please use the manual option below to record your attendance now.
                        </p>
                        <Button
                          onClick={() => {
                            setShowLocationCodeDialog(true)
                          }}
                          className="w-full bg-red-600 hover:bg-red-700 text-white shadow-md"
                          size="lg"
                          disabled={isCheckingIn || isProcessing || isLoading}
                        >
                          <LogIn className="mr-2 h-5 w-5" />
                          Check In Now (Manual)
                        </Button>
                        <p className="text-xs text-red-500 dark:text-red-400">
                          Select your location from the list or enter the location code shown at your work site.
                        </p>
                      </AlertDescription>
                    </Alert>
                  )}
                </>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {overnightOpenAttendance && !overnightAttendanceConfirmed && !localTodayAttendance?.check_in_time && (
  <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
    <Card className="w-full max-w-md shadow-2xl">
      <CardHeader>
          <CardTitle>Open attendance session</CardTitle>
          <CardDescription>
            You checked in on {new Date(overnightOpenAttendance.check_in_time).toLocaleDateString()} at {new Date(overnightOpenAttendance.check_in_time).toLocaleTimeString()}. Are you still on duty?
          </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 sm:flex-row sm:justify-end">
        {isOvernightShiftDept(userProfile?.departments) && (
          <Button
            onClick={() => {
              setLocalTodayAttendance(overnightOpenAttendance)
              setOvernightAttendanceConfirmed(true)
              setFlashMessage({ message: "You are staying checked in. Check out when your duty at the post ends.", type: "info" })
            }}
          >
            Still at post
          </Button>
        )}
        <Button
          variant="outline"
          onClick={() => {
            localTodayAttendanceRef.current = overnightOpenAttendance
            setLocalTodayAttendance(overnightOpenAttendance)
            setOvernightAttendanceConfirmed(true)
            window.setTimeout(() => void handleCheckOut(), 0)
          }}
        >
          Check out
        </Button>
      </CardContent>
    </Card>
  </div>
  )}

  {showOffPremisesReasonDialog && !hasPendingOffPremisesRequest && !localTodayAttendance?.check_in_time && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className="w-full max-w-md">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-blue-600">
                <MapPin className="h-5 w-5" />
                Off-Premises Request
              </CardTitle>
              <CardDescription>
                Please tell us why you are working off-premises. If GPS or location accuracy is the issue, include your current GPS coordinates (latitude and longitude) in the reason so the location can be checked and corrected.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="offpremises-reason">Reason *</Label>
                <textarea
                  id="offpremises-reason"
                  value={offPremisesReason}
                  onChange={(e) => setOffPremisesReason(e.target.value)}
                  placeholder="Describe your off-premises duty."
                  className="w-full min-h-[100px] p-3 border rounded-md resize-none focus:ring-2 focus:ring-primary focus:border-transparent"
                  maxLength={500}
                />
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  {reasonLiveStatus(offPremisesReason).text}
                </p>
              </div>

              <div className="flex gap-2">
                <Button
                  onClick={() => {
                    setShowOffPremisesReasonDialog(false)
                    setPendingOffPremisesLocation(null)
                    setOffPremisesReason("")
                  }}
                  variant="outline"
                  className="flex-1 bg-transparent"
                  disabled={isCheckingIn}
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleSendOffPremisesRequest}
                  className="flex-1 bg-blue-600 hover:bg-blue-700"
                  disabled={isCheckingIn || !reasonLiveStatus(offPremisesReason).ok}
                >
                  {isCheckingIn ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Sending...
                    </>
                  ) : (
                    "Send Request"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {showOffPremisesCheckoutDialog && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center z-50 p-4">
          <Card className="w-full max-w-md rounded-2xl shadow-2xl">
            <CardContent className="p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className={cn("rounded-full p-2.5 shrink-0", pendingOffPremisesIsDirectCheckout ? "bg-emerald-100 dark:bg-emerald-900/40" : "bg-orange-100 dark:bg-orange-900/40")}>
                  <LogOut className={cn("h-5 w-5", pendingOffPremisesIsDirectCheckout ? "text-emerald-600 dark:text-emerald-400" : "text-orange-600 dark:text-orange-400")} />
                </div>
                <div>
                  <h3 className="font-semibold text-base">
                    {pendingOffPremisesIsDirectCheckout ? "Check Out Off-Premises" : "Out-of-Range Check-Out — Reason Required"}
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {pendingOffPremisesIsDirectCheckout
                      ? "Confirm that you have finished your off-premises duty."
                      : "Please tell us why you are checking out off-premises."}
                  </p>
                </div>
              </div>
              <div className={cn("rounded-lg px-3 py-2 text-xs font-medium flex items-center gap-2", pendingOffPremisesIsDirectCheckout ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800" : "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800")}>
                {pendingOffPremisesIsDirectCheckout ? (
                  <><CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Ready to check out.</>
                ) : (
                  <><Info className="h-3.5 w-3.5 shrink-0" /> We will notify you when approved.</>
                )}
              </div>
              {!pendingOffPremisesIsDirectCheckout && (
                <div className="space-y-1.5">
                  <Label htmlFor="offpremises-checkout-reason" className="text-sm font-medium">
                    Why are you not within your registered location? <span className="text-red-500">*</span>
                  </Label>
                  <textarea
                    id="offpremises-checkout-reason"
                    value={offPremisesCheckoutReason}
                    onChange={(e) => setOffPremisesCheckoutReason(e.target.value)}
                  placeholder="Describe your off-premises duty. If GPS is inaccurate, include your current coordinates, for example: Latitude 5.6037, Longitude -0.1870."
                    className="w-full min-h-[110px] p-3 text-sm border rounded-xl resize-none bg-muted/40 focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition"
                    maxLength={600}
                    autoFocus
                  />
                  {(() => {
                    const status = reasonLiveStatus(offPremisesCheckoutReason)
                    return (
                      <p className={`text-xs ${status.ok ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'}`}>
                        {status.text}
                      </p>
                    )
                  })()}
                </div>
              )}
              <div className="flex gap-2 pt-1">
                <Button
                  onClick={() => { setShowOffPremisesCheckoutDialog(false); setPendingOffPremisesCheckoutData(null); setPendingOffPremisesIsDirectCheckout(false); setOffPremisesCheckoutReason("") }}
                  variant="outline"
                  className="flex-1"
                  disabled={isLoading}
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleOffPremisesCheckoutConfirm}
                  className={cn("flex-1 text-white", pendingOffPremisesIsDirectCheckout ? "bg-emerald-600 hover:bg-emerald-700" : "bg-orange-600 hover:bg-orange-700")}
                  disabled={isLoading || (!pendingOffPremisesIsDirectCheckout && !reasonLiveStatus(offPremisesCheckoutReason).ok)}
                >
                  {isLoading ? (
                    <><Loader2 className="mr-2 h-4 w-4 animate-spin" />{pendingOffPremisesIsDirectCheckout ? "Checking out..." : "Sending..."}</>
                  ) : pendingOffPremisesIsDirectCheckout ? (
                    <><LogOut className="mr-2 h-4 w-4" />Check Out Now</>
                  ) : (
                    "Send Request"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

{/* Off-grid notice for active session — shown below the session timer card */}
            {localTodayAttendance?.check_in_time && !localTodayAttendance?.check_out_time && checkoutTimeReached && !locationValidation?.canCheckOut && offGridSince && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 mt-1">
                <div className="flex items-start gap-2.5">
                  <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-amber-800 dark:text-amber-300">
                      Outside approved range for{" "}
                      <strong>
                        {(() => {
                          const mins = Math.floor((getSystemNow().getTime() - offGridSince.getTime()) / 60000)
                          const h = Math.floor(mins / 60)
                          const m = mins % 60
                          return h > 0 ? `${h}h ${m}m` : `${m} min`
                        })()}
                      </strong>
                      {workedHoursForCheckoutPolicy >= 5
                        ? " — You've worked 5+ hours. Tap below to check out off-premises directly."
                        : ". Return within range or continue working until 5 hours to check out off-premises."}
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleCheckOut}
                      disabled={isLoading}
                      className="mt-2 h-7 text-xs border-amber-400 text-amber-900 hover:bg-amber-100 dark:border-amber-600 dark:text-amber-200"
                    >
                      <LogOut className="h-3 w-3 mr-1" />
                      {workedHoursForCheckoutPolicy >= 5 ? "Check Out Off-Premises" : "Request Check-Out"}
                    </Button>
                  </div>
                </div>
              </div>
            )}


      {/* Refresh Status Card */}
      <Card>
        <CardContent className="pt-6">
          <div className="space-y-4">
            <Button
              onClick={handleRefreshLocations}
              variant="secondary"
              size="lg"
              className="w-full h-12 md:h-14"
              disabled={isLoading || isCheckingIn}
            >
              <RefreshCw className={`h-5 w-5 md:h-6 md:w-6 mr-2 ${isLoading ? "animate-spin" : ""}`} />
              Refresh Attendance Status
            </Button>
            <p className="text-xs md:text-sm text-muted-foreground text-center">
              Click to manually update your attendance status if the buttons don't change after check-in/check-out
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-xl md:text-2xl">Device & Activity Summary</CardTitle>
          <p className="text-sm text-muted-foreground">Current device and recent attendance history</p>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Current Device Information */}
          <div className="rounded-lg border bg-muted/30 p-4 md:p-6">
            <div className="flex items-start gap-4">
              <div className="rounded-full bg-primary/10 p-3">
                <Laptop className="h-6 w-6 text-primary" />
              </div>
              <div className="flex-1 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-lg">Current Device</h3>
                  <Badge variant="outline" className="bg-green-500/10 text-green-700 dark:text-green-400 border-green-500/20">
                    Active
                  </Badge>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">Device Type</p>
                    <p className="text-sm font-medium">{deviceInfo.device_type || 'Desktop'}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">Device Name</p>
                    <p className="text-sm font-medium">{deviceInfo.device_name || 'Windows PC'}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">Device ID</p>
                    <p className="text-sm font-mono text-xs">{deviceInfo.device_id || 'N/A'}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">Browser</p>
                    <p className="text-sm font-medium truncate">{deviceInfo.browser_info?.split(' ')[0] || 'Unknown'}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Recent Activity History (Last 2 Days) */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-lg">Recent Activity</h3>
              <Badge variant="secondary" className="text-xs">Last 2 Days</Badge>
            </div>
            
            <DeviceActivityHistory userId={userProfile?.id} />
          </div>
        </CardContent>
      </Card>

      {showCodeEntry && (
        <LocationCodeDialog
          open={showCodeEntry}
          onClose={() => setShowCodeEntry(false)}
          locations={realTimeLocations || []}
          userLocation={userLocation}
          onCheckIn={handleManualCheckInSuccess}
          onCheckOut={handleCheckOut}
          canCheckIn={canCheckInButton}
          canCheckOut={canCheckOutButton}
          isCheckedIn={isCheckedIn}
        />
      )}

      {showLocationCodeDialog && (
        <LocationCodeDialog
          open={showLocationCodeDialog}
          onClose={() => setShowLocationCodeDialog(false)}
          locations={realTimeLocations || []}
          userLocation={userLocation}
          onCheckIn={handleManualCheckInSuccess}
          onCheckOut={handleCheckOut}
          canCheckIn={canCheckInButton}
          canCheckOut={canCheckOutButton}
          isCheckedIn={isCheckedIn}
        />
      )}

      {showScanner && (
        <QRScannerDialog
          open={showScanner}
          onClose={() => setShowScanner(false)}
          mode={defaultMode}
          userLocation={userLocation}
        />
      )}

      {showEarlyCheckoutDialog && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center z-50 p-4">
          <Card className="w-full max-w-md rounded-2xl shadow-2xl">
            <CardContent className="p-5 space-y-4">
              {/* Header */}
              <div className="flex items-start gap-3">
                <div className={`rounded-full p-2.5 shrink-0 ${checkoutReasonContext === "out_of_location" ? "bg-amber-100 dark:bg-amber-900/40" : "bg-orange-100 dark:bg-orange-900/40"}`}>
                  <LogOut className={`h-5 w-5 ${checkoutReasonContext === "out_of_location" ? "text-amber-600 dark:text-amber-400" : "text-orange-600 dark:text-orange-400"}`} />
                </div>
                <div>
                  <h3 className="font-semibold text-base text-foreground">
                    {checkoutReasonContext === "out_of_location"
                      ? "Checkout Outside QCC Location"
                      : earlyCheckoutReasonRequired ? "Early Checkout" : "Confirm Checkout"}
                  </h3>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    {checkoutReasonContext === "out_of_location"
                      ? "Please tell us why you are checking out off-premises."
                      : getFormattedCheckoutTime()}
                  </p>
                </div>
              </div>

              {/* Reason field */}
              <div className="space-y-1.5">
                <Label htmlFor="early-checkout-reason" className="text-sm font-medium">
                  {earlyCheckoutReasonRequired ? "Reason *" : "Reason (optional)"}
                </Label>
                <textarea
                  id="early-checkout-reason"
                  value={earlyCheckoutReason}
                  onChange={(e) => setEarlyCheckoutReason(e.target.value)}
                  placeholder={checkoutReasonContext === "out_of_location"
                    ? "e.g., Working from home, field assignment, on-site client visit…"
                    : earlyCheckoutReasonRequired
                      ? "e.g., Medical appointment, family emergency, approved leave…"
                      : "Add a note (optional)…"}
                  className="w-full min-h-[90px] p-3 text-sm border rounded-xl resize-none bg-muted/40 focus:ring-2 focus:ring-orange-400 focus:border-transparent outline-none transition"
                  maxLength={500}
                  autoFocus
                />
                {earlyCheckoutReasonRequired && (
                  <p className="text-xs text-muted-foreground">
                    {reasonLiveStatus(earlyCheckoutReason).text}
                  </p>
                )}
              </div>

              {/* Login issue checkbox */}
              <label className="flex items-start gap-2 text-xs text-muted-foreground cursor-pointer select-none rounded-lg border border-dashed p-2.5 hover:bg-muted/30 transition">
                <input
                  type="checkbox"
                  checked={loginIssueRecoveryCheckout}
                  onChange={(e) => setLoginIssueRecoveryCheckout(e.target.checked)}
                  className="mt-0.5 accent-orange-500"
                />
                <span>I had login issues earlier — mark as <strong>login-issue recovery</strong></span>
              </label>

              {/* Actions */}
              <div className="flex gap-2 pt-1">
                <Button
                  onClick={handleEarlyCheckoutCancel}
                  variant="outline"
                  className="flex-1"
                  disabled={isLoading}
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleEarlyCheckoutConfirm}
                  className="flex-1 bg-red-600 hover:bg-red-700 text-white"
                  disabled={isLoading || (earlyCheckoutReasonRequired && !reasonLiveStatus(earlyCheckoutReason).ok)}
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Checking out…
                    </>
                  ) : (
                    <>
                      <LogOut className="mr-2 h-4 w-4" />
                      Check Out
                    </>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

{showLatenessDialog && pendingCheckInData && !isCheckedIn && !isCompletedForDay && (
  <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className="w-full max-w-md">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-orange-600">
                <Clock className="h-5 w-5" />
                Late Arrival Notice
              </CardTitle>
            <CardDescription>
              You are checking in after 9:00 AM.
            </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Alert className="border-orange-200 bg-orange-50">
                <Info className="h-4 w-4 text-orange-600" />
                <AlertTitle className="text-orange-800">Important</AlertTitle>
                <AlertDescription className="text-orange-700">
                  Your reason will be visible to your department head, supervisor, and HR portal for review.
                </AlertDescription>
              </Alert>

              <div className="space-y-2">
                <Label htmlFor="lateness-reason">Reason for Late Arrival *</Label>
                <textarea
                  id="lateness-reason"
                  value={latenessReason}
                  onChange={(e) => setLatenessReason(e.target.value)}
                  placeholder="e.g., Traffic congestion, medical appointment, family emergency..."
                  className="w-full min-h-[100px] p-3 border rounded-md resize-none focus:ring-2 focus:ring-primary focus:border-transparent"
                  maxLength={500}
                />
                <p className="text-xs text-muted-foreground">
                  {reasonLiveStatus(latenessReason).text} · {latenessReason.length}/500
                </p>
              </div>

              <div className="flex gap-2">
                <Button
                  onClick={handleLatenessCancel}
                  variant="outline"
                  className="flex-1 bg-transparent"
                  disabled={isCheckingIn}
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleLatenessConfirm}
                  className="flex-1 bg-orange-600 hover:bg-orange-700"
                  disabled={isCheckingIn || !reasonLiveStatus(latenessReason).ok}
                >
                  {isCheckingIn ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Processing...
                    </>
                  ) : (
                    "Confirm Check-In"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
      {/* GPS Location Required badge moved to bottom */}
      {!locationPermissionStatusSimplified.granted && !isCompletedForDay && (
        <Card className="border-yellow-200 bg-yellow-50 dark:bg-yellow-950/20 dark:border-yellow-500/50 mt-8">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-yellow-800 dark:text-yellow-100">
              <AlertTriangle className="h-5 w-5" />
              GPS Location Required
            </CardTitle>
            <CardDescription className="text-yellow-700 dark:text-yellow-200">
              {locationPermissionStatusSimplified.message}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              onClick={getCurrentLocationData}
              disabled={isLoading || isCheckingIn}
              className="w-full bg-yellow-600 hover:bg-yellow-700 text-white"
              size="lg"
            >
              {isLoading ? (
                <>
                  <RefreshCw className="mr-2 h-5 w-5 animate-spin" />
                  Getting Location...
                </>
              ) : (
                <>
                  <MapPin className="mr-2 h-5 w-5" />
                  Get Current Location
                </>
              )}
            </Button>
            <p className="text-xs text-yellow-600 dark:text-yellow-300 mt-2 text-center">
              Allow location access when prompted by your browser
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

