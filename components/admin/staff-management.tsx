"use client"

import { useState, useEffect, useCallback } from "react"
import { displayRole } from "@/lib/role-mapping"
import { isNonRegionalLocation, normalizeLocationName } from "@/lib/location-mappings"
import { isHodExemptRole } from "@/lib/hr-workflow"
import {
  isRegionalManagerLocationMatch,
  resolveRegionalOfficeIdFromLocation,
  type LocationHierarchyRow,
} from "@/lib/regional-manager-scope"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Users, Plus, Search, Edit, UserCheck, UserX, Key, MapPin, Filter, Building2, Link2, Link2Off } from "lucide-react"
import { PasswordManagement } from "./password-management"
import { useNotifications } from "@/components/ui/notification-system"
import { canItAdminCreateRole } from "@/lib/it-admin-policy"

const authenticatedFetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
  return fetch(input, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "Cache-Control": "no-store",
      ...(init.headers || {}),
    },
  })
}

interface StaffMember {
  id: string
  first_name: string
  last_name: string
  email: string
  employee_id: string
  position: string
  role: string
  staff_category?: "Manager" | "Senior" | "Officer" | "Junior" | string | null
  is_active: boolean
  department_id?: string
  assigned_location_id?: string
  region_id?: string | null
  date_of_appointment?: string | null
  years_of_service?: number | string | null
  contact_number?: string | null
  departments?: {
    id: string
    name: string
    code: string
  }
  geofence_locations?: {
    id: string
    name: string
    address: string
  }
  updated_at?: string
  // optional information about who last modified this record
  last_modified_by?: {
    id: string
    name: string
    role: string
    at: string
  }
}

interface Department {
  id: string
  name: string
  code: string
}

interface HODLinkageSummary {
  id: string
  name: string
  employee_id: string | null
  email: string | null
  role: string
  department: string | null
  location: string | null
  is_active: boolean
  linked_staff_count: number
  staff_preview: Array<{ id: string; employee_id: string | null; name: string }>
}

interface UnlinkedStaffRow {
  id: string
  employee_id: string | null
  first_name: string
  last_name: string
  email: string
  role: string
  department: { id: string; name: string; code: string } | null
  location: { id: string; name: string; address: string } | null
}

interface Location {
  id: string
  name: string
  address: string
  latitude: number
  longitude: number
  location_type?: string | null
  parent_location_id?: string | null
  district_id?: string | null
}

const ROLE_OPTIONS = [
  ["accounts", "Accounts"],
  ["accounts_executive", "Accounts Executive"],
  ["accounts_loan_office", "Accounts Loan Office"],
  ["anniversary_committee", "COCOBOD Anniversary Committee"],
  ["anniversary_secretariat", "80th Anniversary Secretariat"],
  ["admin", "Admin"],
  ["audit_staff", "Audit Staff"],
  ["chief_driver", "Chief Driver"],
  ["contract", "Contract"],
  ["department_head", "Department Head"],
  ["district_officer", "District Officer (DO)"],
  ["director_hr", "Director HR"],
  ["driver", "Driver"],
  ["hr_executive", "HR Executive"],
  ["hr_leave_office", "HR Leave Office"],
  ["hr_loan_office", "HR Loan Office"],
  ["leave_loan_officer", "Leave & Loan Officer"],
  ["hr_records", "HR Records Office"],
  ["intern", "Intern"],
  ["it-admin", "IT Admin"],
  ["loan_office", "Loan Office (Legacy)"],
  ["manager_hr", "Manager HR"],
  ["managing_director", "Managing Director"],
  ["nsp", "NSP"],
  ["regional_hr", "Regional HR Officer"],
  ["regional_manager", "Regional Manager"],
  ["research_manager", "Research Manager"],
  ["deputy_research_manager", "Deputy Research Manager"],
  ["secretary", "Secretary"],
  ["staff", "Staff"],
  ["transport_manager", "Transport Manager"],
] as const

const IT_ADMIN_ROLE_OPTIONS = ROLE_OPTIONS.filter(([value]) => canItAdminCreateRole(value))

