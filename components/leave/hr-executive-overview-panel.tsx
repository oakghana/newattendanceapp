'use client'

import { useMemo, useState } from 'react'
import useSWR from 'swr'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Loader2, AlertCircle, CheckCircle2, Clock, FileText, TrendingUp, ArrowUpRight, RefreshCw } from 'lucide-react'
import { RequestDetailsModal } from './request-details-modal'
import { HodPendingSummary } from './hod-pending-summary'
import { fetchAllLeaveRequests } from '@/lib/fetch-all-leave-requests'

interface Stats {
  hrOfficePending: number
  hrExecutivePending: number
  hrRecordsPending: number
  approvedLeave: number
  paymentAdvicePending: number
  paymentAdviceApproved: number
  hodPending: number
}

interface WorkflowRequest {
  id: string
  user_id?: string | null
  leave_type_key?: string | null
  preferred_start_date?: string | null
  preferred_end_date?: string | null
  adjusted_start_date?: string | null
  adjusted_end_date?: string | null
  requested_days?: number | null
  adjusted_days?: number | null
  status?: string | null
  workflow_route?: string | null
  workflow_stage?: string | null
  created_at?: string | null
  submitted_at?: string | null
  hr_approver_name?: string | null
  hr_office_reviewer_name?: string | null
  hod_reviewer_name?: string | null
  user_profiles?: {
    full_name?: string | null
    first_name?: string | null
    last_name?: string | null
    employee_id?: string | null
    department_name?: string | null
  } | null
}

interface OverviewData {
  stats: Stats
  requests: WorkflowRequest[]
}

const EMPTY_WORKFLOW_REQUESTS: WorkflowRequest[] = []

type WorkflowStageKey = "hr-office" | "hr-executive" | "hr-records" | "hod" | "md" | "completed" | "rejected" | "other"
type StageFilter = "all" | WorkflowStageKey

function getWorkflowStage(request: WorkflowRequest): { key: WorkflowStageKey; label: string; owner: string } {
  const status = String(request?.status || "").toLowerCase().replace(/[\s-]+/g, "_")
  const workflowStage = String(request?.workflow_stage || "").toLowerCase().replace(/[\s-]+/g, "_")

  if (status === "md_approval_pending" || workflowStage === "md_approval_pending") {
    return { key: "md", label: "Managing Director", owner: "Managing Director" }
  }
  if (status === "hr_office_forwarded" || workflowStage === "hr_executive_review") {
    return { key: "hr-executive", label: "HR Executive", owner: request?.hr_approver_name || "Unassigned HR approver" }
  }
  if (["hr_approved", "pending_hr_records_reference"].includes(status) || workflowStage.includes("hr_records")) {
    return { key: "hr-records", label: "HR Records", owner: "HR Records Office" }
  }
  if (["hod_approved", "manager_confirmed", "pending_hr_leave_processing", "hr_office_reviewed"].includes(status) || workflowStage.includes("hr_leave_office")) {
    const officeOwner = request?.hr_office_reviewer_name || (status === "hod_approved" || status === "manager_confirmed" ? "Awaiting HR Leave Office forwarding" : "HR Leave Office")
    return { key: "hr-office", label: "HR Leave Office", owner: officeOwner }
  }
  if (["pending_hod_review", "pending_hod", "pending_manager_review", "pending_review", "submitted"].includes(status) || workflowStage.includes("hod_review")) {
    return { key: "hod", label: "HOD Review", owner: request?.hod_reviewer_name || "Department Head" }
  }
  if (["approved", "completed", "memo_issued", "md_approved"].includes(status)) {
    return { key: "completed", label: "Completed", owner: "Completed" }
  }
  if (status.includes("rejected") || status === "cancelled") {
    return { key: "rejected", label: "Closed", owner: "Closed" }
  }
  return { key: "other", label: workflowStage ? workflowStage.replace(/_/g, " ") : "In progress", owner: "—" }
}

function formatWorkflowDate(value?: string | null) {
  if (!value) return "—"
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("en-GH", { day: "2-digit", month: "short", year: "numeric" })
}

