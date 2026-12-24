"use client"

import { useState, type ComponentProps } from "react"
import useSWR from "swr"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"
import { CheckCircle2, Clock3, FileText, Loader2 } from "lucide-react"
import { DEFAULT_PERMANENT_LEAVE_MEMO_CC } from "@/lib/leave-memo-cc"
import { QccMemoPreviewModal } from "./hr-approvals-tab"

export interface ManagerLeaveApprovalRequest {
  id: string
  user_id: string
  status: string
  workflow_stage: string | null
  workflow_route?: string | null
  leave_type_key: string
  staff_category: string | null
  preferred_start_date: string
  preferred_end_date: string
  adjusted_start_date: string | null
  adjusted_end_date: string | null
  requested_days: number | null
  adjusted_days: number | null
  original_requested_days?: number | null
  entitlement_days?: number | null
  leave_year_period?: string | null
  created_at?: string | null
  submitted_at?: string | null
  hr_approved_at: string | null
  hr_approver_id?: string | null
  hr_approver_name: string | null
  hr_approver_position?: string | null
  hr_office_reviewer_name: string | null
  hr_signature_data_url?: string | null
  hr_signature_text?: string | null
  hr_signature_mode?: string | null
  hr_approver_signature_data_url?: string | null
  hr_approver_signature_text?: string | null
  hr_approver_signature_mode?: string | null
  reason: string | null
  adjustment_reason: string | null
  hr_approval_note: string | null
  manager_recommendation: string | null
  memo_reference: string | null
  memo_subject?: string | null
  memo_body?: string | null
  memo_draft_subject?: string | null
  memo_draft_body?: string | null
  memo_draft_cc?: string | null
  memo_token?: string | null
  memo_generated_at?: string | null
  outstanding_leave_days_added?: number | null
  outstanding_leave_days?: number | null
  travelling_days_added?: number | null
  prior_leave_days_deducted?: number | null
  holiday_days_deducted?: number | null
  adjustment_breakdown?: {
    memo_through?: { title?: string; organization?: string; office?: string } | null
    outstanding_days?: number | null
    public_holiday_days?: number | null
    prior_leave_days?: number | null
    travelling_days?: number | null
  } | null
  user: {
    id?: string
    first_name: string | null
    last_name: string | null
    employee_id: string | null
    position: string | null
    department_name: string | null
    staff_category?: string | null
    hire_date?: string | null
    date_of_appointment?: string | null
    years_of_service?: number | null
    departments?: { id?: string; name?: string | null; code?: string | null }
  } | null
}

type MemoPreviewRequest = ComponentProps<typeof QccMemoPreviewModal>["req"]

