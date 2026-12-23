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
  const [voteChoice, setVoteChoice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [celebrate, setCelebrate] = useState(false)

  if (!regional) {
    return <EmptyNote emoji="📍">Your work location is not linked to a regional office yet.</EmptyNote>
  }

  const { canShortlist, canApproveRegion } = dashboard.capabilities
  const isDistrictOfficer = dashboard.capabilities.kind === "district"
  const ballot = regional.districtVote
  const selected = (picked ?? shortlistedIds).filter((id) => regional.themes.some((theme) => theme.id === id))
  const currentVote = voteChoice || ballot?.myVote || ""
  const editable = regional.decisionsOpen && !regional.forwarded && !regional.managerApproved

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

  const castDistrictVote = async () => {
    if (!currentVote) return
    setBusy(true)
    try {
      const result = await anniversaryRequest("/api/anniversary/review", "POST", {
        action: "district_vote",
        themeId: currentVote,
      })
      setVoteChoice(null)
      await onSaved()
      if (result.winnerId) {
        setCelebrate(true)
        toast({ title: "🏆 Regional winner selected", description: "The winning theme is with the Anniversary Secretariat." })
      } else {
        toast({ title: "✅ Vote recorded", description: "You can update your choice until the regional voting deadline." })
      }
    } catch (error) {
      toast({ title: "Vote not recorded", description: (error as Error).message, variant: "destructive" })
      await onSaved()
    } finally {
      setBusy(false)
    }
  }

  const finalizeDistrictVote = async () => {
    setBusy(true)
    try {
      const result = await anniversaryRequest("/api/anniversary/review", "POST", { action: "finalize_vote" })
      await onSaved()
      if (result.winnerId) {
        setCelebrate(true)
        toast({ title: "🏆 Regional winner selected", description: "The winning theme is with the Anniversary Secretariat." })
      } else {
        toast({ title: "No winner yet", description: "There were no District Officer votes to count." })
      }
    } catch (error) {
      toast({ title: "Vote not finalized", description: (error as Error).message, variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }

  const banner = regional.forwarded
    ? "🎊 Your region's winner has been selected by District Officers and sent to the Secretariat!"
    : isDistrictOfficer
      ? !regional.managerApproved
        ? "⏳ Waiting for the Regional Manager to approve Regional HR's top three."
        : ballot?.myVote
          ? `✅ Your vote is recorded. ${ballot.votedCount} of ${ballot.eligibleCount} linked District Officers have voted.`
          : "🗳️ The Regional Manager approved three themes. Choose your region's favourite."
      : !regional.decisionsOpen
        ? "⌛ The regional selection deadline has passed."
        : canShortlist
          ? regional.managerApproved
            ? "🗳️ Regional HR's shortlist is approved. District Officers are voting for the one to send forward."
            : shortlistedIds.length === 3
              ? "⭐ Top three sent. The Regional Manager will approve them before District Officers vote."
              : "🔔 Shortlisting outstanding: pick exactly three themes for your Regional Manager."
          : regional.managerApproved
            ? "🗳️ The top three are approved. District Officers are choosing one regional finalist."
            : shortlistedIds.length === 3
              ? "🔔 Approval outstanding: review the three shortlisted themes."
              : "⏳ Waiting for Regional HR to shortlist three themes."

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-festive text-2xl font-extrabold">🗳️ {regional.regionName}</h2>
        {dashboard.period.regional_deadline && (
          <p className="text-sm text-muted-foreground">
            Regional shortlist and district voting deadline: {formatAccra(dashboard.period.regional_deadline)}
          </p>
        )}
      </div>
      <p role="status" className="rounded-2xl bg-cream px-5 py-3 font-semibold text-cocoa">
        {banner}
      </p>

      {regional.themes.length === 0 ? (
        <EmptyNote emoji={isDistrictOfficer && !regional.managerApproved ? "⏳" : "📭"}>
          {isDistrictOfficer && !regional.managerApproved
            ? "District voting opens after your Regional Manager approves the three-theme shortlist."
            : "No themes have been submitted in your region yet. Cheer your officers on!"}
        </EmptyNote>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {regional.themes.map((theme) => (
            <ThemeCard key={theme.id} theme={theme} highlighted={isDistrictOfficer ? currentVote === theme.id : selected.includes(theme.id)}>
              {isDistrictOfficer && ballot?.open && ballot.candidates.some((candidate) => candidate.id === theme.id) && (
                <label className="flex w-fit cursor-pointer items-center gap-2 text-sm font-semibold">
                  <input
                    type="radio"
                    name="district-theme-vote"
                    className="size-5 accent-leaf"
                    checked={currentVote === theme.id}
                    disabled={busy}
                    onChange={() => setVoteChoice(theme.id)}
                  />
                  🗳️ Vote for this theme
                </label>
              )}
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

      {isDistrictOfficer && ballot && ballot.candidates.length === 3 && !regional.forwarded && (
        <section aria-labelledby="district-vote-heading" className="sticky bottom-24 z-10 flex flex-col gap-3 rounded-2xl border-2 border-gold bg-card p-4 shadow-lg lg:bottom-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="district-vote-heading" className="font-festive text-lg font-bold">🗳️ Regional District Officer ballot</h3>
            <span className="text-sm font-semibold" aria-live="polite">{ballot.votedCount} of {ballot.eligibleCount} votes received</span>
          </div>
          <p className="text-sm text-muted-foreground">
            {ballot.myVote ? "Your vote is recorded. Change your choice before the deadline if you wish." : "Choose one of the three Regional Manager-approved themes."}
          </p>
          <Button disabled={busy || !ballot.open || !currentVote} onClick={() => void castDistrictVote()} className="self-start bg-leaf font-festive font-bold text-cream hover:bg-leaf/90">
            {ballot.myVote ? "🗳️ Update my vote" : "🗳️ Submit my vote"}
          </Button>
        </section>
      )}

      {!regional.forwarded && regional.managerApproved && !regional.decisionsOpen && ballot && ballot.votedCount > 0 && (
        <Button variant="outline" disabled={busy} onClick={() => void finalizeDistrictVote()} className="self-start">
          🏁 Close voting and send the leading theme
        </Button>
      )}

      {canApproveRegion && editable && !regional.managerApproved && shortlistedIds.length === 3 && (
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
                  "Approve these three themes and open voting for all linked District Officers? The most-selected theme will go to the Secretariat.",
                )
              ) {
                void act("approve_region", shortlistedIds, "🗳️ District Officer voting is now open")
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