export function StaffManagement() {
  const [staff, setStaff] = useState<StaffMember[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [locations, setLocations] = useState<Location[]>([])
  const [loading, setLoading] = useState(true)
  const [searchTerm, setSearchTerm] = useState("")
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState("")
  const [selectedDepartment, setSelectedDepartment] = useState("all")
  const [selectedRole, setSelectedRole] = useState("all")
  const [roleSearch, setRoleSearch] = useState("")
  const [page, setPage] = useState(1)
  const [limit] = useState(50)
  const [totalPages, setTotalPages] = useState(1)
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false)
  const [editingStaff, setEditingStaff] = useState<StaffMember | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [isPasswordDialogOpen, setIsPasswordDialogOpen] = useState(false)
  const { showSuccess, showError, showWarning, showFieldError } = useNotifications()

  const [newStaff, setNewStaff] = useState({
    email: "",
    password: "",
    first_name: "",
    last_name: "",
    employee_id: "",
    department_id: "",
    position: "",
    staff_category: "Junior",
    role: "staff",
    assigned_location_id: "",
  date_of_appointment: "",
  years_of_service: "",
    contact_number: "",
  })

  const [staffView, setStaffView] = useState<"directory" | "unlinked" | "hods" | "missing_department">("directory")
  const [unlinkedStaff, setUnlinkedStaff] = useState<UnlinkedStaffRow[]>([])
  const [missingDepartmentStaff, setMissingDepartmentStaff] = useState<UnlinkedStaffRow[]>([])
  const [departmentAssignmentTarget, setDepartmentAssignmentTarget] = useState<UnlinkedStaffRow | null>(null)
  const [departmentAssignmentValue, setDepartmentAssignmentValue] = useState("")
  const [departmentAssignmentLoading, setDepartmentAssignmentLoading] = useState(false)
  const [hodLinkageSummaries, setHodLinkageSummaries] = useState<HODLinkageSummary[]>([])
  const [linkageManagementLoading, setLinkageManagementLoading] = useState(false)
  const [linkageDataLoaded, setLinkageDataLoaded] = useState(false)
  const [linkageManagementError, setLinkageManagementError] = useState<string | null>(null)
  const [linkageSearch, setLinkageSearch] = useState("")
  const [hodPendingRemoval, setHodPendingRemoval] = useState<HODLinkageSummary | null>(null)
  const [hodRemovalLoading, setHodRemovalLoading] = useState(false)

  const [currentUserRole, setCurrentUserRole] = useState<string>("staff")
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)
  const [currentUserLocationId, setCurrentUserLocationId] = useState<string | null>(null)
  const normalizedCurrentUserRole = String(currentUserRole).trim().toLowerCase().replace(/[-\s]+/g, "_")
  const isAdministrator = ["admin", "administrator"].includes(normalizedCurrentUserRole)
  const isItAdmin = ["it_admin", "itadmin"].includes(normalizedCurrentUserRole)
  const currentUserLocationName = locations.find((location) => location.id === currentUserLocationId)?.name
  const isRegionalItAdmin = isItAdmin && !isNonRegionalLocation(currentUserLocationName)
  const isItAdminSelfEdit = isItAdmin && Boolean(currentUserId && editingStaff?.id === currentUserId)
  const isRegionalItAdminSelfEdit = isRegionalItAdmin && isItAdminSelfEdit
  const isCurrentRoleAssignableByItAdmin = Boolean(
    editingStaff &&
    canItAdminCreateRole(editingStaff.role) &&
    !(isRegionalItAdmin && editingStaff.role === "department_head"),
  )
  const canManageStaffLinks = isAdministrator || isItAdmin

  // Calculate years of service based on date of appointment
  const calculateYearsOfService = (dateStr: string): number | string => {
    if (!dateStr) return ""
    try {
      const appointmentDate = new Date(dateStr)
      const today = new Date()
      let years = today.getFullYear() - appointmentDate.getFullYear()
      const monthDiff = today.getMonth() - appointmentDate.getMonth()
      if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < appointmentDate.getDate())) {
        years--
      }
      return Math.max(0, years)
    } catch {
      return ""
    }
  }

  const fetchStaff = useCallback(async () => {
    try {
      console.log("[v0] Fetching staff with filters:", {
        searchTerm: debouncedSearchTerm,
        selectedDepartment,
        selectedRole,
        page,
      })
      const params = new URLSearchParams()
      const trimmedSearch = debouncedSearchTerm.trim()
      const effectiveLimit = trimmedSearch ? 2000 : limit

      if (trimmedSearch) params.append("search", trimmedSearch)
      if (selectedDepartment !== "all") params.append("department", selectedDepartment)
      if (selectedRole !== "all") params.append("role", selectedRole)
      params.append("page", String(trimmedSearch ? 1 : page))
      params.append("limit", String(effectiveLimit))

      const response = await authenticatedFetch(`/api/admin/staff?${params}`)
      const result = await response.json()
      console.log("[v0] Staff fetch result:", result)

      if (response.status === 401) {
        setError("Your session has expired. Please sign in again.")
        setStaff([])
        return
      }

      if (result.success) {
        const rows = Array.isArray(result.data)
          ? result.data.map((row: StaffMember) => ({
              ...row,
              staff_category: row.staff_category || "Junior",
              // Keep the canonical database role in state; labels are formatted only when rendered.
              role: row.role,
            }))
          : []
        setStaff(rows)
        setTotalPages(result.pagination?.totalPages || 1)
        setError(null)
      } else {
        console.error("[v0] Failed to fetch staff:", result.error)
        setError(result.error)
      }
    } catch (error) {
      console.error("[v0] Staff fetch exception:", error)
      setError("Failed to fetch staff")
    } finally {
      setLoading(false)
    }
  }, [debouncedSearchTerm, selectedDepartment, selectedRole, page, limit])

  const fetchHodLinkageManagement = useCallback(async () => {
    setLinkageManagementLoading(true)
    setLinkageManagementError(null)
    try {
      const response = await authenticatedFetch("/api/admin/staff/hod-linkages")
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || "Could not load HOD assignments")
      setUnlinkedStaff(Array.isArray(result.unlinked_staff) ? result.unlinked_staff : [])
      setMissingDepartmentStaff(Array.isArray(result.missing_department_staff) ? result.missing_department_staff : [])
      setHodLinkageSummaries(Array.isArray(result.hods) ? result.hods : [])
      setLinkageDataLoaded(true)
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load HOD assignments"
      setLinkageManagementError(message)
      showError(message, "HOD assignments unavailable")
    } finally {
      setLinkageManagementLoading(false)
    }
  }, [showError])

  useEffect(() => {
    fetchDepartments()
    fetchLocations()
    fetchCurrentUserRole()
  }, [])

  useEffect(() => {
    if (isAdministrator && staffView !== "directory") void fetchHodLinkageManagement()
  }, [staffView, isAdministrator, fetchHodLinkageManagement])

  useEffect(() => {
    const debounceTimer = setTimeout(() => {
      setDebouncedSearchTerm(searchTerm)
    }, 300) // Wait 300ms after user stops typing

    return () => clearTimeout(debounceTimer)
  }, [searchTerm])

  useEffect(() => {
    setPage(1)
  }, [debouncedSearchTerm, selectedDepartment, selectedRole])

  useEffect(() => {
    fetchStaff()
  }, [fetchStaff])

  const fetchDepartments = async () => {
    try {
      console.log("[v0] Fetching departments...")
      const response = await authenticatedFetch("/api/admin/departments")
      const result = await response.json()
      console.log("[v0] Departments fetch result:", result)

      if (result.success || Array.isArray(result.departments) || Array.isArray(result.data)) {
        setDepartments(result.departments || result.data || [])
      } else {
        console.warn("[v0] No departments returned, using empty array")
        setDepartments([])
      }
    } catch (error) {
      console.error("[v0] Departments fetch exception:", error)
      setDepartments([])
    }
  }

  const fetchLocations = async () => {
    try {
      console.log("[v0] Fetching locations...")
      const response = await authenticatedFetch("/api/admin/locations")
      const result = await response.json()
      console.log("[v0] Locations fetch result:", result)

      if (result.success) {
        setLocations(result.data || [])
      } else {
        console.error("[v0] Failed to fetch locations:", result.error)
        showError("Failed to load locations")
      }
    } catch (error) {
      console.error("[v0] Locations fetch exception:", error)
      showError("Error loading locations")
    }
  }

  const [supabaseConfigMissing, setSupabaseConfigMissing] = useState(false)

  const fetchCurrentUserRole = async () => {
    try {
      console.log("[v0] Fetching current user role...")
      const response = await authenticatedFetch("/api/auth/current-user")
      const result = await response.json()
      console.log("[v0] Current user role fetch result:", result)
      if (result.success && result.user) {
        console.log("[v0] Setting current user role to:", result.user.role)
        setCurrentUserId(result.user.id)
        setCurrentUserRole(result.user.role)
        if (result.user.assigned_location_id) {
          setCurrentUserLocationId(result.user.assigned_location_id)
        }
      } else {
        console.error("[v0] Failed to fetch user role - response:", result)
      }
    } catch (error) {
      console.error("[v0] Failed to fetch current user role:", error)
    }

    // Also probe server-side supabase config to detect misconfiguration early
    try {
      const cfg = await authenticatedFetch('/api/admin/supabase-config')
      const data = await cfg.json()
      if (!data.hasServiceKey) {
        console.warn('[v0] Server missing SUPABASE_SERVICE_ROLE_KEY')
        setSupabaseConfigMissing(true)
      }
    } catch (err) {
      console.error('[v0] Failed to fetch supabase config:', err)
    }
  }

  const handleAddStaff = async () => {
    try {
      setError(null)

      if (!newStaff.email || !newStaff.first_name || !newStaff.last_name || !newStaff.employee_id) {
        if (!newStaff.first_name) showFieldError("First Name", "First name is required")
        if (!newStaff.last_name) showFieldError("Last Name", "Last name is required")
        if (!newStaff.email) showFieldError("Email", "Email address is required")
        if (!newStaff.employee_id) showFieldError("Employee ID", "Employee ID is required")
        return
      }

      if (!newStaff.assigned_location_id) {
        showFieldError("Location", "Please assign a location to this staff member")
        return
      }

      console.log("[v0] Adding new staff:", newStaff)
      const response = await authenticatedFetch("/api/admin/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newStaff),
      })

      // Handle auth failures explicitly so users see a clear message
      if (response.status === 401 || response.status === 403) {
        const msg = "Session expired or unauthorized. Please sign in again."
        showError(msg, "Authentication Required")
        setError(msg)
        setTimeout(() => (window.location.href = "/auth/login"), 1200)
        return
      }

      const result = await response.json()
      console.log("[v0] Add staff result:", result)

      if (result.success) {
        showSuccess("Staff member added successfully", "Staff Added")
        setSuccess("Staff member added successfully")
        setIsAddDialogOpen(false)
        setNewStaff({
          email: "",
          password: "",
          first_name: "",
          last_name: "",
          employee_id: "",
          department_id: "",
          position: "",
          staff_category: "Junior",
          role: "staff",
          assigned_location_id: "",
          date_of_appointment: "",
          years_of_service: "",
          contact_number: "",
        })
        fetchStaff()
        // Administrators and IT Admins can link staff to the correct HOD or Regional Manager.
        if (canManageStaffLinks && result.data && !isHodExemptRole(result.data.role)) {
          openHodLinkDialog(result.data)
        }
      } else {
        // Detect DB role enumeration error and show actionable guidance
        if (result.error && String(result.error).toLowerCase().includes("database constraint prevents the 'audit_staff'")) {
          const guidance = result.details || "Please add 'audit_staff' to user_profiles role constraint"
          showError(`Failed to create Audit Staff: ${guidance}`, "DB Constraint")
          setError(`DB Constraint: ${guidance}`)
        } else {
          const detailText = result.details ? (typeof result.details === 'string' ? result.details : JSON.stringify(result.details)) : null
          const msg = result.error ? (detailText ? `${result.error}: ${detailText}` : result.error) : (detailText || "Failed to add staff member")
          showError(msg, "Add Staff Failed")
          setError(msg)
        }
      }
    } catch (error) {
      console.error("[v0] Add staff exception:", error)
      const errorMessage = "Failed to add staff member"
      showError(errorMessage, "Add Staff Error")
      setError(errorMessage)
    }
  }

  const handleUpdateStaff = async (staffId: string, updates: Partial<StaffMember>) => {
    try {
      setError(null)
      console.log("[v0] Updating staff member:", staffId, updates)
      const response = await authenticatedFetch(`/api/admin/staff/${staffId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      })

      if (response.status === 401 || response.status === 403) {
        const msg = "Session expired or unauthorized. Please sign in again."
        showError(msg, "Authentication Required")
        setError(msg)
        setTimeout(() => (window.location.href = "/auth/login"), 1200)
        return
      }

      const result = await response.json()
      console.log("[v0] Update staff result:", result)

      if (result.success) {
        showSuccess("Staff member updated successfully", "Staff Updated")
        setSuccess("Staff member updated successfully")
        fetchStaff()
      } else {
        showError(result.error || "Failed to update staff member", "Update Failed")
        setError(result.error)
      }
    } catch (error) {
      console.error("[v0] Update exception:", error)
      const errorMessage = "Failed to update staff member"
      showError(errorMessage, "Update Error")
      setError(errorMessage)
    }
  }

  const handleEditStaff = async () => {
    if (!editingStaff) return

    try {
      setError(null)

      if (!editingStaff.assigned_location_id || editingStaff.assigned_location_id === "none") {
        const headOfficeLocation = locations.find((loc) => loc.name.toLowerCase().includes("head office"))
        if (!headOfficeLocation) {
          showFieldError("Location", "Please assign a location to this staff member")
          return
        }
      }

      const updateData = {
        first_name: editingStaff.first_name,
        last_name: editingStaff.last_name,
        email: editingStaff.email,
        employee_id: editingStaff.employee_id,
        position: editingStaff.position,
        staff_category: editingStaff.staff_category || "Junior",
        role: editingStaff.role,
        department_id: editingStaff.department_id || editingStaff.departments?.id,
        is_active: editingStaff.is_active,
        assigned_location_id:
          editingStaff.assigned_location_id ||
          editingStaff.geofence_locations?.id ||
          null,
  date_of_appointment: editingStaff.date_of_appointment || null,
  years_of_service:
          editingStaff.years_of_service !== undefined && editingStaff.years_of_service !== ""
            ? parseInt(String(editingStaff.years_of_service), 10)
            : null,
        contact_number: editingStaff.contact_number || null,
      }

      console.log("[v0] Updating staff member:", editingStaff.id, updateData)

      const response = await authenticatedFetch(`/api/admin/staff/${editingStaff.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updateData),
      })

      console.log("[v0] Update response status:", response.status)

      if (response.status === 401) {
        const msg = "Session expired. Please sign in again."
        showError(msg, "Authentication Required")
        setError(msg)
        setTimeout(() => (window.location.href = "/auth/login"), 1200)
        return
      }

      if (!response.ok) {
        const text = await response.text()
        let parsed: any = null
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = { error: text }
        }

        // Prefer a non-empty details object, otherwise fall back to error or raw text
        const hasDetails = parsed.details && typeof parsed.details === "object" && Object.keys(parsed.details).length > 0
        const errorDetail = hasDetails ? parsed.details : (parsed.error || text || `HTTP ${response.status}`)
        const errorString = typeof errorDetail === "object" ? JSON.stringify(errorDetail) : String(errorDetail)

        console.error("[v0] Update response error:", errorDetail)
        throw new Error(`HTTP ${response.status}: ${errorString}`)
      }

      const result = await response.json()
      console.log("[v0] Update response data:", result)

      if (result.success && result.data) {
        if (updateData.staff_category && result.data.staff_category !== updateData.staff_category) {
          throw new Error("The server did not confirm the requested staff category")
        }

        showSuccess("Staff member updated successfully", "Staff Updated")
        setSuccess("Staff member updated successfully")

        // Immediately update the local staff array so the table shows fresh data
        const updatedMember: StaffMember = result.data ?? { ...editingStaff, ...updateData }
        setStaff((prev) =>
          prev.map((s) =>
            s.id === editingStaff.id
              ? { ...s, ...updatedMember }
              : s
          )
        )

        setEditingStaff(null)
        // Also re-fetch in background to sync any server-computed fields
        fetchStaff()
      } else {
        console.error("[v0] Update failed:", result.error)
        if (result.error && String(result.error).toLowerCase().includes("database constraint prevents the 'audit_staff'")) {
          const guidance = result.details || "Please add 'audit_staff' to user_profiles role constraint"
          showError(`Failed to update role: ${guidance}`, "DB Constraint")
          setError(`DB Constraint: ${guidance}`)
        } else {
          const errorMessage = result.error || "Failed to update staff member"
          showError(errorMessage, "Update Failed")
          setError(errorMessage)
        }
      }
    } catch (error) {
      console.error("[v0] Update exception:", error)
      const errorMessage = error instanceof Error ? error.message : String(error)

      // Friendly handling for network errors
      if (String(errorMessage).toLowerCase().includes("failed to fetch") || String(errorMessage).toLowerCase().includes("network")) {
        const friendly = "Network error: Unable to reach the server. Check the dev server and environment configuration."
        showError(friendly, "Network Error")
        setError(friendly)
        return
      }

      showError(errorMessage, "Update Error")
      setError(errorMessage)
    }
  }

  // ── HOD Linkage ─────────────────────────────────────────────
  const [hodLinkStaff, setHodLinkStaff] = useState<StaffMember | null>(null)
  const [hodLinkHodIds, setHodLinkHodIds] = useState<string[]>([])
  const [hodLinkLoading, setHodLinkLoading] = useState(false)
  const [hodLinkError, setHodLinkError] = useState<string | null>(null)
  const [hodSearchQuery, setHodSearchQuery] = useState<string>("")
  const [autoLinkLoading, setAutoLinkLoading] = useState(false)
  const [autoLinkHodLoading, setAutoLinkHodLoading] = useState(false)
  const [isAutoLinkConfirmOpen, setIsAutoLinkConfirmOpen] = useState(false)

  const [hodCandidates, setHodCandidates] = useState<StaffMember[]>([])
  const [hodRecommendedIds, setHodRecommendedIds] = useState<string[]>([])

  const filterHodCandidates = (candidates: StaffMember[], query: string) => {
    const q = query.trim().toLowerCase()
    if (!q) return candidates
    return candidates.filter((h) =>
      `${h.first_name} ${h.last_name}`.toLowerCase().includes(q) ||
      (h.email && h.email.toLowerCase().includes(q)) ||
      (h.employee_id && h.employee_id.toLowerCase().includes(q)) ||
      (h.role && h.role.replace(/_/g, " ").toLowerCase().includes(q)) ||
      (h.departments?.name && h.departments.name.toLowerCase().includes(q)) ||
      (h.geofence_locations?.name && h.geofence_locations.name.toLowerCase().includes(q)),
    )
  }

  const openHodLinkDialog = async (member: StaffMember) => {
    if (isHodExemptRole(member.role)) {
      showWarning("NSP and Intern roles do not require an HOD assignment.", "HOD assignment not required")
      return
    }
    setHodLinkStaff(member)
    setHodLinkHodIds(((member as any).hod_links || []).map((hod: any) => String(hod.id)))
    setHodLinkError(null)
    try {
      // Load all HOD-capable candidates in one compact request. The old flow
      // issued eight full staff-directory requests before opening the selector.
      const response = await authenticatedFetch("/api/admin/staff?lookup=hod_candidates")
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || "Unable to load HOD candidates")
      const candidates = (result.data || []) as StaffMember[]
      const roleKey = (candidate: StaffMember) => normalizeLocationName(candidate.role).replace(/_/g, " ")
      const dh = candidates.filter((candidate) => roleKey(candidate) === "department head")
      const mhr = candidates.filter((candidate) => roleKey(candidate) === "manager hr")
      const rm = candidates.filter((candidate) => roleKey(candidate) === "regional manager")
      const md = candidates.filter((candidate) => roleKey(candidate) === "managing director")
      const dhr = candidates.filter((candidate) => roleKey(candidate) === "director hr")
      const tm = candidates.filter((candidate) => roleKey(candidate) === "transport manager")
      const hre = candidates.filter((candidate) => ["hr executive", "hr executive officer"].includes(roleKey(candidate)))
      const ae = candidates.filter((candidate) => roleKey(candidate) === "accounts executive")
      const staffLocationId = String(member.assigned_location_id || "")
      const staffLocationName = normalizeLocationName(member.geofence_locations?.name)
      const isNonRegionalStaff = isNonRegionalLocation(staffLocationName)
      const candidateLocationId = (candidate: StaffMember) => String(candidate.assigned_location_id || "")
      const sameLocation = (candidate: StaffMember) => Boolean(staffLocationId && candidateLocationId(candidate) === staffLocationId)
      const isRegionalManager = (candidate: StaffMember) => ["regional manager", "regional manager office", "regionalmanager"].includes(roleKey(candidate))
      const isDepartmentHead = (candidate: StaffMember) => roleKey(candidate) === "department head"
      const candidateIsNonRegional = (candidate: StaffMember) => isNonRegionalLocation(candidate.geofence_locations?.name)

      const locationsById = new Map<string, LocationHierarchyRow>(
        (locations || []).map((loc) => [
          String(loc.id),
          {
            id: String(loc.id),
            name: loc.name,
            location_type: loc.location_type ?? null,
            parent_location_id: loc.parent_location_id ?? null,
            district_id: loc.district_id ?? null,
          },
        ]),
      )
      const staffLocRow =
        (staffLocationId && locationsById.get(staffLocationId)) ||
        (staffLocationId
          ? {
              id: staffLocationId,
              name: member.geofence_locations?.name || null,
              location_type: null,
              parent_location_id: null,
              district_id: null,
            }
          : null)
      const regionalOfficeId = resolveRegionalOfficeIdFromLocation(staffLocRow, locationsById)
      const coversStaffRegion = (candidate: StaffMember) =>
        isRegionalManagerLocationMatch(staffLocationId, staffLocRow, candidateLocationId(candidate), locationsById)

      // Every HOD-capable staff member is selectable regardless of location so
      // admins can always find and link someone. Ranking (not filtering) applies
      // the business preference: location first for regional/district staff,
      // department first for non-regional staff.
      const atRegionalOffice = (candidate: StaffMember) =>
        Boolean(regionalOfficeId && candidateLocationId(candidate) === String(regionalOfficeId))
      const staffDepartmentId = String(member.department_id || member.departments?.id || "")
      const sameDepartment = (candidate: StaffMember) =>
        Boolean(
          staffDepartmentId &&
            String(candidate.department_id || candidate.departments?.id || "") === staffDepartmentId,
        )

      // Higher score = better match. Used for ordering and for the "Recommended" badge.
      const score = (candidate: StaffMember) => {
        if (isNonRegionalStaff) {
          if (isDepartmentHead(candidate) && sameDepartment(candidate)) return 5
          if (isDepartmentHead(candidate) && candidateIsNonRegional(candidate)) return 4
          if (sameDepartment(candidate)) return 3
          if (isDepartmentHead(candidate)) return 2
          return 1
        }
        if (isRegionalManager(candidate) && sameLocation(candidate)) return 5
        if (isRegionalManager(candidate) && atRegionalOffice(candidate)) return 4
        if (isRegionalManager(candidate) && coversStaffRegion(candidate)) return 3
        if (isRegionalManager(candidate)) return 2
        return 1
      }

      const seen = new Set<string>()
      const unique = [...mhr, ...rm, ...md, ...dhr, ...dh, ...tm, ...hre, ...ae]
        .filter((s) => {
          if (!s?.id || s.id === member.id || s.is_active === false || seen.has(s.id)) return false
          // Regional IT Admins must not assign Department Heads to regional or district staff.
          if (isItAdmin && !isNonRegionalStaff && isDepartmentHead(s)) return false
          seen.add(s.id)
          return true
        })
        .sort((a, b) => {
          const scoreDiff = score(b) - score(a)
          if (scoreDiff !== 0) return scoreDiff
          return `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)
        })
      setHodCandidates(unique)
      setHodRecommendedIds(unique.filter((c) => score(c) >= 4).map((c) => c.id))

      // Auto-select when exactly one strongly-matching candidate exists and nothing is linked yet.
      const existingLinks = ((member as any).hod_links || []).map((hod: any) => String(hod.id))
      const topMatches = unique.filter((c) => score(c) === 5)
      if (topMatches.length === 1 && existingLinks.length === 0) {
        setHodLinkHodIds([topMatches[0].id])
      }
    } catch {
      setHodCandidates([])
      setHodRecommendedIds([])
    }
  }

  const handleHodLink = async () => {
    if (!hodLinkStaff) return
    setHodLinkLoading(true)
    setHodLinkError(null)
    try {
      const res = await authenticatedFetch("/api/loan/lookups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "upsert_hod_linkage_batch", staff_user_id: hodLinkStaff.id, hod_user_ids: hodLinkHodIds }),
      })
      const result = await res.json()
      if (result.success) {
        const count = hodLinkHodIds.length
        showSuccess(
          count > 0
            ? `${hodLinkStaff.first_name} ${hodLinkStaff.last_name} assigned to ${count} HOD(s)`
            : `${hodLinkStaff.first_name} ${hodLinkStaff.last_name} removed from all HOD assignments`,
          count > 0 ? "HOD Assignment Updated" : "HOD Assignments Cleared",
        )
        await fetchStaff()
        setHodLinkStaff(null)
        setHodLinkHodIds([])
        setHodLinkError(null)
      } else {
        setHodLinkError(result.error || "Failed to update HOD assignments")
      }
    } catch (e: any) {
      setHodLinkError(e?.message || "Network error")
    } finally {
      setHodLinkLoading(false)
    }
  }

  const handleAutoLinkUnassignedStaff = async () => {
    setAutoLinkLoading(true)
    try {
      const response = await authenticatedFetch("/api/loan/lookups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "auto_link_unassigned_staff_to_hr_executive" }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || "Unable to link unassigned staff")
      showSuccess(`${result.linked || 0} staff member(s) linked to an HR Executive`, "Staff linkage updated")
      await fetchStaff()
    } catch (error) {
      showError(error instanceof Error ? error.message : "Unable to link unassigned staff", "Staff linkage failed")
    } finally {
      setAutoLinkLoading(false)
    }
  }

  const handleAssignMissingDepartment = async () => {
    if (!departmentAssignmentTarget || !departmentAssignmentValue) return
    setDepartmentAssignmentLoading(true)
    try {
      const response = await authenticatedFetch(`/api/admin/staff/${departmentAssignmentTarget.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ department_id: departmentAssignmentValue }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || "Unable to assign department")

      const departmentName = departments.find((department) => department.id === departmentAssignmentValue)?.name || "selected department"
      showSuccess(`${departmentAssignmentTarget.first_name} ${departmentAssignmentTarget.last_name} assigned to ${departmentName}.`, "Department assigned")
      setDepartmentAssignmentTarget(null)
      setDepartmentAssignmentValue("")
      await Promise.all([fetchHodLinkageManagement(), fetchStaff()])
    } catch (error) {
      showError(error instanceof Error ? error.message : "Unable to assign department", "Department assignment failed")
    } finally {
      setDepartmentAssignmentLoading(false)
    }
  }

  const handleAutoLinkEligibleStaff = async () => {
    setAutoLinkHodLoading(true)
    try {
      const response = await authenticatedFetch("/api/admin/staff/hod-linkages", { method: "POST" })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || "Unable to auto-link eligible staff")
      const unresolvedByReason = result.unresolved_by_reason || {}
      const unresolvedReasons = [
        Number(unresolvedByReason.missing_location) > 0 ? `${unresolvedByReason.missing_location} without an assigned location` : null,
        Number(unresolvedByReason.no_department_hod) > 0 ? `${unresolvedByReason.no_department_hod} without a matching department HOD` : null,
        Number(unresolvedByReason.no_regional_manager) > 0 ? `${unresolvedByReason.no_regional_manager} without a covering Regional Manager` : null,
      ].filter(Boolean).join("; ")
      const unresolvedCount = Number(result.unresolved_count || 0)
      showSuccess(
        unresolvedCount > 0
          ? `${result.linked_count || 0} staff member(s) linked. ${unresolvedCount} remain unlinked: ${unresolvedReasons || "no matching role was found"}.`
          : `${result.linked_count || 0} staff member(s) linked. All eligible staff now have a matching HOD.`,
        "Automatic HOD assignment complete",
      )
      setIsAutoLinkConfirmOpen(false)
      await Promise.all([fetchHodLinkageManagement(), fetchStaff()])
    } catch (error) {
      showError(error instanceof Error ? error.message : "Unable to auto-link eligible staff", "Automatic HOD assignment failed")
    } finally {
      setAutoLinkHodLoading(false)
    }
  }

  const handleRemoveHodLinks = async () => {
    if (!hodPendingRemoval) return
    setHodRemovalLoading(true)
    try {
      const response = await authenticatedFetch("/api/admin/staff/hod-linkages", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hod_user_id: hodPendingRemoval.id }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || "Could not remove the HOD assignments")
      const affectedCount = Number(result.data?.affected_staff_count || 0)
      showSuccess(`${affectedCount} staff member(s) are now unlinked from ${hodPendingRemoval.name}.`, "HOD assignments removed")
      setHodPendingRemoval(null)
      await Promise.all([fetchHodLinkageManagement(), fetchStaff()])
    } catch (error) {
      showError(error instanceof Error ? error.message : "Could not remove the HOD assignments", "HOD unlink failed")
    } finally {
      setHodRemovalLoading(false)
    }
  }

  const normalizedLinkageSearch = linkageSearch.trim().toLowerCase()
  const visibleUnlinkedStaff = unlinkedStaff.filter((member) =>
    `${member.first_name} ${member.last_name} ${member.employee_id || ""} ${member.email || ""} ${member.role} ${member.department?.name || ""} ${member.location?.name || ""}`
      .toLowerCase()
      .includes(normalizedLinkageSearch),
  )
  const visibleMissingDepartmentStaff = missingDepartmentStaff.filter((member) =>
    `${member.first_name} ${member.last_name} ${member.employee_id || ""} ${member.email || ""} ${member.role} ${member.location?.name || ""}`
      .toLowerCase()
      .includes(normalizedLinkageSearch),
  )
  const visibleHodSummaries = hodLinkageSummaries.filter((hod) =>
    `${hod.name} ${hod.employee_id || ""} ${hod.email || ""} ${hod.role} ${hod.department || ""} ${hod.location || ""}`
      .toLowerCase()
      .includes(normalizedLinkageSearch),
  )

  return (
    <>
    <div className="space-y-8">
      <Card className="shadow-sm border-0 bg-gradient-to-br from-card to-card/50">
        <CardHeader className="pb-6">
          <CardTitle className="text-xl font-heading font-semibold flex items-center gap-2">
            <Users className="h-5 w-5 text-primary" />
            {staffView === "directory" ? "Staff Directory" : staffView === "unlinked" ? "Unlinked Staff" : staffView === "hods" ? "HOD Assignments" : "Missing Department"}
          </CardTitle>
          <CardDescription className="text-base">
            {staffView === "directory"
              ? "Manage QCC staff members, roles, and location assignments"
              : staffView === "unlinked"
                ? "Find active staff members who do not have a linked HOD"
                : staffView === "hods"
                  ? "Review linked staff and remove all assignments from a HOD when needed"
                  : "Find active staff members without a department and assign one manually"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {isAdministrator && (
            <div role="group" aria-label="Staff and HOD views" className="flex flex-wrap gap-2 border-b border-border pb-4">
              <Button aria-pressed={staffView === "directory"} variant={staffView === "directory" ? "default" : "outline"} onClick={() => setStaffView("directory")}>
                Staff Directory
              </Button>
              <Button aria-pressed={staffView === "unlinked"} variant={staffView === "unlinked" ? "default" : "outline"} onClick={() => setStaffView("unlinked")}>
                Unlinked Staff <Badge variant="secondary" className="ml-2">{linkageDataLoaded ? unlinkedStaff.length : "…"}</Badge>
              </Button>
              <Button aria-pressed={staffView === "hods"} variant={staffView === "hods" ? "default" : "outline"} onClick={() => setStaffView("hods")}>
                HOD Assignments <Badge variant="secondary" className="ml-2">{linkageDataLoaded ? hodLinkageSummaries.length : "…"}</Badge>
              </Button>
              <Button aria-pressed={staffView === "missing_department"} variant={staffView === "missing_department" ? "default" : "outline"} onClick={() => setStaffView("missing_department")}>
                Missing Department <Badge variant="secondary" className="ml-2">{linkageDataLoaded ? missingDepartmentStaff.length : "…"}</Badge>
              </Button>
            </div>
          )}

          {staffView === "directory" && (
            <>
          {error && (
            <Alert variant="destructive" className="border-destructive/20 bg-destructive/5">
              <AlertDescription className="font-medium">{error}</AlertDescription>
            </Alert>
          )}

          {currentUserRole === "regional_manager" && (
            <div className="flex items-center gap-2 px-3 py-2 bg-primary/5 border border-primary/20 rounded-lg text-sm text-primary mb-2">
              <MapPin className="h-4 w-4 shrink-0" />
              <span className="font-medium">
                Showing all staff at:{" "}
                <span className="font-semibold">
                  {locations.find((l) => l.id === currentUserLocationId)?.name || "Your assigned location"}
                </span>
              </span>
              <span className="text-xs text-muted-foreground ml-1">(filter by department below)</span>
            </div>
          )}

          <div className="flex flex-col lg:flex-row gap-4 items-start lg:items-center justify-between p-4 bg-muted/30 rounded-xl border border-border/50">
            <div className="flex flex-col sm:flex-row gap-3 flex-1">
              {/* Search Input */}
              <div className="relative flex-1 max-w-sm">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search by name, email, or ID..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10 bg-background/50 border-border/50 focus:bg-background"
                />
              </div>

              {/* Department Filter */}
              <Select value={selectedDepartment} onValueChange={setSelectedDepartment}>
                <SelectTrigger className="w-48 bg-background/50 border-border/50">
                  <Building2 className="h-4 w-4 mr-2 text-muted-foreground" />
                  <SelectValue placeholder="All Departments" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Departments</SelectItem>
                  {departments.map((dept) => (
                    <SelectItem key={dept.id} value={dept.id}>
                      {dept.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {/* Role Filter */}
              <Select value={selectedRole} onValueChange={setSelectedRole}>
                <SelectTrigger className="w-40 bg-background/50 border-border/50">
                  <Filter className="h-4 w-4 mr-2 text-muted-foreground" />
                  <SelectValue placeholder="All Roles" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Roles</SelectItem>
                  {ROLE_OPTIONS.filter(([value]) => (!isItAdmin || (canItAdminCreateRole(value) && !(isRegionalItAdmin && value === "department_head"))) && (value !== "leave_loan_officer" || isAdministrator)).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {/* Action Buttons */}
            <div className="flex gap-3">
              {canManageStaffLinks && (
                <Button type="button" variant="outline" title="Fallback only: links unassigned staff to an HR Executive. Use the Unlinked Staff tab for department- and location-based HOD assignment." onClick={handleAutoLinkUnassignedStaff} disabled={autoLinkLoading}>
                  <Link2 className="mr-2 h-4 w-4" />
                  {autoLinkLoading ? "Linking..." : "Fallback: HR Executive"}
                </Button>
              )}
              <Dialog open={isPasswordDialogOpen} onOpenChange={setIsPasswordDialogOpen}>
                <DialogTrigger asChild>
                  <Button variant="outline" className="shadow-sm hover:shadow-md transition-shadow bg-transparent">
                    <Key className="mr-2 h-4 w-4" />
                    Reset Passwords
                  </Button>
                </DialogTrigger>
                <DialogContent className="max-w-2xl">
                  <DialogHeader>
                    <DialogTitle className="font-heading">Password Management</DialogTitle>
                    <DialogDescription>Reset passwords for staff members</DialogDescription>
                  </DialogHeader>
                  <PasswordManagement isAdmin={true} />
                </DialogContent>
              </Dialog>

              <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
                <DialogTrigger asChild>
                  <Button className="shadow-sm hover:shadow-md transition-shadow">
                    <Plus className="mr-2 h-4 w-4" />
                    Add Staff
                  </Button>
                </DialogTrigger>
                <DialogContent className="max-w-lg">
                  <DialogHeader>
                    <DialogTitle className="font-heading">Add New Staff Member</DialogTitle>
                    <DialogDescription>Create a new staff account for QCC</DialogDescription>
                  </DialogHeader>
                  <div className="space-y-4 max-h-96 overflow-y-auto">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <Label htmlFor="firstName" className="font-medium">
                          First Name
                        </Label>
                        <Input
                          id="firstName"
                          value={newStaff.first_name}
                          onChange={(e) => setNewStaff({ ...newStaff, first_name: e.target.value })}
                          className="mt-1"
                        />
                      </div>
                      <div>
                        <Label htmlFor="lastName" className="font-medium">
                          Last Name
                        </Label>
                        <Input
                          id="lastName"
                          value={newStaff.last_name}
                          onChange={(e) => setNewStaff({ ...newStaff, last_name: e.target.value })}
                          className="mt-1"
                        />
                      </div>
                    </div>
                    <div>
                      <Label htmlFor="email" className="font-medium">
                        Email
                      </Label>
                      <Input
                        id="email"
                        type="email"
                        value={newStaff.email}
                        onChange={(e) => setNewStaff({ ...newStaff, email: e.target.value })}
                        className="mt-1"
                      />
                    </div>
                    <div>
                      <Label htmlFor="password" className="font-medium">
                        Password
                      </Label>
                      <Input
                        id="password"
                        type="password"
                        value={newStaff.password}
                        onChange={(e) => setNewStaff({ ...newStaff, password: e.target.value })}
                        className="mt-1"
                      />
                    </div>
                    <div>
                      <Label htmlFor="employeeId" className="font-medium">
                        Employee ID
                      </Label>
                      <Input
                        id="employeeId"
                        value={newStaff.employee_id}
                        onChange={(e) => setNewStaff({ ...newStaff, employee_id: e.target.value })}
                        className="mt-1"
                      />
                    </div>
                    <div>
                      <Label htmlFor="position" className="font-medium">
                        Position
                      </Label>
                    <Input
                      id="position"
                      value={newStaff.position}
                      onChange={(e) => {
                        const pos = e.target.value
                        // Auto-derive category from position text
                        const lower = pos.toLowerCase()
                        let derivedCategory = newStaff.staff_category || "Junior"
                        if (lower.includes("manager") || lower.includes("director")) derivedCategory = "Manager"
                        else if (lower.includes("senior") || lower.includes("principal")) derivedCategory = "Senior"
                        else if (lower.includes("officer")) derivedCategory = "Officer"
                        else if (pos.trim().length > 0) derivedCategory = "Junior"
                        setNewStaff({ ...newStaff, position: pos, staff_category: derivedCategory })
                      }}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label htmlFor="newStaffCategory" className="font-medium">
                      Category
                      <span className="text-xs text-muted-foreground font-normal ml-1">(Auto-set from Position)</span>
                    </Label>
                    <Select
                      value={newStaff.staff_category || "Junior"}
                      onValueChange={(value) => setNewStaff({ ...newStaff, staff_category: value })}
                    >
                      <SelectTrigger id="newStaffCategory" className="mt-1">
                        <SelectValue placeholder="Select Category" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Manager">Manager</SelectItem>
                        <SelectItem value="Senior">Senior</SelectItem>
                        <SelectItem value="Officer">Officer</SelectItem>
                        <SelectItem value="Junior">Junior</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground mt-1">
                      Used for leave entitlement and payment advice grouping
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="department" className="font-medium">
                      Department
                    </Label>
                      <Select
                        value={newStaff.department_id}
                        onValueChange={(value) => setNewStaff({ ...newStaff, department_id: value })}
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue placeholder="Select Department" />
                        </SelectTrigger>
                        <SelectContent>
                          {departments.map((dept) => (
                            <SelectItem key={dept.id} value={dept.id}>
                              {dept.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="role" className="font-medium">
                        Role
                      </Label>
                      <Select
                        value={newStaff.role}
                        onValueChange={(value) => setNewStaff({ ...newStaff, role: value })}
                      >
                        <SelectTrigger className="mt-1">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <div className="sticky top-0 z-10 bg-popover p-2">
                              <Input value={roleSearch} onChange={(event) => setRoleSearch(event.target.value)} placeholder="Search roles..." className="h-8" />
                            </div>
                            {ROLE_OPTIONS.filter(([value, label]) => {
  const allowedForItAdmin = canItAdminCreateRole(value)
  const allowed = isItAdmin
  ? allowedForItAdmin && !(isRegionalItAdmin && value === "department_head")
  : isAdministrator || !["accounts", "accounts_executive", "admin", "director_hr", "driver", "chief_driver", "hr_executive", "hr_leave_office", "leave_loan_officer", "hr_loan_office", "hr_records", "loan_office", "manager_hr", "managing_director", "regional_hr", "regional_manager", "secretary", "transport_manager"].includes(value) || (value === "it-admin" && canManageStaffLinks)
                              return allowed && `${label} ${value}`.toLowerCase().includes(roleSearch.toLowerCase())
                            }).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                          </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="assignedLocation" className="font-medium">
                        Assigned Location
                      </Label>
                      <Select
                        value={newStaff.assigned_location_id}
                        onValueChange={(value) => setNewStaff({ ...newStaff, assigned_location_id: value })}
                        required
                      >
                        <SelectTrigger className="mt-1 border-2 border-primary/20">
                          <SelectValue placeholder="Select Location (Required)" />
                        </SelectTrigger>
                        <SelectContent>
                          {locations.map((location) => (
                            <SelectItem key={location.id} value={location.id}>
                              <div className="flex items-center gap-2">
                                <MapPin className="h-3 w-3" />
                                {location.name} - {location.address}
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
                        {newStaff.role === "district_officer"
                          ? "District Officers require a district office or mapped district location. Regional IT Admins may assign only within their assigned region."
                          : "Each staff member must be assigned to their actual work location for accurate attendance tracking."}
                      </p>
                    </div>
                    <div>
                      <Label htmlFor="dateOfAppointment" className="font-medium">
                        Date of Appointment <span className="text-muted-foreground font-normal">(Optional)</span>
                      </Label>
                      <Input
                        id="dateOfAppointment"
                        type="date"
                        value={newStaff.date_of_appointment}
                        onChange={(e) => {
                          const newDate = e.target.value
                          setNewStaff({
                            ...newStaff,
                            date_of_appointment: newDate,
                            years_of_service: String(calculateYearsOfService(newDate)),
                          })
                        }}
                        className="mt-1"
                      />
                      <p className="text-xs text-muted-foreground mt-1">Years of service auto-calculates from this date</p>
                    </div>
                    <div>
                      <Label htmlFor="yearsOfService" className="font-medium">
                        Years of Service <span className="text-muted-foreground font-normal">(Auto-calculated)</span>
                      </Label>
                      <Input
                        id="yearsOfService"
                        type="number"
                        min="0"
                        step="1"
                        value={newStaff.years_of_service}
                        readOnly
                        disabled
                        className="mt-1 bg-muted"
                        placeholder="Calculated from appointment date"
                      />
                      <p className="text-xs text-muted-foreground mt-1">Automatically calculated from date of appointment</p>
                    </div>
                    <div>
                      <Label htmlFor="contactNumber" className="font-medium">
                        Contact Number <span className="text-muted-foreground font-normal">(Optional)</span>
                      </Label>
                      <Input
                        id="contactNumber"
                        type="tel"
                        value={newStaff.contact_number}
                        onChange={(e) => setNewStaff({ ...newStaff, contact_number: e.target.value })}
                        className="mt-1"
                        placeholder="+233 123 456 7890"
                      />
                      <p className="text-xs text-muted-foreground mt-1">For leave and loan notifications</p>
                    </div>
                  </div>
                  <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={() => setIsAddDialogOpen(false)}>
                      Cancel
                    </Button>
                    <Button onClick={handleAddStaff} className="shadow-sm">
                      Add Staff
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </div>
          </div>

          {/* Edit Dialog */}
          {editingStaff && (
            <Dialog open={!!editingStaff} onOpenChange={() => { setEditingStaff(null); setError(null) }}>
              <DialogContent className="max-w-md">
                <DialogHeader>
                  <DialogTitle className="font-heading">Edit Staff Member</DialogTitle>
                  <DialogDescription>Update staff member information and assignments</DialogDescription>
                </DialogHeader>
                {isItAdminSelfEdit && (
                  <p role="status" className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
                    {isRegionalItAdminSelfEdit
                      ? "Regional IT Admins cannot edit their own staff record here. Select another staff member within your assigned region to update allowed roles."
                      : "IT Admins cannot change their own role here, but may edit allowed roles for other staff in scope."}
                  </p>
                )}
                <fieldset disabled={isRegionalItAdminSelfEdit} className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="editFirstName" className="font-medium">
                        First Name
                      </Label>
                      <Input
                        id="editFirstName"
                        value={editingStaff.first_name || ""}
                        onChange={(e) => setEditingStaff({ ...editingStaff, first_name: e.target.value })}
                        className="mt-1"
                      />
                    </div>
                    <div>
                      <Label htmlFor="editLastName" className="font-medium">
                        Last Name
                      </Label>
                      <Input
                        id="editLastName"
                        value={editingStaff.last_name || ""}
                        onChange={(e) => setEditingStaff({ ...editingStaff, last_name: e.target.value })}
                        className="mt-1"
                      />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="editEmail" className="font-medium">
                      Email
                    </Label>
                    <Input
                      id="editEmail"
                      type="email"
                      value={editingStaff.email || ""}
                      onChange={(e) => setEditingStaff({ ...editingStaff, email: e.target.value })}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label htmlFor="editEmployeeId" className="font-medium">
                      Employee ID
                    </Label>
                    <Input
                      id="editEmployeeId"
                      value={editingStaff.employee_id || ""}
                      onChange={(e) => setEditingStaff({ ...editingStaff, employee_id: e.target.value })}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label htmlFor="editPosition" className="font-medium">
                      Position
                    </Label>
                    <Input
                      id="editPosition"
                      value={editingStaff.position || ""}
                      onChange={(e) => {
                        const pos = e.target.value
                        // Auto-derive category from position text
                        const lower = pos.toLowerCase()
                        let derivedCategory = editingStaff.staff_category || "Junior"
                        if (lower.includes("manager") || lower.includes("director")) derivedCategory = "Manager"
                        else if (lower.includes("senior") || lower.includes("principal")) derivedCategory = "Senior"
                        else if (lower.includes("officer")) derivedCategory = "Officer"
                        else if (pos.trim().length > 0) derivedCategory = "Junior"
                        setEditingStaff({ ...editingStaff, position: pos, staff_category: derivedCategory })
                      }}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label htmlFor="editStaffCategory" className="font-medium">
                      Category
                      <span className="text-xs text-muted-foreground font-normal ml-1">(Auto-set from Position)</span>
                    </Label>
                    <Select
  value={editingStaff.staff_category || "Junior"}
  onValueChange={(value) => setEditingStaff((current) => current ? { ...current, staff_category: value } : current)}

                    >
                      <SelectTrigger id="editStaffCategory" className="mt-1">
                        <SelectValue placeholder="Select Category" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Manager">Manager</SelectItem>
                        <SelectItem value="Senior">Senior</SelectItem>
                        <SelectItem value="Officer">Officer</SelectItem>
                        <SelectItem value="Junior">Junior</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground mt-1">
                      Used for leave entitlement and payment advice grouping
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="editDepartment" className="font-medium">
                      Department
                    </Label>
                    <Select
                      value={editingStaff.department_id || editingStaff.departments?.id || "none"}
                      onValueChange={(value) =>
                        setEditingStaff({
                          ...editingStaff,
                          department_id: value,
                          departments: departments.find((d) => d.id === value),
                        })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select Department" />
                      </SelectTrigger>
                      <SelectContent>
                        {departments.map((dept) => (
                          <SelectItem key={dept.id} value={dept.id}>
                            {dept.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="editRole" className="font-medium">
                      Role
                    </Label>
                    <Select
                      value={editingStaff.role}
                      disabled={isItAdminSelfEdit}
                      onValueChange={(value) => setEditingStaff({ ...editingStaff, role: value })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder={editingStaff.role || "Select Role"} />
                      </SelectTrigger>
                      <SelectContent>
                        {isItAdmin ? (
                          <>
                            {!isCurrentRoleAssignableByItAdmin && (
                              <SelectItem value={editingStaff.role} disabled>
                                {ROLE_OPTIONS.find(([value]) => value === editingStaff.role)?.[1] || editingStaff.role} (current role)
                              </SelectItem>
                            )}
                            {IT_ADMIN_ROLE_OPTIONS.filter(([value]) => !(isRegionalItAdmin && value === "department_head")).map(([value, label]) => (
                              <SelectItem key={value} value={value}>{label}</SelectItem>
                            ))}
                          </>
                        ) : (
                          <>
                            {isAdministrator && <SelectItem value="accounts">Accounts</SelectItem>}
                            {isAdministrator && <SelectItem value="accounts_executive">Accounts Executive</SelectItem>}
                            <SelectItem value="audit_staff">Audit Staff</SelectItem>
                            {isAdministrator && <SelectItem value="admin">Admin</SelectItem>}
                            {isAdministrator && <SelectItem value="anniversary_committee">COCOBOD Anniversary Committee</SelectItem>}
                            {isAdministrator && <SelectItem value="anniversary_secretariat">80th Anniversary Secretariat</SelectItem>}
                            <SelectItem value="contract">Contract</SelectItem>
                            <SelectItem value="department_head">Department Head</SelectItem>
                            <SelectItem value="district_officer">District Officer (DO)</SelectItem>
                            {isAdministrator && <SelectItem value="director_hr">Director HR</SelectItem>}
                            {isAdministrator && <SelectItem value="hr_executive">HR Executive</SelectItem>}
                            {isAdministrator && <SelectItem value="hr_leave_office">HR Leave Office</SelectItem>}
                            {isAdministrator && <SelectItem value="hr_loan_office">HR Loan Office</SelectItem>}
                            {isAdministrator && <SelectItem value="leave_loan_officer">Leave & Loan Officer</SelectItem>}
                            {isAdministrator && <SelectItem value="hr_records">HR Records Office</SelectItem>}
                            <SelectItem value="intern">Intern</SelectItem>
                            {canManageStaffLinks && <SelectItem value="it-admin">IT Admin</SelectItem>}
                            {isAdministrator && <SelectItem value="loan_office">Loan Office (Legacy)</SelectItem>}
                            {isAdministrator && <SelectItem value="manager_hr">Manager HR</SelectItem>}
                            {isAdministrator && <SelectItem value="managing_director">Managing Director</SelectItem>}
                            {isAdministrator && <SelectItem value="driver">Driver</SelectItem>}
                            {isAdministrator && <SelectItem value="chief_driver">Chief Driver</SelectItem>}
                                {isAdministrator && <SelectItem value="transport_manager">Transport Manager</SelectItem>}
                            <SelectItem value="nsp">NSP</SelectItem>
                            {isAdministrator && <SelectItem value="regional_hr">Regional HR Officer</SelectItem>}
                            {isAdministrator && <SelectItem value="regional_manager">Regional Manager</SelectItem>}
                            {isAdministrator && <SelectItem value="research_manager">Research Manager</SelectItem>}
                            {isAdministrator && <SelectItem value="deputy_research_manager">Deputy Research Manager</SelectItem>}
                            {isAdministrator && <SelectItem value="secretary">Secretary</SelectItem>}
                            <SelectItem value="staff">Staff</SelectItem>
                          </>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="editAssignedLocation" className="font-medium">
                      Assigned Location
                    </Label>
                    <Select
                      value={editingStaff.assigned_location_id || "none"}
                      onValueChange={(value) => setEditingStaff({ ...editingStaff, assigned_location_id: value })}
                      required
                    >
                      <SelectTrigger className="border-2 border-primary/20">
                        <SelectValue placeholder="Select Location (Required)" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none" disabled>
                          <span className="text-muted-foreground">Select a location</span>
                        </SelectItem>
                        {locations.map((location) => (
                          <SelectItem key={location.id} value={location.id}>
                            <div className="flex items-center gap-1 text-sm">
                              <MapPin className="h-3 w-3 text-muted-foreground" />
                              <span className="truncate max-w-32" title={location.address}>
                                {location.name}
                              </span>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground mt-1">
                      {editingStaff.role === "district_officer"
                        ? "District Officers require a district office or mapped district location. Regional IT Admins may assign only within their assigned region."
                        : "Staff must be assigned to their actual work location."}
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="editDateOfAppointment" className="font-medium">
                      Date of Appointment <span className="text-muted-foreground font-normal">(Optional)</span>
                    </Label>
                    <Input
                      id="editDateOfAppointment"
                      type="date"
                      value={editingStaff.date_of_appointment || ""}
                      onChange={(e) => {
                        const newDate = e.target.value
                        setEditingStaff({
                          ...editingStaff,
                          date_of_appointment: newDate,
                          years_of_service: String(calculateYearsOfService(newDate)),
                        })
                      }}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label htmlFor="editYearsOfService" className="font-medium">
                      Years of Service <span className="text-muted-foreground font-normal">(Auto-calculated)</span>
                    </Label>
                    <Input
                      id="editYearsOfService"
                      type="number"
                      min="0"
                      step="1"
                      value={editingStaff.years_of_service ?? ""}
                      readOnly
                      disabled
                      className="mt-1 bg-muted"
                    />
                  </div>
                  <div>
                    <Label htmlFor="editContactNumber" className="font-medium">
                      Contact Number <span className="text-muted-foreground font-normal">(Optional)</span>
                    </Label>
                    <Input
                      id="editContactNumber"
                      type="tel"
                      value={editingStaff.contact_number || ""}
                      onChange={(e) => setEditingStaff({ ...editingStaff, contact_number: e.target.value })}
                      className="mt-1"
                      placeholder="+233 123 456 7890"
                    />
                  </div>
                </fieldset>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setEditingStaff(null)}>
                    Cancel
                  </Button>
                  {canManageStaffLinks && !isItAdminSelfEdit && !isHodExemptRole(editingStaff.role) && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        const staff = editingStaff
                        setEditingStaff(null)
                        if (staff) openHodLinkDialog(staff)
                      }}
                    >
                      <Link2 className="mr-2 h-3 w-3" />
                      Link to HOD
                    </Button>
                  )}
                  <Button onClick={handleEditStaff} disabled={isRegionalItAdminSelfEdit}>Update Staff</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}

          <div className="border-0 rounded-xl overflow-hidden shadow-sm bg-background/50">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50 hover:bg-muted/50 border-border/50">
                  <TableHead className="font-semibold text-foreground">Name</TableHead>
                  <TableHead className="font-semibold text-foreground">Employee ID</TableHead>
                  <TableHead className="font-semibold text-foreground">Email</TableHead>
                  <TableHead className="font-semibold text-foreground">Department</TableHead>
                  <TableHead className="font-semibold text-foreground">Role</TableHead>
                  <TableHead className="font-semibold text-foreground">Assigned To (HOD)</TableHead>
                  <TableHead className="font-semibold text-foreground">Assigned Location</TableHead>
                  <TableHead className="font-semibold text-foreground">Status</TableHead>
                  <TableHead className="font-semibold text-foreground">Last modified</TableHead>
                  <TableHead className="font-semibold text-foreground">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-12">
                      <div className="flex items-center justify-center gap-2">
                        <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin"></div>
                        <span className="text-muted-foreground font-medium">Loading staff...</span>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : staff.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-12">
                      <div className="space-y-2">
                        <Users className="h-12 w-12 text-muted-foreground mx-auto" />
                        <p className="text-muted-foreground font-medium">No staff members found</p>
                        <p className="text-sm text-muted-foreground">Try adjusting your search filters</p>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  staff.map((member) => (
                    <TableRow key={member.id} className="hover:bg-muted/30 transition-colors">
                      <TableCell className="font-semibold">
                        {member.first_name} {member.last_name}
                      </TableCell>
                      <TableCell className="font-mono text-sm">{member.employee_id}</TableCell>
                      <TableCell className="text-sm">{member.email}</TableCell>
                      <TableCell>
                        <span className="text-sm font-medium">{member.departments?.name || "N/A"}</span>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            member.role === "admin"
                              ? "default"
                              : member.role === "department_head"
                                ? "secondary"
                                : member.role === "audit_staff"
                                  ? "secondary"
                                  : member.role === "nsp"
                                    ? "default"
                                    : member.role === "intern"
                                      ? "outline"
                                      : member.role === "contract"
                                        ? "destructive"
                                        : "outline"
                          }
                          className="font-medium"
                        >
                          {member.role.replace("_", " ")}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {isHodExemptRole(member.role) ? (
                          <span className="text-xs text-muted-foreground italic">Not required for this role</span>
                        ) : (member as any).hod_links && (member as any).hod_links.length > 0 ? (
                          <div className="space-y-1">
                            {(member as any).hod_links.map((hod: any, idx: number) => (
                              <div key={`${member.id}-hod-${idx}`} className="text-sm">
                                <div className="font-semibold text-primary">{hod.name}</div>
                                <div className="text-xs text-muted-foreground">{hod.role.replace("_", " ")}</div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground italic">Not linked</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {member.geofence_locations ? (
                          <div className="flex items-center gap-2 text-sm">
                            <MapPin className="h-3 w-3 text-muted-foreground" />
                            <span className="truncate max-w-32 font-medium" title={member.geofence_locations.address}>
                              {member.geofence_locations.name}
                            </span>
                          </div>
                        ) : (
                          <span className="text-muted-foreground text-sm">No location</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant={member.is_active ? "default" : "destructive"} className="font-medium">
                          {member.is_active ? "Active" : "Inactive"}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {member.last_modified_by ? (
                          <div className="text-sm">
                            <div className="font-medium">{member.last_modified_by.name}</div>
                            <div className="text-xs text-muted-foreground">{member.last_modified_by.role} • {new Date(member.last_modified_by.at).toLocaleString()}</div>
                          </div>
                        ) : member.updated_at ? (
                          <div className="text-sm text-muted-foreground">Updated • {new Date(member.updated_at).toLocaleString()}</div>
                        ) : (
                          <div className="text-sm text-muted-foreground">No recent changes</div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => { setError(null); setEditingStaff({ ...member }) }}
                            title={isItAdmin && member.id === currentUserId ? "IT Admins cannot edit their own staff record here" : "Edit staff member"}
                            className="h-8 w-8 p-0 hover:bg-primary/10 hover:border-primary/20"
                            disabled={
                              isItAdmin && (member.id === currentUserId || displayRole(member.role) === "admin" || displayRole(member.role) === "it-admin")
                            }
                          >
                            <Edit className="h-3 w-3" />
                          </Button>
                          <Button
                            size="sm"
                            variant={member.is_active ? "outline" : "default"}
                            onClick={() => handleUpdateStaff(member.id, { is_active: !member.is_active })}
                            title={member.is_active ? "Deactivate this staff member" : "Activate this staff member"}
                            aria-label={member.is_active ? "Deactivate this staff member" : "Activate this staff member"}
                            className={
                              member.is_active
                                ? "h-8 gap-1.5 px-2.5 hover:bg-destructive/10 hover:border-destructive/30 hover:text-destructive"
                                : "h-8 gap-1.5 px-2.5 bg-chart-2 text-white hover:bg-chart-2/90"
                            }
                            disabled={
                              isItAdmin && (
                                member.id === currentUserId ||
                                (member.is_active && ["admin", "administrator", "it-admin", "it_admin"].includes(
                                  String(member.role || "").trim().toLowerCase().replace(/[-\s]+/g, "_"),
                                ))
                              )
                            }
                          >
                            {member.is_active ? <UserX className="h-3.5 w-3.5" /> : <UserCheck className="h-3.5 w-3.5" />}
                            <span className="text-xs font-medium">{member.is_active ? "Deactivate" : "Activate"}</span>
                          </Button>
                          {canManageStaffLinks && !(isItAdmin && member.id === currentUserId) && !isHodExemptRole(member.role) && (
                            <Button
                              size="sm"
                              variant="outline"
                              title={(member as any).hod_links?.length ? "Manage or deselect HOD assignments" : "Assign to HOD"}
                              aria-label={(member as any).hod_links?.length ? "Manage or deselect HOD assignments" : "Assign to HOD"}
                              onClick={() => openHodLinkDialog(member)}
                              className="h-8 w-8 p-0 hover:bg-blue-50 hover:border-blue-300"
                            >
                              {(member as any).hod_links?.length ? <Link2Off className="h-3 w-3" /> : <Link2 className="h-3 w-3" />}
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>

            {/* Simple pagination controls */}
            <div className="flex items-center justify-end gap-2 mt-3">
              <Button size="sm" variant="outline" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>
                Prev
              </Button>
              <div className="text-sm text-muted-foreground">Page {page} / {totalPages}</div>
              <Button size="sm" variant="outline" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages}>
                Next
              </Button>
            </div>
          </div>
            </>
          )}

          {isAdministrator && staffView === "unlinked" && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-lg font-semibold">Staff without a linked HOD</h2>
                  <p className="text-sm text-muted-foreground">Active eligible staff; NSP and Intern roles are exempt. Automatic matching uses the appropriate same-department approver and prefers the same location; regional staff use their covering Regional Manager.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" onClick={() => void fetchHodLinkageManagement()} disabled={linkageManagementLoading || autoLinkHodLoading}>
                    {linkageManagementLoading ? "Refreshing…" : "Refresh list"}
                  </Button>
                  <Button type="button" onClick={() => setIsAutoLinkConfirmOpen(true)} disabled={linkageManagementLoading || autoLinkHodLoading || unlinkedStaff.length === 0}>
                    <Link2 data-icon="inline-start" /> {autoLinkHodLoading ? "Linking staff…" : "Auto-link eligible staff"}
                  </Button>
                </div>
              </div>
              <div className="relative max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input aria-label="Search unlinked staff" className="pl-10" placeholder="Search by name, staff ID, department, or location" value={linkageSearch} onChange={(event) => setLinkageSearch(event.target.value)} />
              </div>
              {linkageManagementError && <Alert variant="destructive"><AlertDescription>{linkageManagementError}</AlertDescription></Alert>}
              <p className="text-sm text-muted-foreground">Showing {visibleUnlinkedStaff.length} of {unlinkedStaff.length} unlinked staff members.</p>
              <div className="overflow-x-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Employee ID</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>Department</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Assigned Location</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {linkageManagementLoading ? (
                      <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">Loading unlinked staff…</TableCell></TableRow>
                    ) : visibleUnlinkedStaff.length === 0 ? (
                      <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">No unlinked staff match this search.</TableCell></TableRow>
                    ) : visibleUnlinkedStaff.map((member) => (
                      <TableRow key={member.id}>
                        <TableCell className="font-medium">{member.first_name} {member.last_name}</TableCell>
                        <TableCell className="font-mono text-sm">{member.employee_id || "—"}</TableCell>
                        <TableCell>{member.email || "—"}</TableCell>
                        <TableCell>{member.department?.name || "—"}</TableCell>
                        <TableCell><Badge variant="outline">{displayRole(member.role)}</Badge></TableCell>
                        <TableCell>{member.location?.name || "No location"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}

          {isAdministrator && staffView === "missing_department" && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-lg font-semibold">Staff without a department</h2>
                  <p className="text-sm text-muted-foreground">Assign a department to active staff profiles where the department is missing or invalid.</p>
                </div>
                <Button type="button" variant="outline" onClick={() => void fetchHodLinkageManagement()} disabled={linkageManagementLoading || departmentAssignmentLoading}>
                  {linkageManagementLoading ? "Refreshing…" : "Refresh list"}
                </Button>
              </div>
              <div className="relative max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input aria-label="Search staff without a department" className="pl-10" placeholder="Search by name, staff ID, email, role, or location" value={linkageSearch} onChange={(event) => setLinkageSearch(event.target.value)} />
              </div>
              {linkageManagementError && <Alert variant="destructive"><AlertDescription>{linkageManagementError}</AlertDescription></Alert>}
              <p className="text-sm text-muted-foreground">Showing {visibleMissingDepartmentStaff.length} of {missingDepartmentStaff.length} staff without a department.</p>
              <div className="overflow-x-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Employee ID</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Assigned Location</TableHead>
                      <TableHead>Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {linkageManagementLoading ? (
                      <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">Loading staff without departments…</TableCell></TableRow>
                    ) : visibleMissingDepartmentStaff.length === 0 ? (
                      <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">No staff without a department match this search.</TableCell></TableRow>
                    ) : visibleMissingDepartmentStaff.map((member) => (
                      <TableRow key={member.id}>
                        <TableCell className="font-medium">{member.first_name} {member.last_name}</TableCell>
                        <TableCell className="font-mono text-sm">{member.employee_id || "—"}</TableCell>
                        <TableCell>{member.email || "—"}</TableCell>
                        <TableCell><Badge variant="outline">{displayRole(member.role)}</Badge></TableCell>
                        <TableCell>{member.location?.name || "No location"}</TableCell>
                        <TableCell>
                          <Button type="button" size="sm" onClick={() => {
                            setDepartmentAssignmentTarget(member)
                            setDepartmentAssignmentValue("")
                          }} disabled={departments.length === 0}>
                            <Building2 data-icon="inline-start" /> Assign department
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}

          {isAdministrator && staffView === "hods" && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-lg font-semibold">Current HOD assignments</h2>
                  <p className="text-sm text-muted-foreground">Click a HOD or choose Remove links to unlink every staff member currently assigned to them.</p>
                </div>
                <Button type="button" variant="outline" onClick={() => void fetchHodLinkageManagement()} disabled={linkageManagementLoading}>
                  {linkageManagementLoading ? "Refreshing…" : "Refresh list"}
                </Button>
              </div>
              <div className="relative max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input aria-label="Search HOD assignments" className="pl-10" placeholder="Search HOD by name, ID, role, or location" value={linkageSearch} onChange={(event) => setLinkageSearch(event.target.value)} />
              </div>
              {linkageManagementError && <Alert variant="destructive"><AlertDescription>{linkageManagementError}</AlertDescription></Alert>}
              <p className="text-sm text-muted-foreground">Showing {visibleHodSummaries.length} of {hodLinkageSummaries.length} HODs with staff assignments.</p>
              {linkageManagementLoading ? (
                <div className="rounded-lg border border-border py-10 text-center text-muted-foreground">Loading HOD assignments…</div>
              ) : visibleHodSummaries.length === 0 ? (
                <div className="rounded-lg border border-border py-10 text-center text-muted-foreground">No current HOD assignments match this search.</div>
              ) : (
                <div className="flex flex-col divide-y rounded-lg border border-border">
                  {visibleHodSummaries.map((hod) => (
                    <div key={hod.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <Button type="button" variant="link" className="h-auto p-0 text-left font-semibold" onClick={() => setHodPendingRemoval(hod)}>
                          {hod.name}
                        </Button>
                        <div className="mt-1 flex flex-wrap gap-x-2 text-sm text-muted-foreground">
                          <span>{displayRole(hod.role)}</span>
                          {hod.employee_id && <span>· ID {hod.employee_id}</span>}
                          {hod.department && <span>· {hod.department}</span>}
                          {hod.location && <span>· {hod.location}</span>}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {hod.staff_preview.map((staffMember) => staffMember.name).join(", ")}
                          {hod.linked_staff_count > hod.staff_preview.length ? `, and ${hod.linked_staff_count - hod.staff_preview.length} more` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <Badge variant="secondary">{hod.linked_staff_count} linked staff</Badge>
                        <Button type="button" variant="destructive" onClick={() => setHodPendingRemoval(hod)}>
                          <Link2Off data-icon="inline-start" /> Remove links
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>

      <Dialog open={isAutoLinkConfirmOpen} onOpenChange={(open) => { if (!autoLinkHodLoading) setIsAutoLinkConfirmOpen(open) }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Auto-link eligible unlinked staff?</DialogTitle>
            <DialogDescription>
              This will process {unlinkedStaff.length} eligible staff members. NSP and Intern roles are excluded. Non-regional staff are matched to the appropriate same-department approver (such as an HR Manager, Accounts Executive, Transport Manager, or Department Head), preferring the same location. Regional and district staff are matched to their covering Regional Manager, with a same-region fallback. Staff with no suitable match will remain unlinked.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setIsAutoLinkConfirmOpen(false)} disabled={autoLinkHodLoading}>Cancel</Button>
            <Button type="button" onClick={() => void handleAutoLinkEligibleStaff()} disabled={autoLinkHodLoading || unlinkedStaff.length === 0}>
              <Link2 data-icon="inline-start" /> {autoLinkHodLoading ? "Linking staff…" : `Auto-link ${unlinkedStaff.length} staff`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* HOD Linkage Dialog */}
      <Dialog open={!!hodLinkStaff} onOpenChange={(open) => {
        if (!open) {
          setHodLinkStaff(null)
          setHodSearchQuery("")
          setHodLinkHodIds([])
          setHodLinkError(null)
          setHodRecommendedIds([])
        }
      }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Manage Staff HOD Assignments</DialogTitle>
            <DialogDescription>
              {hodLinkStaff && (hodLinkStaff.geofence_locations?.name ? `Location: ${hodLinkStaff.geofence_locations.name}. ` : "")}
              {hodLinkStaff && isNonRegionalLocation(hodLinkStaff.geofence_locations?.name)
                ? "Department Heads in the same department are recommended first, but any Department Head or Regional Manager can be linked. "
                : "Regional Managers at this location or its parent regional office are recommended first, but any Regional Manager or Department Head can be linked. "}
              Select one HOD for <strong>{hodLinkStaff?.first_name} {hodLinkStaff?.last_name}</strong>. Uncheck the selected HOD to remove the assignment.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {hodLinkError && (
              <Alert variant="destructive"><AlertDescription>{hodLinkError}</AlertDescription></Alert>
            )}
            <div className="space-y-2.5">
              <Label htmlFor="hod-search" className="text-sm font-medium">Search Regional Manager or Department Head</Label>
              <Input
                id="hod-search"
                placeholder="Search by name, staff ID, role, department, or location..."
                value={hodSearchQuery}
                onChange={(e) => setHodSearchQuery(e.target.value.toLowerCase())}
                className="h-10"
              />
              <p className="text-xs text-muted-foreground">
                {hodCandidates.length > 0
                  ? `Found ${filterHodCandidates(hodCandidates, hodSearchQuery).length} of ${hodCandidates.length} HODs`
                  : "No Regional Managers, Transport Managers, or Department Heads are available yet."}
              </p>
            </div>
            <div className="space-y-2">
              <Label className="text-sm font-medium">Select HOD</Label>
              <div className="border rounded-lg p-3 max-h-48 overflow-y-auto space-y-2">
                {filterHodCandidates(hodCandidates, hodSearchQuery).length === 0 ? (
                  <p className="text-sm text-muted-foreground italic py-4 text-center">
                    {hodSearchQuery ? "No matching candidates found" : "No Regional Managers, Transport Managers, or Department Heads are available yet."}
                  </p>
                ) : (
                  filterHodCandidates(hodCandidates, hodSearchQuery).map((hod) => (
                    <div key={hod.id} className="flex items-center gap-2 p-2 hover:bg-muted rounded cursor-pointer">
                      <input
                        type="checkbox"
                        id={`hod-${hod.id}`}
                        checked={hodLinkHodIds.includes(hod.id)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setHodLinkHodIds([...hodLinkHodIds, hod.id])
                          } else {
                            setHodLinkHodIds(hodLinkHodIds.filter((id) => id !== hod.id))
                          }
                        }}
                        className="h-4 w-4 rounded"
                      />
                      <label htmlFor={`hod-${hod.id}`} className="flex-1 cursor-pointer text-sm">
                        <div className="font-medium flex items-center gap-2">
                          <span>{hod.first_name} {hod.last_name}</span>
                          {hodRecommendedIds.includes(hod.id) && (
                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0">Recommended</Badge>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {hod.employee_id && `ID: ${hod.employee_id} • `}
                          {hod.role.replace(/_/g, " ")} {hod.departments?.name ? `• ${hod.departments.name}` : ""}
                          {hod.geofence_locations?.name ? ` • ${hod.geofence_locations.name}` : ""}
                        </div>
                      </label>
                    </div>
                  ))
                )}
              </div>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  {hodLinkHodIds.length > 0 ? `Selected: ${hodLinkHodIds.length} HOD(s)` : "No HOD assignments selected"}
                </p>
                {hodLinkHodIds.length > 0 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setHodLinkHodIds([])}>
                    Clear all
                  </Button>
                )}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHodLinkStaff(null)}>Cancel</Button>
            <Button onClick={handleHodLink} disabled={hodLinkLoading}>
              {hodLinkLoading ? "Saving..." : "Save assignments"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!hodPendingRemoval} onOpenChange={(open) => { if (!open && !hodRemovalLoading) setHodPendingRemoval(null) }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Remove all staff links from this HOD?</DialogTitle>
            <DialogDescription>
              This immediately unlinks every staff member assigned to {hodPendingRemoval?.name}. It clears current HOD link records and legacy profile and nonregional transport assignments. Staff accounts and their roles are not changed.
            </DialogDescription>
          </DialogHeader>
          {hodPendingRemoval && (
            <div className="rounded-lg border border-border bg-muted/30 p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="font-semibold">{hodPendingRemoval.name}</div>
                <Badge variant="secondary">{hodPendingRemoval.linked_staff_count} staff</Badge>
              </div>
              {hodPendingRemoval.staff_preview.length > 0 && (
                <p className="mt-2 text-sm text-muted-foreground">{hodPendingRemoval.staff_preview.map((staffMember) => staffMember.name).join(", ")}{hodPendingRemoval.linked_staff_count > hodPendingRemoval.staff_preview.length ? `, and ${hodPendingRemoval.linked_staff_count - hodPendingRemoval.staff_preview.length} more` : ""}</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setHodPendingRemoval(null)} disabled={hodRemovalLoading}>Cancel</Button>
            <Button type="button" variant="destructive" onClick={() => void handleRemoveHodLinks()} disabled={hodRemovalLoading || !hodPendingRemoval}>
              <Link2Off data-icon="inline-start" /> {hodRemovalLoading ? "Removing links…" : "Remove all links"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!departmentAssignmentTarget} onOpenChange={(open) => {
        if (!open && !departmentAssignmentLoading) {
          setDepartmentAssignmentTarget(null)
          setDepartmentAssignmentValue("")
        }
      }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Assign staff department</DialogTitle>
            <DialogDescription>
              Choose a department for {departmentAssignmentTarget?.first_name} {departmentAssignmentTarget?.last_name}. This updates the staff profile without changing their role or location.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 py-2">
            <Label htmlFor="missing-staff-department">Department</Label>
            <Select value={departmentAssignmentValue} onValueChange={setDepartmentAssignmentValue}>
              <SelectTrigger id="missing-staff-department">
                <SelectValue placeholder="Select department" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {departments.map((department) => (
                    <SelectItem key={department.id} value={department.id}>{department.name}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDepartmentAssignmentTarget(null)} disabled={departmentAssignmentLoading}>Cancel</Button>
            <Button type="button" onClick={() => void handleAssignMissingDepartment()} disabled={departmentAssignmentLoading || !departmentAssignmentTarget || !departmentAssignmentValue}>
              {departmentAssignmentLoading ? "Assigning…" : "Save department"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </>
  )
}