async function loadOverviewData(): Promise<OverviewData> {
  const [leaveResult, pendingPaymentResponse, approvedPaymentResponse] = await Promise.all([
    fetchAllLeaveRequests(),
    fetch("/api/leave/payment-advice/pending-approval", { cache: "no-store" }),
    fetch("/api/leave/payment-advice/approved-memos", { cache: "no-store" }),
  ])

  const pendingPaymentData = pendingPaymentResponse.ok ? await pendingPaymentResponse.json() : { memos: [] }
  const approvedPaymentData = approvedPaymentResponse.ok ? await approvedPaymentResponse.json() : { memos: [] }
  const requests = (leaveResult.rows || []).filter(
    (request: WorkflowRequest) => String(request?.workflow_route || "legacy").toLowerCase() !== "regional",
  ) as WorkflowRequest[]
  const stages = requests.map(getWorkflowStage)
  const countStage = (stage: WorkflowStageKey) => stages.filter((item) => item.key === stage).length

  return {
    requests,
    stats: {
      hrOfficePending: countStage("hr-office"),
      hrExecutivePending: countStage("hr-executive"),
      hrRecordsPending: countStage("hr-records"),
      approvedLeave: countStage("completed"),
      hodPending: countStage("hod"),
      paymentAdvicePending: Array.isArray(pendingPaymentData.memos) ? pendingPaymentData.memos.length : 0,
      paymentAdviceApproved: Array.isArray(approvedPaymentData.memos) ? approvedPaymentData.memos.length : 0,
    },
  }
}

interface HrExecutiveOverviewPanelProps {
  userId: string
  onNavigateToTab?: (tab: 'overview' | 'leave-approvals' | 'analytics' | 'balance-calendar') => void
}

