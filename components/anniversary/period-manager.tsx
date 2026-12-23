"use client"

import { useState } from "react"
import { useSWRConfig } from "swr"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { toast } from "@/hooks/use-toast"
import {
  ANNIVERSARY_STATUS_KEY,
  anniversaryRequest,
  formatAccra,
  windowState,
  type AnniversaryDashboard,
  type WindowState,
} from "@/lib/anniversary"

const STATE_LABELS: Record<WindowState, string> = {
  unscheduled: "⚪ Not yet scheduled",
  scheduled: "🗓️ Scheduled",
  open: "🟢 Open",
  closed: "🔴 Closed",
}

const toInput = (value: string | null) => (value ? new Date(value).toISOString().slice(0, 16) : "")
const toIso = (value: string) => (value ? `${value}:00.000Z` : null)

export function PeriodManager({
  dashboard,
  onSaved,
}: {
  dashboard: AnniversaryDashboard
  onSaved: () => Promise<unknown>
}) {
  const { mutate } = useSWRConfig()
  const { period } = dashboard
  const canManage = dashboard.capabilities.canManagePeriod
  const [busy, setBusy] = useState(false)
  const [values, setValues] = useState({
    opensAt: toInput(period.opens_at),
    closesAt: toInput(period.closes_at),
    regionalDeadline: toInput(period.regional_deadline),
    departmentDeadline: toInput(period.department_deadline),
    reviewDeadline: toInput(period.review_deadline),
  })

  const setPart = (key: "opensAt" | "closesAt", part: "date" | "time", next: string) => {
    setValues((current) => {
      const [date = "", time = ""] = current[key].split("T")
      const newDate = part === "date" ? next : date
      const newTime = part === "time" ? next : time || (key === "opensAt" ? "08:00" : "17:00")
      return { ...current, [key]: newDate ? `${newDate}T${newTime}` : "" }
    })
  }

  const act = async (action: "save" | "open" | "extend" | "close" | "reopen", success: string) => {
    if (action === "close" && !window.confirm("Close theme submissions now?")) return
    setBusy(true)
    try {
      await anniversaryRequest("/api/anniversary/period", "POST", {
        action,
        opensAt: toIso(values.opensAt),
        closesAt: toIso(values.closesAt),
        regionalDeadline: toIso(values.regionalDeadline),
        departmentDeadline: toIso(values.departmentDeadline),
        reviewDeadline: toIso(values.reviewDeadline),
      })
      await onSaved()
      await mutate((key) => typeof key === "string" && key.startsWith(ANNIVERSARY_STATUS_KEY))
      toast({ title: success })
    } catch (error) {
      toast({ title: "Not updated", description: (error as Error).message, variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }

  const otherDeadlines = [
    { key: "regionalDeadline", label: "🗳️ Regional Offices / Ports submission and selection deadline" },
    { key: "departmentDeadline", label: "🏢 District Offices and Department submission deadline" },
    { key: "reviewDeadline", label: "🏛️ Secretariat review deadline" },
  ] as const

  return (
    <section aria-labelledby="period-heading" className="flex flex-col gap-5 rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="period-heading" className="text-balance font-festive text-xl font-extrabold">
          ⏰ ANNIVERSARY THEME SUBMISSION PERIOD MANAGEMENT
        </h2>
        <p className="rounded-full bg-cream px-4 py-1 text-sm font-bold text-cocoa">
          Status: {STATE_LABELS[windowState(period, null)]}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        All times are Africa/Accra (GMT). Current closing: {formatAccra(period.closes_at)}. Every change is audit
        logged.
      </p>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {(["opensAt", "closesAt"] as const).flatMap((key) => {
          const name = key === "opensAt" ? "Opening" : "Closing"
          const [date = "", time = ""] = values[key].split("T")
          return [
            <div key={`${key}-date`} className="flex flex-col gap-2">
              <Label htmlFor={`${key}-date`}>📅 {name} date</Label>
              <Input id={`${key}-date`} type="date" value={date} disabled={!canManage} onChange={(event) => setPart(key, "date", event.target.value)} />
            </div>,
            <div key={`${key}-time`} className="flex flex-col gap-2">
              <Label htmlFor={`${key}-time`}>🕔 {name} time</Label>
              <Input id={`${key}-time`} type="time" value={time} disabled={!canManage} onChange={(event) => setPart(key, "time", event.target.value)} />
            </div>,
          ]
        })}
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {otherDeadlines.map((item) => (
          <div key={item.key} className="flex flex-col gap-2">
            <Label htmlFor={item.key}>{item.label}</Label>
            <Input
              id={item.key}
              type="datetime-local"
              value={values[item.key]}
              disabled={!canManage}
              onChange={(event) => setValues((current) => ({ ...current, [item.key]: event.target.value }))}
            />
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
If the District Offices and Department deadline is blank, those submissions follow the main closing time. If the Regional Offices / Ports deadline is blank, they also follow the main closing time.
      </p>

      {canManage ? (
        <div className="flex flex-wrap gap-3">
          <Button disabled={busy} onClick={() => void act("save", "💾 Submission dates saved")}>
            💾 Set submission deadline
          </Button>
          <Button disabled={busy} onClick={() => void act("open", "🟢 Theme submissions are open")} className="bg-leaf text-cream hover:bg-leaf/90">
            🟢 Open theme submissions
          </Button>
          <Button disabled={busy} variant="outline" onClick={() => void act("extend", "⏳ Deadline extended")}>
            ⏳ Extend deadline
          </Button>
          <Button disabled={busy} variant="outline" onClick={() => void act("reopen", "🔓 Submissions reopened")}>
            🔓 Reopen submissions
          </Button>
          <Button disabled={busy} variant="destructive" onClick={() => void act("close", "🔒 Submissions closed")}>
            🔒 Close submissions
          </Button>
        </div>
      ) : (
        <p className="rounded-xl border border-border bg-muted px-4 py-3 text-sm text-muted-foreground">
          Only an Administrator can change the submission period.
        </p>
      )}
    </section>
  )
}
