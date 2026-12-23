"use client"

import { useState, useMemo } from "react"
import { useRouter } from "next/navigation"
import { Badge } from "@/components/ui/badge"
import { useToast } from "@/hooks/use-toast"
import { QccMemoPreviewModal } from "@/components/leave/hr-approvals-tab"
import { DEFAULT_PERMANENT_LEAVE_MEMO_CC } from "@/lib/leave-memo-cc"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Input } from "@/components/ui/input"
import {
  Banknote,
  Bus,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Loader2,
  Pencil,
  Printer,
  Search,
  Star,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { getLeaveMemoAccess } from "@/lib/leave-memo-access"

interface LoanMemo {
  id: string
  request_number: string
  loan_type_label: string
  fixed_amount: number | null
  requested_amount: number | null
  status: string
  created_at: string
  md_approved_at: string | null
  md_approved_by_name: string | null
  staff_full_name: string | null
  staff_number: string | null
  user_id: string | null
    user_profiles: any
}

interface LeaveMemo {
  id: string
  leave_type: string
  status: string
  workflow_route: string | null
  workflow_stage: string | null
  staff_category: string | null
  start_date: string
  end_date: string
  granted_days: number
  reason: string | null
  created_at: string
  hr_approved_at: string | null
  hr_approval_note?: string | null
  memo_token: string | null
  memo_reference: string | null
  reference_number?: string | null
  memo_reference_locked: boolean | null
  user_id: string
  user_profiles: {
    first_name: string
    last_name: string
    employee_id: string
    profile_image_url: string | null
    staff_category?: string | null
    position?: string | null
    departments: { name: string } | null
    geofence_locations?: { name: string; districts?: { name: string } | { name: string }[] | null } | { name: string; districts?: { name: string } | { name: string }[] | null }[] | null
  } | null
}

interface RegionalTransportMemo {
  id: string
  reference_number: string | null
  purpose: string
  origin: string
  destination: string
  event_date: string
  passenger_count: number
  workflow_stage: string
  status: string
  created_at: string
  memo_reference: string | null
  memo_date: string | null
  memo_subject: string | null
  memo_body: string | null
  memo_amendments?: string | null
  signed_memo_url?: string | null
}

interface ApprovedMemo {
  id: string
  request_number: string
  type: "loan" | "leave"
  loan_type_label?: string
  leave_type?: string
  staff_full_name: string | null
  staff_number: string | null
  staff_rank?: string | null
  staff_department?: string | null
  staff_location?: string | null
  fixed_amount?: number | null
  start_date?: string
  end_date?: string
  granted_days?: number | null
  md_approved_at: string
  md_approved_by_name: string | null
  status?: string
  memo_content?: string
  expected_memo_content?: string
  original_memo_content?: string
}

interface Props {
  profile: {
    id: string
    role: string
    first_name: string
    last_name: string
    profile_image_url: string | null
    departments: { name: string } | { name: string }[] | null
  }
  loanMemos: LoanMemo[]
  leaveMemos: LeaveMemo[]
  approvedMemos?: ApprovedMemo[]
  regionalTransportMemos?: RegionalTransportMemo[]
  regionalScope?: boolean
  viewerRole?: string
  isAdministrator?: boolean
}

function fmtAmt(n: number | null) {
  if (!n) return "—"
  return `GHc ${n.toLocaleString("en-GH", { minimumFractionDigits: 2 })}`
}

function fmtDate(d: string | null) {
  if (!d) return "—"
  const date = new Date(`${d.slice(0, 10)}T00:00:00`)
  if (Number.isNaN(date.getTime())) return d
  return `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")}/${date.getFullYear()}`
}

function leaveDays(start: string, end: string, grantedDays?: number | null) {
  if (grantedDays !== undefined && grantedDays !== null) {
    const granted = Number(grantedDays)
    return Number.isInteger(granted) && granted > 0 ? `${granted} day${granted !== 1 ? "s" : ""}` : "Days unavailable"
  }
  const startDate = new Date(`${start.slice(0, 10)}T00:00:00`)
  const endDate = new Date(`${end.slice(0, 10)}T00:00:00`)
  const diff = Math.floor((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)) + 1
  return Number.isFinite(diff) && diff > 0 ? `${diff} day${diff !== 1 ? "s" : ""}` : "Days unavailable"
}

function getLeaveMemoLocation(memo: LeaveMemo): string {
  const locations = memo.user_profiles?.geofence_locations
  const location = Array.isArray(locations) ? locations[0] : locations
  const districts = location?.districts
  const district = Array.isArray(districts) ? districts[0] : districts
  return String(district?.name || location?.name || "").trim()
}

function leaveStartMonthKey(value?: string | null): string {
  const match = String(value || "").slice(0, 10).match(/^(\d{4})-(\d{2})-/)
  return match ? `${match[1]}-${match[2]}` : ""
}

function leaveStartMonthLabel(key: string): string {
  const [year, month] = key.split("-").map(Number)
  if (!year || !month) return "Date unavailable"
  return new Intl.DateTimeFormat("en-GH", { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1))
}

function getLeaveMemoAccessForConsole(memo: LeaveMemo) {
  return getLeaveMemoAccess({
    status: memo.status,
    workflowStage: memo.workflow_stage,
    workflowRoute: memo.workflow_route,
    leaveType: memo.leave_type,
    leaveStartDate: memo.start_date,
    staffCategory: memo.staff_category || memo.user_profiles?.staff_category,
    staffPosition: memo.user_profiles?.position,
    memoReference: memo.memo_reference,
    referenceNumber: memo.reference_number,
    memoReferenceLocked: memo.memo_reference_locked,
  })
}

function approvalMonthKey(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "unknown" : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`
}

function approvalMonthLabel(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : new Intl.DateTimeFormat("en-GH", { month: "long", year: "numeric" }).format(date)
}

const LOAN_STATUS_MAP: Record<string, { label: string; color: string }> = {
  awaiting_director_hr: { label: "HR Exec Approved (Pending MD)", color: "bg-blue-100 text-blue-800 border-blue-200" },
  approved_director: { label: "MD Approved", color: "bg-emerald-100 text-emerald-800 border-emerald-200" },
  archived: { label: "Archived (MD Approved)", color: "bg-slate-100 text-slate-700 border-slate-200" },
  staff_receiving_funds: { label: "Funds Disbursed", color: "bg-violet-100 text-violet-800 border-violet-200" },
  partially_recovered: { label: "Partially Recovered", color: "bg-amber-100 text-amber-800 border-amber-200" },
  fully_recovered: { label: "Fully Recovered", color: "bg-slate-100 text-slate-800 border-slate-200" },
}

const LEAVE_STATUS_MAP: Record<string, { label: string; color: string }> = {
  approved: { label: "Regional Manager Approved", color: "bg-emerald-100 text-emerald-800 border-emerald-200" },
  regional_manager_approved: { label: "Regional Manager Approved", color: "bg-emerald-100 text-emerald-800 border-emerald-200" },
  pending_regional_manager_approval: { label: "Awaiting Regional Manager Approval", color: "bg-amber-100 text-amber-800 border-amber-200" },
  pending_regional_hr_review: { label: "Pending Regional HR Review", color: "bg-sky-100 text-sky-800 border-sky-200" },
  hr_approved: { label: "HR Approved", color: "bg-blue-100 text-blue-800 border-blue-200" },
  hod_approved: { label: "HOD Approved", color: "bg-teal-100 text-teal-800 border-teal-200" },
}

export function SecretaryMemosClient({ profile, loanMemos, leaveMemos, approvedMemos = [], regionalTransportMemos = [], regionalScope = false, viewerRole, isAdministrator = false }: Props) {
  const normalizedViewerRole = String(viewerRole || profile.role || "").toLowerCase().replace(/[\s-]+/g, "_")
  const isHrExecutiveViewer = ["hr", "hr_executive", "hr_executive_officer", "manager_hr", "director_hr", "hr_manager", "hr_director"].includes(normalizedViewerRole)
  const isAccountsViewer = ["accounts", "accounts_executive"].includes(normalizedViewerRole)
  const [tab, setTab] = useState<"loans" | "leave" | "approved" | "transport">("loans")
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState("all")
  const [leaveApprovalView, setLeaveApprovalView] = useState<"approved" | "not-approved">("not-approved")
  const [leaveMonthFilter, setLeaveMonthFilter] = useState("all")
  const [leaveLocationFilter, setLeaveLocationFilter] = useState("all")
  const [leavePage, setLeavePage] = useState(1)
  const [deptFilter, setDeptFilter] = useState("all")
  const [locationFilter, setLocationFilter] = useState("all")
  const [loanTypeFilter, setLoanTypeFilter] = useState("all")
  const [sortOrder, setSortOrder] = useState<"newest" | "oldest" | "name_asc" | "amount_desc">("newest")
  const [approvedMonthFilter, setApprovedMonthFilter] = useState("latest")
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [memoToCorrect, setMemoToCorrect] = useState<ApprovedMemo | null>(null)
  const [memoCorrectionText, setMemoCorrectionText] = useState("")
  const [memoCorrectionReason, setMemoCorrectionReason] = useState("")
  const [memoCorrectionError, setMemoCorrectionError] = useState("")
  const [isSavingCorrection, setIsSavingCorrection] = useState(false)
  const [loadingCorrectionId, setLoadingCorrectionId] = useState<string | null>(null)
  const router = useRouter()
  const { toast } = useToast()
  const [leaveMemoEditor, setLeaveMemoEditor] = useState<any | null>(null)
  const [leaveMemoEditorLoadingId, setLeaveMemoEditorLoadingId] = useState<string | null>(null)
  const [leaveMemoEditorSaving, setLeaveMemoEditorSaving] = useState(false)

  const fullName = `${profile.first_name} ${profile.last_name}`.trim().toUpperCase()
  const departmentName = Array.isArray(profile.departments) ? profile.departments[0]?.name : profile.departments?.name
  const initials = [profile.first_name[0], profile.last_name[0]].join("").toUpperCase()

  const downloadMemo = (memo: ApprovedMemo) => openLoanMemo(memo)

  const printMemo = (memo: ApprovedMemo) => openLoanMemo(memo, true)

  const openApprovedMemoCorrection = async (memo: ApprovedMemo) => {
    setLoadingCorrectionId(memo.id)
    setMemoCorrectionError("")
    try {
      const response = await fetch(`/api/loan/admin-correct-memo?loanId=${encodeURIComponent(memo.id)}`)
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not load this approved memo.")
      setMemoCorrectionText(String(result.memoContent || ""))
      setMemoCorrectionReason("")
      setMemoToCorrect({
        ...memo,
        memo_content: String(result.memoContent || ""),
        expected_memo_content: String(result.expectedContent || ""),
        original_memo_content: String(result.originalSignedContent || ""),
      })
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Could not load this approved memo.")
    } finally {
      setLoadingCorrectionId(null)
    }
  }

  const saveApprovedMemoCorrection = async () => {
    if (!memoToCorrect) return
    setIsSavingCorrection(true)
    setMemoCorrectionError("")
    try {
      const response = await fetch("/api/loan/admin-correct-memo", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          loanId: memoToCorrect.id,
          expectedContent: memoToCorrect.expected_memo_content || "",
          correctedContent: memoCorrectionText,
          reason: memoCorrectionReason,
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not save the approved memo correction.")
      setMemoToCorrect(null)
      setMemoCorrectionReason("")
    } catch (error) {
      setMemoCorrectionError(error instanceof Error ? error.message : "Could not save the approved memo correction.")
    } finally {
      setIsSavingCorrection(false)
    }
  }

  const openLeaveMemoCorrection = async (memo: LeaveMemo) => {
    if (!isAdministrator) return
    setLeaveMemoEditorLoadingId(memo.id)
    try {
      const response = await fetch(`/api/leave/admin-request?id=${encodeURIComponent(memo.id)}`, { cache: "no-store" })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || !result.request) throw new Error(result.error || "Could not load the approved memo.")
      setLeaveMemoEditor(result.request)
    } catch (error) {
      toast({ title: "Approved memo unavailable", description: error instanceof Error ? error.message : "Could not load this memo.", variant: "destructive" })
    } finally {
      setLeaveMemoEditorLoadingId(null)
    }
  }

  const saveLeaveMemoCorrection = async (draft: {
    subject: string
    body: string
    changeReason?: string
    through?: { title: string; organization: string; office: string }
    table?: { entitled_label: string; granted_days: number; start_date: string; end_date: string; remarks: string }
  }): Promise<boolean> => {
    if (!isAdministrator || !leaveMemoEditor) return false
    setLeaveMemoEditorSaving(true)
    try {
      const response = await fetch("/api/leave/admin-request", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: String(leaveMemoEditor.id),
          startDate: draft.table?.start_date || leaveMemoEditor.adjusted_start_date || leaveMemoEditor.preferred_start_date,
          endDate: draft.table?.end_date || leaveMemoEditor.adjusted_end_date || leaveMemoEditor.preferred_end_date,
          grantedDays: draft.table?.granted_days,
          memoSubject: draft.subject,
          memoBody: draft.body,
          changeReason: draft.changeReason,
          ...(draft.through ? { memoThrough: draft.through } : {}),
          ...(draft.table ? { table: draft.table } : {}),
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || !result.request) throw new Error(result.error || "Could not save the approved memo correction.")
      setLeaveMemoEditor(result.request)
      router.refresh()
      toast({
        title: result.auditWarning ? "Memo corrected with audit warning" : "Approved memo corrected",
        description: result.auditWarning || result.documentSyncWarning || "Future views and downloads of this memo now use the corrected details.",
        variant: result.auditWarning || result.documentSyncWarning ? "destructive" : "default",
      })
      return true
    } catch (error) {
      toast({ title: "Memo correction failed", description: error instanceof Error ? error.message : "Could not save this approved memo.", variant: "destructive" })
      return false
    } finally {
      setLeaveMemoEditorSaving(false)
    }
  }

  const exportRegionalTransportMemo = async (memo: RegionalTransportMemo, print = false) => {
    const reference = memo.memo_reference || memo.reference_number
    if (!reference) return
    const signedUrl = `/api/transport/memo/${memo.id}`
    if (print) {
      const win = window.open(signedUrl, "_blank", "noopener,noreferrer")
      if (win) win.addEventListener("load", () => win.print(), { once: true })
      return
    }
    const link = document.createElement("a")
    link.href = signedUrl
    link.download = `regional-transport-memo-${reference.replace(/[^a-z0-9_-]/gi, "_")}.pdf`
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  const openLoanMemo = async (memo: Pick<LoanMemo, "id" | "request_number">, print = false) => {
    const printWindow = print ? window.open("", "_blank") : null
    if (print && !printWindow) {
      window.alert("Allow pop-ups to print the memo.")
      return
    }
    if (printWindow) printWindow.opener = null
    setDownloadingId(memo.id)
    try {
      const linkRes = await fetch("/api/loan/memo-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: memo.id, disposition: print ? undefined : "attachment" }),
      })
      const linkData = await linkRes.json()
      if (!linkRes.ok) throw new Error(linkData.error || "Failed to generate loan memo link")
      const response = await fetch(linkData.path)
      if (!response.ok || !response.headers.get("content-type")?.includes("application/pdf")) {
        const error = await response.json().catch(() => ({}))
        throw new Error(error.error || "Unable to load the loan memo. Please try again.")
      }
      const pdfUrl = URL.createObjectURL(await response.blob())
      if (printWindow) {
        printWindow.addEventListener("load", () => {
          printWindow.focus()
          printWindow.print()
        }, { once: true })
        printWindow.location.href = pdfUrl
      } else {
        const link = document.createElement("a")
        link.href = pdfUrl
        link.download = `loan-memo-${memo.request_number}.pdf`
        document.body.appendChild(link)
        link.click()
        link.remove()
      }
      window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 60_000)
    } catch (err) {
      printWindow?.close()
      console.error("Loan memo download failed:", err)
      window.alert(err instanceof Error ? err.message : "Unable to download the loan memo.")
    } finally {
      setDownloadingId(null)
    }
  }

  const openLeaveMemo = async (memo: LeaveMemo, print = false) => {
    const access = getLeaveMemoAccessForConsole(memo)
    if (!access.canDownload) return
    const tokenQuery = memo.memo_token ? `?token=${encodeURIComponent(memo.memo_token)}` : ""
    setDownloadingId(memo.id)
    try {
      const response = await fetch(`/api/leave/planning/memo/${memo.id}${tokenQuery}`)
      const contentType = response.headers.get("content-type") || ""
      if (!response.ok || !contentType.includes("application/pdf")) {
        const message = await response.json().catch(() => ({}))
        throw new Error(message.error || "The memo is not available for download yet.")
      }

      const pdfUrl = URL.createObjectURL(await response.blob())
      if (print) {
        const win = window.open(pdfUrl, "_blank", "noopener,noreferrer")
        if (win) win.addEventListener("load", () => win.print(), { once: true })
      } else {
        const link = document.createElement("a")
        link.href = pdfUrl
        link.download = `${memo.leave_type || "leave"}-memo-${memo.id}.pdf`
        document.body.appendChild(link)
        link.click()
        link.remove()
      }
      window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 60_000)
    } catch (error) {
      console.error("Leave memo download failed:", error)
      window.alert(error instanceof Error ? error.message : "Unable to download the leave memo.")
    } finally {
      setDownloadingId(null)
    }
  }

  // Derive unique departments and locations from loan memos for filter dropdowns
  const uniqueDepts = useMemo(() => {
  const s = new Set<string>()
  loanMemos.forEach((m) => {
  const deptName = Array.isArray(m.user_profiles?.departments) ? m.user_profiles?.departments[0]?.name : m.user_profiles?.departments?.name
  if (deptName) s.add(deptName)
    })
    return Array.from(s).sort()
  }, [loanMemos])

  const uniqueLoanTypes = useMemo(() => Array.from(new Set(loanMemos.map((m) => m.loan_type_label).filter(Boolean))).sort(), [loanMemos])

  const uniqueLocations = useMemo(() => {
    const s = new Set<string>()
  loanMemos.forEach((m) => {
  const locName = Array.isArray(m.user_profiles?.geofence_locations) ? m.user_profiles?.geofence_locations[0]?.name : m.user_profiles?.geofence_locations?.name
  if (locName) s.add(locName)
    })
    return Array.from(s).sort()
  }, [loanMemos])

  const filteredLoanMemos = useMemo(() => {
    const q = search.toLowerCase()
    return loanMemos.filter((m) => {
      const matchesSearch = !q || (m.staff_full_name?.toLowerCase().includes(q) || m.request_number?.toLowerCase().includes(q))
      const matchesStatus = statusFilter === "all" || m.status === statusFilter
  const deptName = Array.isArray(m.user_profiles?.departments) ? m.user_profiles?.departments[0]?.name : m.user_profiles?.departments?.name
  const locationName = Array.isArray(m.user_profiles?.geofence_locations) ? m.user_profiles?.geofence_locations[0]?.name : m.user_profiles?.geofence_locations?.name
  const matchesDept = deptFilter === "all" || deptName === deptFilter
      const matchesLocation = locationFilter === "all" || locationName === locationFilter
      const matchesLoanType = loanTypeFilter === "all" || m.loan_type_label === loanTypeFilter
      return matchesSearch && matchesStatus && matchesDept && matchesLocation && matchesLoanType
    }).sort((a, b) => {
      if (sortOrder === "name_asc") return (a.staff_full_name || "").localeCompare(b.staff_full_name || "")
      if (sortOrder === "amount_desc") return (b.fixed_amount || b.requested_amount || 0) - (a.fixed_amount || a.requested_amount || 0)
      const dateDifference = new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      return sortOrder === "oldest" ? dateDifference : -dateDifference
    })
  }, [loanMemos, search, statusFilter, deptFilter, locationFilter, loanTypeFilter, sortOrder])

  const filteredApprovedMemos = useMemo(() => {
    const query = search.trim().toLowerCase()
    return approvedMemos.filter((memo) => {
      const matchesSearch = !query || [
        memo.staff_full_name,
        memo.staff_number,
        memo.staff_rank,
        memo.staff_department,
        memo.staff_location,
        memo.request_number,
        memo.loan_type_label,
        memo.status,
      ].some((value) => String(value || "").toLowerCase().includes(query))
      const matchesStatus = statusFilter === "all" || memo.status === statusFilter
      return matchesSearch && matchesStatus
    }).sort((a, b) => {
      if (sortOrder === "name_asc") return (a.staff_full_name || "").localeCompare(b.staff_full_name || "")
      if (sortOrder === "amount_desc") return (b.fixed_amount || 0) - (a.fixed_amount || 0)
      const dateDifference = new Date(a.md_approved_at).getTime() - new Date(b.md_approved_at).getTime()
      return sortOrder === "oldest" ? dateDifference : -dateDifference
    })
  }, [approvedMemos, search, statusFilter, sortOrder])

  const approvedMonthOptions = useMemo(() => {
    const months = new Map<string, string>()
    for (const memo of approvedMemos) {
      months.set(approvalMonthKey(memo.md_approved_at), approvalMonthLabel(memo.md_approved_at))
    }
    return Array.from(months.entries())
      .sort(([first], [second]) => second.localeCompare(first))
      .map(([key, label]) => ({ key, label }))
  }, [approvedMemos])

  const activeApprovalMonth = approvedMonthFilter === "latest"
    ? approvedMonthOptions[0]?.key
    : approvedMonthFilter

  const monthFilteredApprovedMemos = useMemo(
    () => filteredApprovedMemos.filter((memo) => approvalMonthKey(memo.md_approved_at) === activeApprovalMonth),
    [filteredApprovedMemos, activeApprovalMonth],
  )

  const approvedMemosByMonth = useMemo(() => {
    if (!activeApprovalMonth || monthFilteredApprovedMemos.length === 0) return []
    return [{
      key: activeApprovalMonth,
      label: approvedMonthOptions.find((month) => month.key === activeApprovalMonth)?.label || "Date unavailable",
      memos: monthFilteredApprovedMemos,
    }]
  }, [activeApprovalMonth, approvedMonthOptions, monthFilteredApprovedMemos])

  const approvedLeaveMemos = useMemo(
    () => leaveMemos.filter((memo) => getLeaveMemoAccessForConsole(memo).canDownload),
    [leaveMemos],
  )
  const notApprovedLeaveMemos = useMemo(
    () => leaveMemos.filter((memo) => !getLeaveMemoAccessForConsole(memo).canDownload),
    [leaveMemos],
  )
  const leaveMonthOptions = useMemo(() => {
    const months = Array.from(new Set(leaveMemos.map((memo) => leaveStartMonthKey(memo.start_date)).filter(Boolean)))
    return months.sort((left, right) => right.localeCompare(left)).map((key) => ({ key, label: leaveStartMonthLabel(key) }))
  }, [leaveMemos])
  const leaveLocationOptions = useMemo(() => Array.from(new Set(leaveMemos.map(getLeaveMemoLocation).filter(Boolean))).sort(), [leaveMemos])

  const filteredLeaveMemos = useMemo(() => {
    const q = search.trim().toLowerCase()
    const source = leaveApprovalView === "approved" ? approvedLeaveMemos : notApprovedLeaveMemos
    return source.filter((memo) => {
      const name = `${memo.user_profiles?.first_name || ""} ${memo.user_profiles?.last_name || ""}`.toLowerCase()
      const employeeId = String(memo.user_profiles?.employee_id || "").toLowerCase()
      const leaveType = String(memo.leave_type || "").replace(/_/g, " ").toLowerCase()
      const reference = String(memo.memo_reference || memo.reference_number || "").toLowerCase()
      const correctionNote = String(memo.hr_approval_note || "").toLowerCase()
      const location = getLeaveMemoLocation(memo)
      const matchesSearch = !q || name.includes(q) || employeeId.includes(q) || leaveType.includes(q) || reference.includes(q) || correctionNote.includes(q)
      const matchesStatus = statusFilter === "all" || memo.status === statusFilter
      const matchesLocation = leaveLocationFilter === "all" || location === leaveLocationFilter
      const matchesMonth = leaveMonthFilter === "all" || leaveStartMonthKey(memo.start_date) === leaveMonthFilter
      return matchesSearch && matchesStatus && matchesLocation && matchesMonth
    })
  }, [approvedLeaveMemos, leaveApprovalView, leaveLocationFilter, leaveMonthFilter, notApprovedLeaveMemos, search, statusFilter])

  const leaveMemoPageSize = 50
  const leavePageCount = Math.max(1, Math.ceil(filteredLeaveMemos.length / leaveMemoPageSize))
  const currentLeavePage = Math.min(leavePage, leavePageCount)
  const paginatedLeaveMemos = useMemo(
    () => filteredLeaveMemos.slice((currentLeavePage - 1) * leaveMemoPageSize, currentLeavePage * leaveMemoPageSize),
    [currentLeavePage, filteredLeaveMemos],
  )

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Secretary Header */}
      <div className="bg-gradient-to-br from-teal-900 via-slate-800 to-teal-900 text-white">
        <div className="max-w-5xl mx-auto px-6 py-8">
          <div className="flex items-start justify-between gap-6 flex-wrap">
            <div className="flex items-center gap-5">
              <div className="relative">
                <Avatar className="h-14 w-14 ring-4 ring-teal-400/50 shadow-xl">
                  <AvatarImage src={profile.profile_image_url || ""} />
                  <AvatarFallback className="bg-teal-500 text-white text-lg font-black">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="absolute -bottom-1 -right-1 bg-teal-400 rounded-full p-1">
                  <Star className="h-3 w-3 text-teal-900 fill-teal-900" />
                </div>
              </div>
              <div>
                <div className="text-xs font-semibold tracking-[0.15em] uppercase text-teal-400 mb-1">
                  {isHrExecutiveViewer ? "HR Executive" : isAccountsViewer ? "Accounts" : regionalScope ? "Regional HR Leave Office" : "Secretary"}
                </div>
                <h1 className="text-xl font-bold tracking-tight">{fullName}</h1>
                <p className="text-slate-400 text-sm mt-0.5">
                  {isHrExecutiveViewer
  ? "Approved memos you signed — print or download anytime"
  : isAccountsViewer ? "Approved staff memos — print or download anytime"
  : regionalScope ? "Linked locations and regions" : (departmentName || "QCC Head Office")} &mdash; Memo Review Console
                </p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <div className="text-center rounded-xl bg-white/10 border border-white/10 px-4 py-3">
                <div className="text-2xl font-black text-teal-300 tabular-nums">{loanMemos.length}</div>
                <div className="text-xs text-slate-400 mt-0.5 font-medium">Loan Memos</div>
              </div>
              <div className="text-center rounded-xl bg-white/10 border border-white/10 px-4 py-3">
                <div className="text-2xl font-black text-teal-300 tabular-nums">{leaveMemos.length}</div>
                <div className="text-xs text-slate-400 mt-0.5 font-medium">Leave Memos</div>
              </div>
              <div className="text-center rounded-xl bg-white/10 border border-white/10 px-4 py-3">
                <div className="text-2xl font-black text-emerald-300 tabular-nums">{approvedMemos.length}</div>
                <div className="text-xs text-slate-400 mt-0.5 font-medium">MD Approved</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-6 py-6 space-y-5">
        {/* Tabs + Search */}
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
            <button
              onClick={() => { setTab("loans"); setStatusFilter("all"); setDeptFilter("all"); setLocationFilter("all"); setLoanTypeFilter("all"); setSortOrder("newest") }}
              className={cn(
                "flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all",
                tab === "loans"
                  ? "bg-teal-700 text-white shadow-sm"
                  : "text-slate-600 hover:bg-slate-50",
              )}
            >
              <Banknote className="h-4 w-4" />
              Loan Memos
              <span className={cn("text-xs rounded-full px-2 py-0.5 tabular-nums",
                tab === "loans" ? "bg-white/20" : "bg-teal-100 text-teal-700")}>
                {loanMemos.length}
              </span>
            </button>
            <button
              onClick={() => { setTab("leave"); setStatusFilter("all"); setLeavePage(1) }}
              className={cn(
                "flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all",
                tab === "leave"
                  ? "bg-teal-700 text-white shadow-sm"
                  : "text-slate-600 hover:bg-slate-50",
              )}
            >
              <Calendar className="h-4 w-4" />
              Leave Memos
              <span className={cn("text-xs rounded-full px-2 py-0.5 tabular-nums",
                tab === "leave" ? "bg-white/20" : "bg-teal-100 text-teal-700")}>
                {leaveMemos.length}
              </span>
            </button>
            <button
              onClick={() => { setTab("approved"); setStatusFilter("all") }}
              className={cn(
                "flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all",
                tab === "approved"
                  ? "bg-emerald-700 text-white shadow-sm"
                  : "text-slate-600 hover:bg-slate-50",
              )}
            >
              <CheckCircle2 className="h-4 w-4" />
              MD Approved
              <span className={cn("text-xs rounded-full px-2 py-0.5 tabular-nums",
                tab === "approved" ? "bg-white/20" : "bg-emerald-100 text-emerald-700")}>
                {approvedMemos.length}
              </span>
            </button>
            {(regionalTransportMemos.length > 0 || isHrExecutiveViewer || ["hr_records", "hr_records_officer", "hr_records_manager", "regional_hr", "regional_secretary", "regional_manager"].includes(profile.role.toLowerCase().replace(/[\s-]+/g, "_"))) && (
              <button onClick={() => { setTab("transport"); setStatusFilter("all") }} className={cn("flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all", tab === "transport" ? "bg-amber-600 text-white shadow-sm" : "text-slate-600 hover:bg-slate-50")}>
                <Bus className="h-4 w-4" /> Transport Memos <span className={cn("text-xs rounded-full px-2 py-0.5", tab === "transport" ? "bg-white/20" : "bg-amber-100 text-amber-700")}>{regionalTransportMemos.length}</span>
              </button>
            )}
          </div>

          {tab === "approved" && (
            <div className="flex flex-col gap-1">
              <label htmlFor="approved-month-filter" className="sr-only">Filter MD-approved memos by month</label>
              <select
                id="approved-month-filter"
                value={activeApprovalMonth || ""}
                onChange={(event) => setApprovedMonthFilter(event.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-300"
              >
                {approvedMonthOptions.map((month, index) => (
                  <option key={month.key} value={month.key}>{month.label}{index === 0 ? " (Latest)" : ""}</option>
                ))}
                {approvedMonthOptions.length === 0 && <option value="">No approved months</option>}
              </select>
            </div>
          )}

          <div className="flex-1 relative min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <Input
              placeholder={tab === "loans" ? "Search staff name or reference..." : "Search staff name or leave type..."}
              value={search}
              onChange={(e) => { setSearch(e.target.value); setLeavePage(1) }}
              className="pl-9 bg-white border-slate-200"
            />
          </div>

          {/* Department filter — only for loan tab */}
          {tab === "loans" && uniqueDepts.length > 0 && (
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-teal-300"
            >
              <option value="all">All Departments</option>
              {uniqueDepts.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          )}

          {/* Location filter — only for loan tab */}
          {tab === "loans" && uniqueLocations.length > 0 && (
            <select
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-teal-300"
            >
              <option value="all">All Locations</option>
              {uniqueLocations.map((l) => (
                <option key={l} value={l}>{l}</option>
              ))}
            </select>
          )}

          {/* Loan type filter */}
          {tab === "loans" && uniqueLoanTypes.length > 0 && (
            <select
              value={loanTypeFilter}
              onChange={(e) => setLoanTypeFilter(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-teal-300"
            >
              <option value="all">All Loan Types</option>
              {uniqueLoanTypes.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          )}

          {/* Status filter */}
          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setLeavePage(1) }}
            className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-teal-300"
          >
            <option value="all">All Statuses</option>
            {tab === "loans" ? (
              <>
                <option value="awaiting_director_hr">HR Exec Approved (Pending MD)</option>
                <option value="approved_director">MD Approved</option>
                <option value="archived">Archived (MD Approved)</option>
                <option value="staff_receiving_funds">Funds Disbursed</option>
                <option value="partially_recovered">Partially Recovered</option>
                <option value="fully_recovered">Fully Recovered</option>
              </>
            ) : (
              <>
                <option value="approved">Approved</option>
                <option value="hr_approved">HR Approved</option>
                <option value="hod_approved">HOD Approved</option>
              </>
            )}
          </select>

          {tab === "loans" && (
            <select
              aria-label="Sort loan records"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as typeof sortOrder)}
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-teal-300"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="name_asc">Staff name A–Z</option>
              <option value="amount_desc">Amount highest first</option>
            </select>
          )}
        </div>

        {/* Loan Memos Table */}
        {tab === "loans" && (
          <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-700">
                {filteredLoanMemos.length} loan memo{filteredLoanMemos.length !== 1 ? "s" : ""}
              </span>
              <span className="text-xs text-slate-400">Read-only view</span>
            </div>
            {filteredLoanMemos.length === 0 ? (
              <div className="py-16 text-center text-slate-400">
                <FileText className="h-10 w-10 mx-auto mb-3 text-slate-200" />
                <p className="text-sm font-medium">No loan memos match your search.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredLoanMemos.map((memo) => {
                  const staffName = (memo.staff_full_name || `${memo.user_profiles?.first_name ?? ""} ${memo.user_profiles?.last_name ?? ""}`.trim()).toUpperCase()
                  const initials2 = staffName.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase()
  const statusInfo = LOAN_STATUS_MAP[memo.status] || { label: memo.status, color: "bg-slate-100 text-slate-600 border-slate-200" }
  const isMdApproved = memo.status !== "awaiting_director_hr" && Boolean(memo.md_approved_at)
  const amount = memo.fixed_amount || memo.requested_amount
                  return (
                    <div key={memo.id} className="flex items-center gap-4 px-5 py-4 hover:bg-slate-50 transition-colors">
                      <Avatar className="h-9 w-9 flex-shrink-0">
                        <AvatarImage src={memo.user_profiles?.profile_image_url || ""} />
                        <AvatarFallback className="bg-teal-100 text-teal-700 text-xs font-bold">{initials2}</AvatarFallback>
                      </Avatar>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-slate-900 truncate">{staffName}</span>
                          {memo.staff_number && <span className="text-xs text-slate-400 font-mono">#{memo.staff_number}</span>}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5 flex-wrap text-xs text-slate-500">
                          <span>{memo.loan_type_label}</span>
                          <span className="text-slate-300">·</span>
                          <span className="font-mono">{memo.request_number}</span>
                          <span className="text-slate-300">·</span>
                          <span>{fmtDate(memo.created_at)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 flex-shrink-0">
                        <span className="font-bold text-sm text-slate-900 tabular-nums">{fmtAmt(amount)}</span>
                        <Badge className={cn("text-xs border font-medium", statusInfo.color)}>
                          {statusInfo.label}
                        </Badge>
                        {isMdApproved && (
                          <Badge className="text-xs border bg-amber-100 text-amber-800 border-amber-200 font-medium">
                            MD Approved
                          </Badge>
                        )}
                        <button
                          onClick={() => void openLoanMemo(memo)}
                          disabled={downloadingId === memo.id || !isMdApproved}
                          title={memo.md_approved_at || memo.md_approved_by_name ? "Download MD-approved loan memo PDF" : "Unavailable until the Managing Director approves this loan"}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                        >
                          {downloadingId === memo.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                          Download
                        </button>
                        <button
                          onClick={() => void openLoanMemo(memo, true)}
                          disabled={downloadingId === memo.id || !isMdApproved}
                          title={memo.md_approved_at || memo.md_approved_by_name ? "Print MD-approved loan memo" : "Unavailable until the Managing Director approves this loan"}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors disabled:opacity-50"
                        >
                          <Printer className="h-3.5 w-3.5" />
                          Print
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Leave Memos Table */}
        {tab === "leave" && (
          <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="flex flex-col gap-4 border-b border-slate-100 bg-slate-50/70 px-4 py-4 sm:px-5 lg:flex-row lg:items-end lg:justify-between">
              <div className="flex flex-col gap-2">
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500">Memo approval status</p>
                <div className="inline-flex w-fit rounded-xl border border-slate-200 bg-white p-1 shadow-sm" role="group" aria-label="Filter leave memos by approval status">
                  <button
                    type="button"
                    aria-pressed={leaveApprovalView === "not-approved"}
                    onClick={() => { setLeaveApprovalView("not-approved"); setStatusFilter("all"); setLeavePage(1) }}
                    className={cn("flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors", leaveApprovalView === "not-approved" ? "bg-teal-800 text-white shadow-sm" : "text-slate-600 hover:bg-slate-50")}
                  >
                    Not approved
                    <span className={cn("rounded-full px-2 py-0.5 text-xs tabular-nums", leaveApprovalView === "not-approved" ? "bg-white/20 text-white" : "bg-amber-100 text-amber-800")}>{notApprovedLeaveMemos.length}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={leaveApprovalView === "approved"}
                    onClick={() => { setLeaveApprovalView("approved"); setStatusFilter("all"); setLeavePage(1) }}
                    className={cn("flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors", leaveApprovalView === "approved" ? "bg-emerald-700 text-white shadow-sm" : "text-slate-600 hover:bg-slate-50")}
                  >
                    Approved
                    <span className={cn("rounded-full px-2 py-0.5 text-xs tabular-nums", leaveApprovalView === "approved" ? "bg-white/20 text-white" : "bg-emerald-100 text-emerald-800")}>{approvedLeaveMemos.length}</span>
                  </button>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:min-w-[360px]">
                <div className="flex flex-col gap-1">
                  <label htmlFor="leave-memos-month-filter" className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Leave month</label>
                  <select
                    id="leave-memos-month-filter"
                    aria-label="Filter leave memos by leave start month"
                    value={leaveMonthFilter}
                    onChange={(event) => { setLeaveMonthFilter(event.target.value); setLeavePage(1) }}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-300"
                  >
                    <option value="all">All months</option>
                    {leaveMonthOptions.map((month) => <option key={month.key} value={month.key}>{month.label}</option>)}
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="leave-memos-location-filter" className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">District / location</label>
                  <select
                    id="leave-memos-location-filter"
                    aria-label="Filter leave memos by staff district or location"
                    value={leaveLocationFilter}
                    onChange={(event) => { setLeaveLocationFilter(event.target.value); setLeavePage(1) }}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-300"
                  >
                    <option value="all">All locations</option>
                    {leaveLocationOptions.map((location) => <option key={location} value={location}>{location}</option>)}
                  </select>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <span className="text-sm font-semibold text-slate-700">
                {filteredLeaveMemos.length} {leaveApprovalView === "approved" ? "approved" : "not approved"} leave memo{filteredLeaveMemos.length !== 1 ? "s" : ""}
              </span>
              <span className="text-xs text-slate-400">Read-only view</span>
            </div>
            {filteredLeaveMemos.length === 0 ? (
              <div className="py-16 text-center text-slate-400">
                <Calendar className="h-10 w-10 mx-auto mb-3 text-slate-200" />
                <p className="text-sm font-medium">
                  {leaveApprovalView === "approved" ? "No approved leave memos match these filters." : "No leave memos awaiting approval or correction match these filters."}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {paginatedLeaveMemos.map((memo) => {
                  const name = `${memo.user_profiles?.first_name ?? ""} ${memo.user_profiles?.last_name ?? ""}`.trim().toUpperCase()
                  const initials2 = name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase()
                  const isReturnedByHrExecutive = memo.status === "hr_rejected" || memo.workflow_stage === "hr_leave_office_correction"
                  const statusInfo = isReturnedByHrExecutive
                    ? { label: "Returned to HR Leave Office", color: "bg-amber-100 text-amber-800 border-amber-200" }
                    : memo.workflow_stage === "md_approval_pending"
                      ? { label: "Waiting for MD Approval", color: "bg-amber-100 text-amber-800 border-amber-200" }
                      : memo.workflow_stage === "md_approved"
                        ? { label: "MD Approved", color: "bg-emerald-100 text-emerald-800 border-emerald-200" }
                        : LEAVE_STATUS_MAP[memo.status] || { label: String(memo.status || "Unknown status").replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()), color: "bg-slate-100 text-slate-600 border-slate-200" }
                  const memoAccess = getLeaveMemoAccessForConsole(memo)
                  const locationName = getLeaveMemoLocation(memo)
                  return (
                    <div key={memo.id} className="flex items-center gap-4 px-5 py-4 hover:bg-slate-50 transition-colors">
                      <Avatar className="h-9 w-9 flex-shrink-0">
                        <AvatarImage src={memo.user_profiles?.profile_image_url || ""} />
                        <AvatarFallback className="bg-teal-100 text-teal-700 text-xs font-bold">{initials2}</AvatarFallback>
                      </Avatar>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-slate-900 truncate">{name}</span>
                          {memo.user_profiles?.employee_id && (
                            <span className="text-xs text-slate-400 font-mono">#{memo.user_profiles.employee_id}</span>
                          )}
                          {memo.user_profiles?.departments?.name && (
                            <span className="text-xs text-slate-400">{memo.user_profiles.departments.name}</span>
                          )}
                          {locationName && (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">{locationName}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5 flex-wrap text-xs text-slate-500">
                          <span className="capitalize">{memo.leave_type?.replace(/_/g, " ")}</span>
                          <span className="text-slate-300">·</span>
                          <span>{fmtDate(memo.start_date)} &rarr; {fmtDate(memo.end_date)}</span>
                          <span className="text-slate-300">·</span>
                          <span className="font-semibold text-slate-700">{leaveDays(memo.start_date, memo.end_date, memo.granted_days)}</span>
                        </div>
                        {(memo.status === "hr_rejected" || memo.workflow_stage === "hr_leave_office_correction") && memo.hr_approval_note && (
                          <p className="mt-1 line-clamp-2 text-xs text-amber-800">Correction requested: {memo.hr_approval_note}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-3 flex-shrink-0">
                        <div className="text-right text-xs text-slate-500">
                          <div>{memo.hr_approved_at ? "HR Approved" : "Requested"}</div>
                          <div className="font-medium text-slate-700">{fmtDate(memo.hr_approved_at || memo.created_at)}</div>
                        </div>
                          <Badge className={cn("text-xs border font-medium", statusInfo.color)}>
                            {statusInfo.label}
                          </Badge>
                          {isAdministrator && ["approved", "hr_approved", "regional_manager_approved"].includes(String(memo.status || "").toLowerCase()) && (
                            <button
                              type="button"
                              onClick={() => void openLeaveMemoCorrection(memo)}
                              disabled={leaveMemoEditorLoadingId === memo.id}
                              className="flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-60"
                              title="Correct this approved leave memo (audited)"
                            >
                              {leaveMemoEditorLoadingId === memo.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pencil className="h-3.5 w-3.5" />}
                              Correct memo
                            </button>
                          )}
                          {memoAccess.canDownload ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void openLeaveMemo(memo)}
                                disabled={downloadingId === memo.id}
                                className="flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
                                title="Download approved leave memo PDF"
                              >
                                {downloadingId === memo.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                                Download
                              </button>
                              <button
                                type="button"
                                onClick={() => void openLeaveMemo(memo, true)}
                                disabled={downloadingId === memo.id}
                                className="flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-200 disabled:opacity-60"
                                title="Print approved leave memo"
                              >
                                <Printer className="h-3.5 w-3.5" />
                                Print
                              </button>
                            </>
                          ) : (
                            <div role="status" className="flex max-w-xs items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900" title={memoAccess.reason || undefined}>
                              <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span>{memoAccess.reason}</span>
                            </div>
                          )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            {filteredLeaveMemos.length > 0 && (
              <div className="flex flex-col gap-3 border-t border-slate-100 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-slate-500">
                  Showing {(currentLeavePage - 1) * leaveMemoPageSize + 1}–{Math.min(currentLeavePage * leaveMemoPageSize, filteredLeaveMemos.length)} of {filteredLeaveMemos.length} leave memos
                </p>
                <div className="flex items-center gap-2" role="group" aria-label="Leave memo pages">
                  <button
                    type="button"
                    disabled={currentLeavePage <= 1}
                    onClick={() => setLeavePage((page) => Math.max(1, page - 1))}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <span className="min-w-20 text-center text-xs font-medium text-slate-600">Page {currentLeavePage} of {leavePageCount}</span>
                  <button
                    type="button"
                    disabled={currentLeavePage >= leavePageCount}
                    onClick={() => setLeavePage((page) => Math.min(leavePageCount, page + 1))}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* MD Approved Memos Tab */}
        {tab === "approved" && (
          <>
            {monthFilteredApprovedMemos.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
                <div className="py-16 text-center text-slate-400">
                  <CheckCircle2 className="h-10 w-10 mx-auto mb-3 text-slate-200" />
                  <p className="text-sm font-medium">{approvedMemos.length ? "No MD approved memos for this month match your search or status filter." : "No MD approved memos yet."}</p>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-700">
                    {monthFilteredApprovedMemos.length} of {approvedMemos.length} MD approved memo{approvedMemos.length !== 1 ? "s" : ""} · {approvedMemosByMonth[0]?.label || "selected month"}
                  </span>
                  <span className="text-xs text-slate-400">MD signed off</span>
                </div>
                <div className="flex flex-col gap-4 p-4">
                  {approvedMemosByMonth.map((monthGroup, monthIndex) => (
                    <details key={monthGroup.key} open={monthIndex === 0} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 bg-slate-50 px-4 py-3 font-semibold text-slate-800 marker:hidden">
                        <span>{monthGroup.label}</span>
                        <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold tabular-nums text-emerald-800">
                          {monthGroup.memos.length} memo{monthGroup.memos.length === 1 ? "" : "s"}
                        </span>
                      </summary>
                      <div className="divide-y divide-slate-100">
                        {monthGroup.memos.map((memo) => {
                    const staffName = (memo.staff_full_name || "Unknown Staff").toUpperCase()
                    const staffId = memo.staff_number || "—"
                    const memoType = memo.type === "loan" ? "Loan" : "Leave"
                    const typeLabel = memo.loan_type_label || memo.leave_type || memoType
                    const initials2 = staffName.split(" ").map((p: string) => p[0]).join("").toUpperCase().slice(0, 2)
                    return (
                      <div
                        key={memo.id}
                        className="flex items-center gap-4 px-5 py-4 hover:bg-slate-50 transition-colors"
                      >
                        <div className="h-9 w-9 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold text-xs flex-shrink-0">
                          {initials2}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-sm text-slate-900 truncate">{staffName}</span>
                            <span className="text-xs text-slate-400 font-mono">#{staffId}</span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                            <span className="capitalize font-medium text-slate-700">{typeLabel}</span>
                            {memo.type === "loan" && memo.fixed_amount && <span className="text-emerald-700 font-semibold">{fmtAmt(memo.fixed_amount)}</span>}
                            {memo.type === "leave" && memo.start_date && memo.end_date && (
                              <span>{fmtDate(memo.start_date)} &rarr; {fmtDate(memo.end_date)} · {leaveDays(memo.start_date, memo.end_date, memo.granted_days)} days</span>
                            )}
                            <span>MD: {memo.md_approved_by_name || "MD"} · {fmtDate(memo.md_approved_at)}</span>
                          </div>
                          {memo.type === "loan" && (
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                              {memo.staff_rank && <span><span className="font-medium text-slate-600">Rank:</span> {memo.staff_rank}</span>}
                              {memo.staff_department && <span><span className="font-medium text-slate-600">Department:</span> {memo.staff_department}</span>}
                              {memo.staff_location && <span><span className="font-medium text-slate-600">Location:</span> {memo.staff_location}</span>}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <Badge className="text-xs border bg-emerald-100 text-emerald-800 border-emerald-200 font-medium">
                            MD Approved
                          </Badge>
                          {isAdministrator && memo.type === "loan" && (
                            <button
                              type="button"
                              onClick={() => void openApprovedMemoCorrection(memo)}
                              disabled={loadingCorrectionId === memo.id}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-50"
                            >
                              {loadingCorrectionId === memo.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                              {loadingCorrectionId === memo.id ? "Loading memo…" : "Correct memo"}
                            </button>
                          )}
                          <button
                            onClick={() => downloadMemo(memo)}
                            disabled={downloadingId === memo.id}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors disabled:opacity-50"
                          >
                            {downloadingId === memo.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Download className="h-4 w-4" />
                            )}
                            Download
                          </button>
                          <button
                            onClick={() => printMemo(memo)}
                            disabled={downloadingId === memo.id}
                            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-semibold transition-colors disabled:opacity-50"
                          >
                            <Printer className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    )
                        })}
                      </div>
                    </details>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {isAdministrator && leaveMemoEditor && (
          <QccMemoPreviewModal
            open
            onClose={() => setLeaveMemoEditor(null)}
            req={leaveMemoEditor}
            signerName={leaveMemoEditor.hr_approver_name || "HR Executive"}
            signerPosition="HUMAN RESOURCE MANAGER"
            signatureDataUrl={leaveMemoEditor.hr_signature_data_url || leaveMemoEditor.hr_signature_image_url || null}
            signatureText={leaveMemoEditor.hr_signature_text || null}
            storedSignatureDataUrl={leaveMemoEditor.hr_signature_data_url || leaveMemoEditor.hr_signature_image_url || null}
            memoSubject={leaveMemoEditor.memo_draft_subject || leaveMemoEditor.memo_subject || ""}
            memoBody={leaveMemoEditor.memo_draft_body || leaveMemoEditor.memo_body || ""}
            memoCc={leaveMemoEditor.memo_draft_cc || ""}
            memoThrough={leaveMemoEditor.adjustment_breakdown?.memo_through || null}
            previewDescription="Administrator correction: saving updates the approved memo for future views and downloads. Previously downloaded copies remain unchanged, and every change is audited."
            permanentCcRecipients={[...DEFAULT_PERMANENT_LEAVE_MEMO_CC]}
            canEditDraft
            canEditThrough
            editReasonRequired
            editButtonLabel="Edit approved memo"
            saveButtonLabel="Save correction"
            draftSaving={leaveMemoEditorSaving}
            onSaveDraft={saveLeaveMemoCorrection}
          />
        )}

        {isAdministrator && memoToCorrect && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="approved-memo-correction-title">
            <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
              <div className="border-b border-slate-200 px-6 py-4">
                <p className="text-xs font-bold uppercase tracking-wider text-amber-700">Administrator correction</p>
                <h2 id="approved-memo-correction-title" className="mt-1 text-lg font-bold text-slate-900">Correct approved loan memo wording</h2>
                <p className="mt-1 text-sm text-slate-500">{memoToCorrect.request_number} · {memoToCorrect.staff_full_name || "Staff member"}</p>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
                  {memoToCorrect.staff_number && <span>Staff No: {memoToCorrect.staff_number}</span>}
                  {memoToCorrect.staff_rank && <span>Rank: {memoToCorrect.staff_rank}</span>}
                  {memoToCorrect.staff_department && <span>Department: {memoToCorrect.staff_department}</span>}
                  {memoToCorrect.staff_location && <span>Location: {memoToCorrect.staff_location}</span>}
                </div>
              </div>
              <div className="space-y-4 overflow-y-auto p-6">
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                  This changes the memo content used for future copies and downloads. The original signed memo, HR signatures, MD approval stamp, and approval record are preserved. The correction reason and before/after text are audited.
                </div>
                <label className="block space-y-2">
                  <span className="text-sm font-semibold text-slate-800">Corrected memo content</span>
                  <span className="block text-xs text-slate-500">This is exactly what the printed memo shows. Staff name and rank, THRO line, RE: subject, body, signatory and cc list can be corrected. The reference number, date, signatures and MD stamp are controlled by the system.</span>
                  <textarea
                    value={memoCorrectionText}
                    onChange={(event) => setMemoCorrectionText(event.target.value)}
                    rows={18}
                    className="w-full resize-y rounded-xl border border-slate-300 bg-white p-4 font-serif text-sm leading-6 text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
                    aria-label="Corrected approved memo content"
                  />
                </label>
                <label className="block space-y-2">
                  <span className="text-sm font-semibold text-slate-800">Reason for correction (required)</span>
                  <textarea
                    value={memoCorrectionReason}
                    onChange={(event) => setMemoCorrectionReason(event.target.value)}
                    rows={3}
                    maxLength={1000}
                    placeholder="Describe the wording error being corrected and why."
                    className="w-full resize-y rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
                    aria-label="Reason for approved memo correction"
                  />
                </label>
                {memoCorrectionError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-700">{memoCorrectionError}</p>}
              </div>
              <div className="flex flex-col-reverse gap-2 border-t border-slate-200 bg-slate-50 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-slate-500">Only the approved memo wording changes. Approval status and signatures remain unchanged.</p>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setMemoToCorrect(null)} disabled={isSavingCorrection} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50">Cancel</button>
                  <button type="button" onClick={() => void saveApprovedMemoCorrection()} disabled={isSavingCorrection || memoCorrectionText.trim().length < 20 || memoCorrectionReason.trim().length < 5} className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50">{isSavingCorrection ? "Saving correction…" : "Save audited correction"}</button>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === "transport" && (
          <div className="rounded-2xl border border-amber-200 bg-white shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 border-b border-amber-100 flex items-center justify-between"><span className="text-sm font-semibold text-slate-700">{regionalTransportMemos.length} regional transport memo{regionalTransportMemos.length !== 1 ? "s" : ""}</span><span className="text-xs text-slate-400">Approved HR Executive memos</span></div>
            <div className="divide-y divide-slate-100">
              {regionalTransportMemos.map((memo) => (
                <div key={memo.id} className="flex items-center gap-4 px-5 py-4 hover:bg-amber-50/40">
                  <div className="h-10 w-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0"><Bus className="h-5 w-5" /></div>
                  <div className="flex-1 min-w-0"><div className="font-semibold text-sm text-slate-900 truncate">{memo.memo_subject || memo.purpose}</div><div className="text-xs text-slate-500 mt-1">{memo.memo_reference || memo.reference_number || "No reference"} · {memo.origin} → {memo.destination} · {fmtDate(memo.event_date)}</div></div>
                  <Badge className={cn("text-xs border", memo.status === "approved" || memo.workflow_stage === "hr_records_review" ? "bg-emerald-100 text-emerald-800 border-emerald-200" : "bg-amber-100 text-amber-800 border-amber-200")}>{memo.status === "approved" || memo.workflow_stage === "hr_records_review" ? "Approved" : "Pending"}</Badge>
                </div>
              ))}
            </div>
          </div>
        )}

      </div>
    </div>
  )
}
