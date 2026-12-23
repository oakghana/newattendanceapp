"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { toast } from "@/hooks/use-toast"
import { anniversaryRequest, formatAccra, type AnniversaryDashboard } from "@/lib/anniversary"
import { Confetti, EmptyNote, ThemeCard } from "./festive"

export function RegionalPanel({
  dashboard,
  onSaved,
}: {
  dashboard: AnniversaryDashboard
  onSaved: () => Promise<unknown>
}) {
  const regional = dashboard.regional
  const shortlistedIds = regional?.themes.filter((theme) => theme.status === "shortlisted").map((theme) => theme.id) ?? []
  const [picked, setPicked] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [celebrate, setCelebrate] = useState(false)

  if (!regional) {
    return <EmptyNote emoji="📍">Your work location is not linked to a regional office yet.</EmptyNote>
  }

  const { canShortlist, canApproveRegion } = dashboard.capabilities
  const selected = (picked ?? shortlistedIds).filter((id) => regional.themes.some((theme) => theme.id === id))
  const editable = regional.decisionsOpen && !regional.forwarded

  const toggle = (id: string) =>
    setPicked(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id].slice(0, 3))

  const act = async (action: "shortlist" | "approve_region" | "return_region", themeIds: string[], message: string) => {
    setBusy(true)
    try {
      await anniversaryRequest("/api/anniversary/review", "POST", { action, themeIds })
      setPicked(null)
      await onSaved()
      toast({ title: message })
      if (action === "approve_region") setCelebrate(true)
    } catch (error) {
      toast({ title: "Action not completed", description: (error as Error).message, variant: "destructive" })
      await onSaved()
    } finally {
      setBusy(false)
    }
  }

  const banner = regional.forwarded
    ? "🎊 Your region's three themes are with the Secretariat. Well done!"
    : !regional.decisionsOpen
      ? "⌛ The regional shortlisting deadline has passed."
      : canShortlist
        ? shortlistedIds.length === 3
          ? "⭐ Shortlist sent. It is waiting for your Regional Manager's approval."
          : "🔔 Shortlisting outstanding: pick exactly three themes for your Regional Manager."
        : shortlistedIds.length === 3
          ? "🔔 Approval outstanding: review the three shortlisted themes."
          : "⏳ Waiting for Regional HR to shortlist three themes."

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-festive text-2xl font-extrabold">🗳️ {regional.regionName}</h2>
        {dashboard.period.regional_deadline && (
          <p className="text-sm text-muted-foreground">
            Regional shortlisting deadline: {formatAccra(dashboard.period.regional_deadline)}
          </p>
        )}
      </div>
      <p role="status" className="rounded-2xl bg-cream px-5 py-3 font-semibold text-cocoa">
        {banner}
      </p>

      {regional.themes.length === 0 ? (
        <EmptyNote emoji="📭">No themes have been submitted in your region yet. Cheer your officers on!</EmptyNote>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {regional.themes.map((theme) => (
            <ThemeCard key={theme.id} theme={theme} highlighted={selected.includes(theme.id)}>
              {canShortlist && editable && (
                <label className="flex w-fit cursor-pointer items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    className="size-5 accent-leaf"
                    checked={selected.includes(theme.id)}
                    disabled={busy || (!selected.includes(theme.id) && selected.length >= 3)}
                    onChange={() => toggle(theme.id)}
                  />
                  ⭐ Pick this one
                </label>
              )}
            </ThemeCard>
          ))}
        </div>
      )}

      {canShortlist && editable && regional.themes.length > 0 && (
        <div className="sticky bottom-24 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-gold bg-card p-4 shadow-lg lg:bottom-4">
          <p className="font-festive text-lg font-bold" aria-live="polite">
            {selected.length} of 3 picked {selected.length === 3 ? "🎯" : ""}
          </p>
          <Button
            disabled={busy || selected.length !== 3}
            onClick={() => void act("shortlist", selected, "⭐ Shortlist sent to your Regional Manager")}
            className="bg-leaf font-festive font-bold text-cream hover:bg-leaf/90"
          >
            ⭐ Send shortlist
          </Button>
        </div>
      )}

      {canApproveRegion && editable && shortlistedIds.length === 3 && (
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void act("return_region", shortlistedIds, "↩️ Returned to Regional HR")}
          >
            ↩️ Return to Regional HR
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  "Approve these three and send them to the Secretariat? Your region's selection will then be final, even if submissions are still open.",
                )
              ) {
                void act("approve_region", shortlistedIds, "🚀 Three themes sent to the Secretariat")
              }
            }}
            className="bg-leaf font-festive font-bold text-cream hover:bg-leaf/90"
          >
            ✅ Approve all three
          </Button>
        </div>
      )}
      {celebrate && <Confetti />}
    </div>
  )
}
