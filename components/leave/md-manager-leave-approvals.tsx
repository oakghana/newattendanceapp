"use client"

import { useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"
import { CheckCircle2, Clock3, Loader2 } from "lucide-react"

export interface ManagerLeaveApprovalRequest {
  id: string
  status: string
  workflow_stage: string | null
  leave_type_key: string
  staff_category: string | null
  preferred_start_date: string
  preferred_end_date: string
  adjusted_start_date: string | null
  adjusted_end_date: string | null
  requested_days: number | null
  adjusted_days: number | null
  hr_approved_at: string | null
  hr_approver_name: string | null
  hr_office_reviewer_name: string | null
  reason: string | null
  adjustment_reason: string | null
  hr_approval_note: string | null
  manager_recommendation: string | null
  memo_reference: string | null
  user: {
    first_name: string | null
    last_name: string | null
    employee_id: string | null
    position: string | null
    department_name: string | null
  } | null
}

function formatDate(value: string | null | undefined) {
  if (!value) return "—"
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })
}

function leaveTypeLabel(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export function MdManagerLeaveApprovals({ requests: initialRequests }: { requests: ManagerLeaveApprovalRequest[] }) {
  const [requests, setRequests] = useState(initialRequests)
  const [selectedRequest, setSelectedRequest] = useState<ManagerLeaveApprovalRequest | null>(null)
  const [approving, setApproving] = useState(false)
  const { toast } = useToast()
  const previewDetails = selectedRequest
    ? [
        { label: "Staff member", value: `${selectedRequest.user?.first_name || ""} ${selectedRequest.user?.last_name || ""}`.trim() || "Staff member" },
        { label: "Staff number", value: selectedRequest.user?.employee_id || "—" },
        { label: "Position", value: selectedRequest.user?.position || "—" },
        { label: "Department", value: selectedRequest.user?.department_name || "—" },
        { label: "Leave type", value: leaveTypeLabel(selectedRequest.leave_type_key) },
        { label: "Request status", value: selectedRequest.status.replace(/_/g, " ") },
        { label: "Requested period", value: `${formatDate(selectedRequest.preferred_start_date)} – ${formatDate(selectedRequest.preferred_end_date)}` },
        { label: "Requested days", value: selectedRequest.requested_days == null ? "—" : `${selectedRequest.requested_days} days` },
        {
          label: "Final period for approval",
          value: `${formatDate(selectedRequest.adjusted_start_date || selectedRequest.preferred_start_date)} – ${formatDate(selectedRequest.adjusted_end_date || selectedRequest.preferred_end_date)}`,
        },
        {
          label: "Days for approval",
          value: (selectedRequest.adjusted_days ?? selectedRequest.requested_days) == null
            ? "—"
            : `${selectedRequest.adjusted_days ?? selectedRequest.requested_days} days`,
        },
        { label: "Official memo reference", value: selectedRequest.memo_reference?.trim() || "Not recorded" },
        {
          label: "HR approval",
          value: `${selectedRequest.hr_approver_name || selectedRequest.hr_office_reviewer_name || "HR reviewer"}${selectedRequest.hr_approved_at ? ` · ${formatDate(selectedRequest.hr_approved_at)}` : ""}`,
        },
      ]
    : []

  const approveSelected = async () => {
    if (!selectedRequest || approving) return
    setApproving(true)
    try {
      const response = await fetch("/api/leave/planning/md-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leave_plan_request_id: selectedRequest.id }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "Could not approve this leave request.")
      setRequests((current) => current.filter((request) => request.id !== selectedRequest.id))
      toast({ title: "Manager leave approved", description: "Final MD approval is recorded. Memo access follows the 14-day annual leave window." })
      setSelectedRequest(null)
    } catch (error) {
      toast({ title: "Approval failed", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" })
    } finally {
      setApproving(false)
    }
  }

  return (
    <>
      <Card className="overflow-hidden border-amber-200 shadow-sm">
        <CardHeader className="border-b border-amber-100 bg-amber-50/70">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base text-slate-900">
                <CheckCircle2 className="h-5 w-5 text-amber-700" /> Manager Leave — Final MD Approval
              </CardTitle>
              <CardDescription className="mt-1">HR-approved manager-category leave requests awaiting your final decision.</CardDescription>
            </div>
            <Badge variant="secondary" className="bg-amber-100 text-amber-900">{requests.length} awaiting</Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 p-4">
          <p className="flex items-start gap-2 rounded-lg border border-sky-100 bg-sky-50 px-3 py-2 text-xs leading-relaxed text-sky-900">
            <Clock3 className="mt-0.5 h-4 w-4 shrink-0" /> After final approval and the required official memo reference are recorded, staff can read and download their annual leave memo immediately.
          </p>
          {requests.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-sm text-slate-500">No manager leave requests are waiting for MD approval.</div>
          ) : requests.map((request) => {
            const staffName = `${request.user?.first_name || ""} ${request.user?.last_name || ""}`.trim() || "Staff member"
  const start = request.adjusted_start_date || request.preferred_start_date
  const end = request.adjusted_end_date || request.preferred_end_date
            const days = request.adjusted_days || request.requested_days || 0
            return (
              <div key={request.id} className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-amber-300 hover:bg-amber-50/20">
                <div className="flex min-w-0 items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-sm font-bold text-amber-900">
                    {staffName.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "ST"}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{staffName}</span>
                      {request.user?.employee_id && <span className="font-mono text-xs text-slate-500">#{request.user.employee_id}</span>}
                      <Badge variant="outline" className="border-amber-300 text-amber-800">Manager</Badge>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {leaveTypeLabel(request.leave_type_key)} · {formatDate(start)} – {formatDate(end)} · {days} day{days === 1 ? "" : "s"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {[request.user?.position, request.user?.department_name, request.hr_approver_name ? `HR: ${request.hr_approver_name}` : null].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                </div>
                <Button onClick={() => setSelectedRequest(request)} className="bg-amber-700 text-white hover:bg-amber-800">
                  <CheckCircle2 data-icon="inline-start" /> Preview &amp; Approve
                </Button>
              </div>
            )
          })}
        </CardContent>
      </Card>

      <Dialog open={Boolean(selectedRequest)} onOpenChange={(open) => !open && !approving && setSelectedRequest(null)}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Review leave request before final approval</DialogTitle>
            <DialogDescription>
              Review the request and HR decision details before confirming the Managing Director approval.
            </DialogDescription>
          </DialogHeader>
          {selectedRequest && (
            <div className="flex flex-col gap-4">
              <dl className="grid gap-2 sm:grid-cols-2">
                {previewDetails.map((detail) => (
                  <div key={detail.label} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <dt className="text-xs font-medium text-slate-500">{detail.label}</dt>
                    <dd className="mt-1 break-words text-sm font-semibold text-slate-900">{detail.value}</dd>
                  </div>
                ))}
              </dl>
              {[
                { label: "Reason for leave", value: selectedRequest.reason },
                { label: "HR adjustment reason", value: selectedRequest.adjustment_reason },
                { label: "HR approval note", value: selectedRequest.hr_approval_note },
                { label: "Manager recommendation", value: selectedRequest.manager_recommendation },
              ].filter((detail) => detail.value?.trim()).map((detail) => (
                <section key={detail.label} className="rounded-lg border border-slate-200 p-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{detail.label}</h3>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">{detail.value}</p>
                </section>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setSelectedRequest(null)} disabled={approving}>Cancel</Button>
            <Button onClick={() => void approveSelected()} disabled={approving} className="bg-amber-700 text-white hover:bg-amber-800">
              {approving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 data-icon="inline-start" />}
              {approving ? "Approving..." : "Confirm MD Approval"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
