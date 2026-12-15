"use client"

import { useState } from "react"
import useSWR from "swr"
import { CalendarClock, Loader2, LockKeyhole, LockOpen } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

type AnnualLeaveWindowResponse = {
  window: {
    leaveYear: string
    deadline: string
    deadlinePassed: boolean
    isOpen: boolean
    overrideOpen?: boolean
    changedAt?: string | null
    changedByName?: string | null
    reason?: string | null
  }
}

async function fetchWindow(url: string): Promise<AnnualLeaveWindowResponse> {
  const response = await fetch(url, { cache: "no-store" })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || "Could not load the annual leave window")
  return result
}

export function AnnualLeaveWindowAdminControl() {
  const { data, error, isLoading, mutate } = useSWR<AnnualLeaveWindowResponse>("/api/leave/annual-submission-window", fetchWindow)
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const window = data?.window

  const setWindowOpen = async (isOpen: boolean) => {
    setSaving(true)
    setMessage(null)
    setSaveError(null)
    try {
      const response = await fetch("/api/leave/annual-submission-window", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isOpen, reason }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "Could not update the annual leave window")
      setReason("")
      setMessage(isOpen ? "The 2027 submission window is open for staff." : "The 2027 submission window is closed for staff.")
      await mutate()
    } catch (saveError) {
      setSaveError(saveError instanceof Error ? saveError.message : "Could not update the annual leave window")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="border-border shadow-sm">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarClock className="size-4 text-primary" aria-hidden="true" />
              2027 Annual Leave Submission Window
            </CardTitle>
            <CardDescription className="mt-1 leading-5">
              Reopen or close new annual leave requests after the December 14, 2026 deadline. Existing requests and approvals are unchanged.
            </CardDescription>
          </div>
          {window && (
            <Badge variant={window.isOpen ? "default" : "secondary"}>
              {window.isOpen ? "Open to staff" : "Closed to staff"}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Loading current window status…</p>
        ) : error ? (
          <p role="alert" className="text-sm text-destructive">{error.message}</p>
        ) : window && !window.deadlinePassed ? (
          <p className="text-sm leading-6 text-muted-foreground">The regular submission window remains open through December 14, 2026. Admin reopening controls become available after the deadline.</p>
        ) : window ? (
          <>
            <p className="text-sm leading-6 text-muted-foreground">
              {window.isOpen
                ? "Staff can submit 2027 annual leave requests now. The window stays open until an administrator closes it."
                : "The deadline has passed. Staff cannot submit 2027 annual leave requests until an administrator opens the window."}
            </p>
            {window.changedAt && (
              <div className="rounded-lg bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">
                Last changed {new Date(window.changedAt).toLocaleString("en-GB")}{window.changedByName ? ` by ${window.changedByName}` : ""}{window.reason ? ` — ${window.reason}` : ""}
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="annual-window-reason">Admin note (optional)</Label>
              <Textarea
                id="annual-window-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value.slice(0, 500))}
                maxLength={500}
                placeholder="For example: reopen for staff who missed the original submission deadline"
                rows={2}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              {window.isOpen ? (
                <Button type="button" variant="destructive" disabled={saving} onClick={() => setWindowOpen(false)}>
                  {saving ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" /> : <LockKeyhole className="mr-2 size-4" aria-hidden="true" />}
                  Close submissions
                </Button>
              ) : (
                <Button type="button" disabled={saving} onClick={() => setWindowOpen(true)}>
                  {saving ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" /> : <LockOpen className="mr-2 size-4" aria-hidden="true" />}
                  Open submissions
                </Button>
              )}
            </div>
          </>
        ) : null}
        {(message || saveError) && (
          <p role={saveError ? "alert" : "status"} className={`text-sm ${saveError ? "text-destructive" : "text-primary"}`}>
            {saveError || message}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