export function HrExecutiveOverviewPanel({ userId, onNavigateToTab }: HrExecutiveOverviewPanelProps) {
  const { data: overview, error, isLoading, mutate } = useSWR<OverviewData>(
    userId ? `hr-executive-leave-overview:${userId}` : null,
    loadOverviewData,
    { revalidateOnFocus: true },
  )
  const stats: Stats = overview?.stats ?? {
    hrOfficePending: 0,
    hrExecutivePending: 0,
    hrRecordsPending: 0,
    approvedLeave: 0,
    paymentAdvicePending: 0,
    paymentAdviceApproved: 0,
    hodPending: 0,
  }
  const requests = overview?.requests ?? EMPTY_WORKFLOW_REQUESTS
  const [modalOpen, setModalOpen] = useState(false)
  const [modalFilter, setModalFilter] = useState<'pending' | 'approved' | 'payment-pending' | 'payment-approved' | 'hod-pending'>('pending')
  const [modalTitle, setModalTitle] = useState('')
  const [stageFilter, setStageFilter] = useState<StageFilter>("all")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)

  const openModal = (filter: typeof modalFilter, title: string) => {
    setModalFilter(filter)
    setModalTitle(title)
    setModalOpen(true)
  }

  const handleCardClick = (filter: typeof modalFilter, title: string) => {
    if (onNavigateToTab && filter === 'pending') {
      onNavigateToTab('leave-approvals')
    } else {
      openModal(filter, title)
    }
  }

  const stageCounts = useMemo(() => {
    const counts: Record<StageFilter, number> = {
      all: requests.length,
      "hr-office": 0,
      "hr-executive": 0,
      "hr-records": 0,
      hod: 0,
      md: 0,
      completed: 0,
      rejected: 0,
      other: 0,
    }
    for (const request of requests) counts[getWorkflowStage(request).key] += 1
    return counts
  }, [requests])

  const filteredRequests = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()
    return requests.filter((request) => {
      const stage = getWorkflowStage(request)
      if (stageFilter !== "all" && stage.key !== stageFilter) return false
      if (!normalizedSearch) return true
      const staff = request.user_profiles || {}
      return [
        staff.full_name,
        staff.employee_id,
        staff.department_name,
        request.leave_type_key,
        request.status,
        stage.owner,
      ].some((value) => String(value || "").toLowerCase().includes(normalizedSearch))
    })
  }, [requests, stageFilter, search])

  const pageSize = 20
  const pageCount = Math.max(1, Math.ceil(filteredRequests.length / pageSize))
  const visibleRequests = filteredRequests.slice((page - 1) * pageSize, page * pageSize)
  const stageOptions: Array<{ key: StageFilter; label: string; count: number }> = [
    { key: "all", label: "All nonregional", count: stageCounts.all },
    { key: "hr-office", label: "HR Leave Office", count: stageCounts["hr-office"] },
    { key: "hr-executive", label: "HR Executive", count: stageCounts["hr-executive"] },
    { key: "hr-records", label: "HR Records", count: stageCounts["hr-records"] },
    { key: "hod", label: "HOD Review", count: stageCounts.hod },
    { key: "md", label: "MD Approval", count: stageCounts.md },
    { key: "completed", label: "Completed", count: stageCounts.completed },
    { key: "rejected", label: "Closed", count: stageCounts.rejected },
    { key: "other", label: "Other", count: stageCounts.other },
  ]

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertDescription>{error instanceof Error ? error.message : "Failed to load leave workflow data."}</AlertDescription>
      </Alert>
    )
  }

  const metricCards = [
    {
      label: "HR Leave Office",
      value: stats.hrOfficePending,
      description: "HOD-approved or in office processing",
      Icon: FileText,
      onClick: () => { setStageFilter("hr-office"); setPage(1) },
    },
    {
      label: "HR Executive",
      value: stats.hrExecutivePending,
      description: "Forwarded for HR approval",
      Icon: Clock,
      onClick: () => { setStageFilter("hr-executive"); setPage(1) },
    },
    {
      label: "HR Records",
      value: stats.hrRecordsPending,
      description: "Waiting for memo reference",
      Icon: FileText,
      onClick: () => { setStageFilter("hr-records"); setPage(1) },
    },
    {
      label: "HOD Review",
      value: stats.hodPending,
      description: "Waiting for department review",
      Icon: AlertCircle,
      onClick: () => handleCardClick("hod-pending", "Pending HOD Review"),
    },
    {
      label: "Approved leave",
      value: stats.approvedLeave,
      description: "Completed or approved requests",
      Icon: CheckCircle2,
      onClick: () => handleCardClick("approved", "Approved Leave Requests"),
    },
    {
      label: "Payment pending",
      value: stats.paymentAdvicePending,
      description: "Memos awaiting approval",
      Icon: FileText,
      onClick: () => handleCardClick("payment-pending", "Pending Payment Advice"),
    },
    {
      label: "Payment approved",
      value: stats.paymentAdviceApproved,
      description: "Approved payment memos",
      Icon: TrendingUp,
      onClick: () => handleCardClick("payment-approved", "Approved Payment Advice"),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="flex flex-col gap-1">
          <Badge variant="outline" className="w-fit">MANAGER HR · LEAVE OPERATIONS</Badge>
          <h2 className="text-balance text-2xl font-semibold tracking-tight">Leave workflow</h2>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Track nonregional requests as they move from HOD review through HR Leave Office, HR Executive approval and HR Records.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={() => void mutate()} className="shrink-0">
          <RefreshCw data-icon="inline-start" /> Refresh data
        </Button>
      </section>

      <HodPendingSummary />

      <section aria-label="Leave workflow summary" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metricCards.map((metric) => {
          const Icon = metric.Icon
          return (
            <button key={metric.label} type="button" onClick={metric.onClick} className="w-full rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Card className="h-full transition-colors hover:border-primary/40 hover:bg-muted/20">
                <CardHeader className="flex flex-row items-center justify-between gap-3 pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">{metric.label}</CardTitle>
                  <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-primary">
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                </CardHeader>
                <CardContent>
                  <p className="text-3xl font-semibold tabular-nums">{metric.value}</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{metric.description}</p>
                </CardContent>
              </Card>
            </button>
          )
        })}
      </section>

      <Card className="overflow-hidden">
        <CardHeader className="gap-4 border-b bg-muted/20 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-col gap-1">
            <CardTitle>Request pipeline</CardTitle>
            <CardDescription>{requests.length} nonregional leave requests across HR review stages.</CardDescription>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => onNavigateToTab?.("leave-approvals")} className="shrink-0">
            Open Leave Center <ArrowUpRight data-icon="inline-end" />
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 p-4 sm:p-5">
          <div className="flex flex-col gap-3">
            <label htmlFor="hr-workflow-search" className="sr-only">Search leave requests</label>
            <Input
              id="hr-workflow-search"
              type="search"
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(1) }}
              placeholder="Search staff, number, department or leave type"
              className="w-full sm:max-w-md"
            />
            <div className="flex flex-nowrap gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter requests by workflow stage">
              {stageOptions.map((option) => (
                <Button
                  key={option.key}
                  type="button"
                  size="sm"
                  variant={stageFilter === option.key ? "default" : "outline"}
                  aria-pressed={stageFilter === option.key}
                  onClick={() => { setStageFilter(option.key); setPage(1) }}
                  className="shrink-0"
                >
                  {option.label}<span className="ml-1 tabular-nums">{option.count}</span>
                </Button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border">
            <Table className="min-w-[880px]">
              <TableHeader className="sticky top-0 z-10 bg-background">
                <TableRow>
                  <TableHead>Staff member</TableHead>
                  <TableHead>Leave request</TableHead>
                  <TableHead>Current stage</TableHead>
                  <TableHead>Assigned to</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRequests.map((request) => {
                  const staff = request.user_profiles || {}
                  const stage = getWorkflowStage(request)
                  const stageVariant = stage.key === "rejected" ? "destructive" : stage.key === "completed" ? "default" : stage.key === "hr-executive" ? "secondary" : "outline"
                  const leaveType = String(request.leave_type_key || "Leave").replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
                  const start = request.adjusted_start_date || request.preferred_start_date
                  const end = request.adjusted_end_date || request.preferred_end_date
                  const staffName = staff.full_name || `${staff.first_name || ""} ${staff.last_name || ""}`.trim() || "Staff member"
                  const assignedTo = stage.key === "hr-executive"
                    ? request.hr_approver_name || stage.owner
                    : stage.key === "hr-office"
                      ? request.hr_office_reviewer_name || stage.owner
                      : stage.owner
                  return (
                    <TableRow key={request.id}>
                      <TableCell>
                        <p className="font-medium">{staffName}</p>
                        {staff.employee_id && <p className="font-mono text-xs text-muted-foreground">#{staff.employee_id}</p>}
                      </TableCell>
                      <TableCell>
                        <p className="font-medium capitalize">{leaveType}</p>
                        <p className="text-xs text-muted-foreground">{formatWorkflowDate(start)} – {formatWorkflowDate(end)} · {request.adjusted_days ?? request.requested_days ?? 0} days</p>
                      </TableCell>
                      <TableCell><Badge variant={stageVariant}>{stage.label}</Badge></TableCell>
                      <TableCell className="max-w-56 whitespace-normal">{assignedTo}</TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{formatWorkflowDate(request.submitted_at || request.created_at)}</TableCell>
                      <TableCell><span className="capitalize text-muted-foreground">{String(request.status || "—").replace(/_/g, " ")}</span></TableCell>
                    </TableRow>
                  )
                })}
                {visibleRequests.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-sm text-muted-foreground">
                      No requests match this stage and search.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          <div className="flex flex-col gap-2 text-sm sm:flex-row sm:items-center sm:justify-between">
            <p className="text-muted-foreground">
              Showing {filteredRequests.length === 0 ? 0 : (page - 1) * pageSize + 1}–{Math.min(page * pageSize, filteredRequests.length)} of {filteredRequests.length} requests
            </p>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</Button>
              <Button type="button" size="sm" variant="outline" disabled={page >= pageCount} onClick={() => setPage((current) => Math.min(pageCount, current + 1))}>Next</Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <RequestDetailsModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        title={modalTitle}
        filter={modalFilter}
      />
    </div>
  )
}