async function fetchMemoCcSettings(url: string): Promise<{ permanentCc: string[] }> {
  const response = await fetch(url, { cache: "no-store" })
  const payload = response.ok
    ? await response.json().catch(() => null) as { permanentCc?: unknown } | null
    : null
  const recipients = Array.isArray(payload?.permanentCc)
    ? payload.permanentCc.filter((recipient): recipient is string => typeof recipient === "string")
    : [...DEFAULT_PERMANENT_LEAVE_MEMO_CC]
  return { permanentCc: recipients.length ? recipients : [...DEFAULT_PERMANENT_LEAVE_MEMO_CC] }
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
  const [memoPreviewOpen, setMemoPreviewOpen] = useState(false)
  const [memoPreviewViewed, setMemoPreviewViewed] = useState(false)
  const { toast } = useToast()
  const { data: memoCcSettings, isLoading: memoCcLoading } = useSWR<{ permanentCc: string[] }>(
    memoPreviewOpen ? "/api/leave/memo-cc-settings" : null,
    fetchMemoCcSettings,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const permanentCcRecipients = memoCcSettings?.permanentCc ?? [...DEFAULT_PERMANENT_LEAVE_MEMO_CC]
  const memoPreviewRequest: MemoPreviewRequest | null = selectedRequest
    ? {
        ...selectedRequest,
        user: selectedRequest.user ? {
          id: selectedRequest.user.id || selectedRequest.user_id,
          first_name: selectedRequest.user.first_name || "",
          last_name: selectedRequest.user.last_name || "",
          employee_id: selectedRequest.user.employee_id || "",
          position: selectedRequest.user.position || "",
          staff_category: selectedRequest.user.staff_category || selectedRequest.staff_category || "",
          hire_date: selectedRequest.user.hire_date || null,
          date_of_appointment: selectedRequest.user.date_of_appointment || null,
          years_of_service: selectedRequest.user.years_of_service || null,
          departments: {
            id: selectedRequest.user.departments?.id || "",
            name: selectedRequest.user.departments?.name || selectedRequest.user.department_name || "",
            code: selectedRequest.user.departments?.code || "",
          },
        } : null,
      } as MemoPreviewRequest
    : null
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

  const openRequestReview = (request: ManagerLeaveApprovalRequest) => {
    setSelectedRequest(request)
    setMemoPreviewOpen(false)
    setMemoPreviewViewed(false)
  }

  const closeRequestReview = () => {
    if (approving) return
    setSelectedRequest(null)
    setMemoPreviewOpen(false)
    setMemoPreviewViewed(false)
  }

  const closeMemoPreview = () => {
    setMemoPreviewOpen(false)
    setMemoPreviewViewed(true)
  }

  const approveSelected = async () => {
    if (!selectedRequest || approving) return
    if (!memoPreviewViewed) {
      toast({ title: "Preview required", description: "Open and review the official leave memo before confirming MD approval.", variant: "destructive" })
      return
    }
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
      setMemoPreviewOpen(false)
      setMemoPreviewViewed(false)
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
                <Button type="button" onClick={() => openRequestReview(request)} className="bg-amber-700 text-white hover:bg-amber-800">
                  <CheckCircle2 data-icon="inline-start" /> Review request
                </Button>
              </div>
            )
          })}
        </CardContent>
      </Card>

      <Dialog open={Boolean(selectedRequest)} onOpenChange={(open) => !open && closeRequestReview()}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Review leave request before final approval</DialogTitle>
            <DialogDescription>
              Preview the official memo, then confirm the Managing Director approval.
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
              <section className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Official leave memo</h3>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      Open the read-only memo preview to review its subject, dates, leave table, reference and HR signature.
                    </p>
                  </div>
                  <Button type="button" variant="outline" onClick={() => setMemoPreviewOpen(true)} disabled={approving || (memoPreviewOpen && memoCcLoading)} className="shrink-0">
                    {memoPreviewOpen && memoCcLoading ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <FileText data-icon="inline-start" />}
                    {memoPreviewOpen && memoCcLoading ? "Preparing memo…" : "Preview memo"}
                  </Button>
                </div>
                <p role="status" className="mt-3 text-xs font-medium text-amber-900">
                  {memoPreviewOpen && memoCcLoading
                    ? "Loading the current memo recipients before showing the preview."
                    : memoPreviewViewed
                      ? "Memo preview reviewed. Final approval is ready."
                      : "Preview the memo before confirming final approval."}
                </p>
              </section>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeRequestReview} disabled={approving}>Cancel</Button>
            <Button type="button" onClick={() => void approveSelected()} disabled={approving || !memoPreviewViewed} className="bg-amber-700 text-white hover:bg-amber-800">
              {approving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 data-icon="inline-start" />}
              {approving ? "Approving..." : "Confirm MD Approval"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {memoPreviewRequest && (
        <QccMemoPreviewModal
          open={memoPreviewOpen && !memoCcLoading}
          onClose={closeMemoPreview}
          req={memoPreviewRequest}
          signerName={selectedRequest?.hr_approver_name || "HR Executive"}
          signerPosition={selectedRequest?.hr_approver_position || "HR EXECUTIVE"}
          signatureDataUrl={selectedRequest?.hr_signature_data_url || selectedRequest?.hr_approver_signature_data_url || null}
          signatureText={selectedRequest?.hr_signature_text || selectedRequest?.hr_approver_signature_text || null}
          storedSignatureDataUrl={selectedRequest?.hr_approver_signature_data_url || null}
          memoSubject={selectedRequest?.memo_draft_subject || selectedRequest?.memo_subject || null}
          memoBody={selectedRequest?.memo_draft_body || selectedRequest?.memo_body || null}
          memoCc={selectedRequest?.memo_draft_cc || null}
          memoThrough={selectedRequest?.adjustment_breakdown?.memo_through}
          previewDescription="Read-only review of the HR-approved memo before final Managing Director approval."
          permanentCcRecipients={permanentCcRecipients}
          canEditDraft={false}
          canEditThrough={false}
        />
      )}
    </>
  )
}
