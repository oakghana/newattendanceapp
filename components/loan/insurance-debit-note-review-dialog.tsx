"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useToast } from "@/hooks/use-toast"

export type InsuranceDebitNoteRow = {
  id: string
  request_number: string | null
  staff_full_name?: string | null
  requested_amount: number | null
  supporting_document_url: string | null
}

type InsuranceDebitNoteReviewDialogProps = {
  row: InsuranceDebitNoteRow | null
  onOpenChange: (open: boolean) => void
  onCompleted: () => void
}

type Decision = "verify" | "return"

const MIN_RETURN_REASON_LENGTH = 5

function formatGhs(value: number | null): string {
  if (value == null) return "—"
  return value.toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function InsuranceDebitNoteReviewDialog({ row, onOpenChange, onCompleted }: InsuranceDebitNoteReviewDialogProps) {
  return (
    <Dialog open={row !== null} onOpenChange={onOpenChange}>
      {row && <DebitNoteReviewForm key={row.id} row={row} onCompleted={onCompleted} />}
    </Dialog>
  )
}

function DebitNoteReviewForm({ row, onCompleted }: { row: InsuranceDebitNoteRow; onCompleted: () => void }) {
  const { toast } = useToast()
  const [debitNoteAmount, setDebitNoteAmount] = useState("")
  const [returnReason, setReturnReason] = useState("")
  const [submitting, setSubmitting] = useState<Decision | null>(null)

  const submitDecision = async (decision: Decision) => {
    const amount = Number(debitNoteAmount)
    const hasAmount = Number.isFinite(amount) && amount > 0

    if (decision === "verify" && !hasAmount) {
      toast({ title: "Enter the debit note amount", description: "Type the amount shown on the insurance debit note.", variant: "destructive" })
      return
    }
    if (decision === "return" && returnReason.trim().length < MIN_RETURN_REASON_LENGTH) {
      toast({ title: "Reason required", description: "Tell the staff member what to correct.", variant: "destructive" })
      return
    }

    setSubmitting(decision)
    try {
      const response = await fetch("/api/loan/debit-note", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: row.id,
          decision,
          debitNoteAmount: hasAmount ? amount : undefined,
          note: returnReason.trim(),
        }),
      })
      const result = await response.json()
      if (!response.ok) {
        toast({
          title: decision === "verify" ? "Debit note check not passed" : "Unable to return request",
          description: result.error || "Please try again.",
          variant: "destructive",
        })
        return
      }
      toast({
        title: decision === "verify" ? "Sent to HOD" : "Returned to staff",
        description: decision === "verify"
          ? "The debit note matches. The request is now with the HOD for endorsement."
          : "The staff member has been asked to correct the request.",
      })
      onCompleted()
    } catch {
      toast({ title: "Network error", description: "The debit note decision was not saved. Please try again.", variant: "destructive" })
    } finally {
      setSubmitting(null)
    }
  }

  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Verify insurance debit note</DialogTitle>
        <DialogDescription>
          {row.request_number || "Insurance loan"} · {row.staff_full_name || "Staff member"}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
          <p>
            Amount entered by staff: <span className="font-semibold">GHS {formatGhs(row.requested_amount)}</span>
          </p>
          {row.supporting_document_url ? (
            <a href={row.supporting_document_url} target="_blank" rel="noreferrer" className="font-medium underline">
              Open insurance debit note
            </a>
          ) : (
            <p className="text-destructive">No debit note is attached. Return this request to the staff member.</p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="debit-note-amount">Amount shown on the debit note (GHS)</Label>
          <Input
            id="debit-note-amount"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={debitNoteAmount}
            onChange={(event) => setDebitNoteAmount(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Verify only when the two amounts match exactly. Otherwise return the request so the staff member can correct it.
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="debit-note-return-reason">Reason for returning (required to return)</Label>
          <Textarea
            id="debit-note-return-reason"
            rows={3}
            value={returnReason}
            onChange={(event) => setReturnReason(event.target.value)}
          />
        </div>
      </div>

      <DialogFooter className="gap-2 sm:justify-between">
        <Button
          type="button"
          variant="outline"
          disabled={submitting !== null}
          onClick={() => void submitDecision("return")}
        >
          {submitting === "return" ? "Returning..." : "Return to staff"}
        </Button>
        <Button
          type="button"
          disabled={submitting !== null || !row.supporting_document_url}
          onClick={() => void submitDecision("verify")}
        >
          {submitting === "verify" ? "Verifying..." : "Verify and send to HOD"}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
