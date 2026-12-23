"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { toast } from "@/hooks/use-toast"
import { anniversaryRequest, formatAccra, type AnniversaryDashboard } from "@/lib/anniversary"
import { Confetti, EmptyNote, ThemeCard } from "./festive"

export function SecretariatPanel({
  dashboard,
  onSaved,
}: {
  dashboard: AnniversaryDashboard
  onSaved: () => Promise<unknown>
}) {
  const [busy, setBusy] = useState(false)
  const [celebrate, setCelebrate] = useState(false)
  const [recommendedOnly, setRecommendedOnly] = useState(false)
  const secretariat = dashboard.secretariat
  if (!secretariat) return null

  const themes = recommendedOnly
    ? secretariat.themes.filter((theme) => theme.status !== "forwarded")
    : secretariat.themes

  const act = async (action: "recommend" | "unrecommend" | "final", themeId: string) => {
    setBusy(true)
    try {
      await anniversaryRequest("/api/anniversary/review", "POST", { action, themeId })
      await onSaved()
      if (action === "final") setCelebrate(true)
    } catch (error) {
      toast({ title: "Action not completed", description: (error as Error).message, variant: "destructive" })
      await onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-festive text-2xl font-extrabold">
            {dashboard.capabilities.isCommittee
              ? `🏆 COCOBOD Committee decision (${secretariat.themes.length})`
              : `🏛️ Themes received (${secretariat.themes.length})`}
          </h2>
          <p className="text-sm text-muted-foreground">
            Secretariat review deadline: {formatAccra(dashboard.period.review_deadline)}
          </p>
        </div>
        {dashboard.capabilities.isSecretariat && (
          <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
            <input
              type="checkbox"
              className="size-5 accent-leaf"
              checked={recommendedOnly}
              onChange={(event) => setRecommendedOnly(event.target.checked)}
            />
            🏅 Recommended only
          </label>
        )}
      </div>

      {themes.length === 0 ? (
        <EmptyNote emoji="📬">
          Approved regional shortlists and forwarded departmental themes will arrive here.
        </EmptyNote>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {themes.map((theme) => (
            <ThemeCard key={theme.id} theme={theme} highlighted={theme.status === "final"}>
              {theme.status !== "final" && !dashboard.finalTheme && (
                <div className="flex flex-wrap gap-2">
                  {dashboard.capabilities.isSecretariat && secretariat.reviewOpen && ["forwarded", "recommended"].includes(theme.status) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void act(theme.status === "recommended" ? "unrecommend" : "recommend", theme.id)}
                    >
                      {theme.status === "recommended" ? "↩️ Remove recommendation" : "🏅 Recommend to the COCOBOD Committee"}
                    </Button>
                  )}
                  {dashboard.capabilities.canFinalApprove && theme.status === "recommended" && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Select "${theme.title}" as the official 80th Anniversary theme on behalf of the COCOBOD Committee? This cannot be undone.`)) {
                          void act("final", theme.id)
                        }
                      }}
                      className="bg-cocoa text-gold hover:bg-cocoa/90"
                    >
                      🏆 Committee final decision
                    </Button>
                  )}
                </div>
              )}
            </ThemeCard>
          ))}
        </div>
      )}
      {celebrate && <Confetti pieces={140} />}
    </div>
  )
}
