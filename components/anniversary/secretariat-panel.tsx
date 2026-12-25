"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { toast } from "@/hooks/use-toast"
import { anniversaryRequest, formatAccra, type AnniversaryDashboard, type AnniversaryTheme } from "@/lib/anniversary"
import { Confetti, EmptyNote, ThemeCard } from "./festive"

const THEME_SOURCE_LABELS: Record<AnniversaryTheme["category"], string> = {
  district: "District Officer",
  regional_hr: "Regional HR",
  regional_manager: "Regional Manager",
  department: "Department",
}

async function exportAnniversaryThemes(themes: AnniversaryTheme[], scope: string, format: "xlsx" | "pdf") {
  const toRow = (theme: AnniversaryTheme) => ({
    Theme: theme.title,
    Description: theme.description,
    "Submitted by": theme.authorName,
    "Submission role": THEME_SOURCE_LABELS[theme.category],
    "Region / department": theme.origin,
    Status: theme.status,
    "Submitted at": theme.submittedAt ? formatAccra(theme.submittedAt) : "",
  })
  const rows = themes.map(toRow)
  const date = new Date().toISOString().slice(0, 10)
  const fileBase = `cocobod-80th-themes-${scope}-${date}`

  if (format === "xlsx") {
    const XLSX = await import("xlsx")
    const workbook = XLSX.utils.book_new()
    if (scope === "qcc-management") {
      const regionalRows = themes.filter((theme) => theme.category !== "department").map(toRow)
      const departmentRows = themes.filter((theme) => theme.category === "department").map(toRow)
      if (regionalRows.length) XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(regionalRows), "Regional Themes")
      if (departmentRows.length) XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(departmentRows), "Department Themes")
    } else {
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), "Department Themes")
    }
    if (!workbook.SheetNames.length) XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([]), "Themes")
    XLSX.writeFile(workbook, `${fileBase}.xlsx`)
    return
  }

  const [{ jsPDF }, autoTableModule] = await Promise.all([import("jspdf"), import("jspdf-autotable")])
  const doc = new jsPDF({ orientation: "landscape" })
  doc.setFontSize(14)
  doc.text("COCOBOD 80th Anniversary Theme Submissions", 14, 15)
  autoTableModule.default(doc, {
    startY: 22,
    head: [["Theme", "Description", "Submitted by", "Role", "Region / department", "Status", "Submitted at"]],
    body: rows.map((row) => [row.Theme, row.Description, row["Submitted by"], row["Submission role"], row["Region / department"], row.Status, row["Submitted at"]]),
    styles: { fontSize: 8 },
  })
  doc.save(`${fileBase}.pdf`)
}

export function DepartmentThemesPanel({ dashboard }: { dashboard: AnniversaryDashboard }) {
  const themes = dashboard.departmentReviewThemes
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null)
  if (!dashboard.capabilities.isSecretariat) return null

  const exportFile = async (format: "xlsx" | "pdf") => {
    setExporting(format)
    try {
      await exportAnniversaryThemes(themes, "departments", format)
      toast({ title: format === "xlsx" ? "Department themes exported to Excel." : "Department themes exported to PDF." })
    } catch (error) {
      toast({ title: "Export failed", description: (error as Error).message, variant: "destructive" })
    } finally {
      setExporting(null)
    }
  }

  return (
    <section aria-labelledby="department-theme-overview" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="department-theme-overview" className="font-festive text-2xl font-extrabold">🏢 Department themes ({themes.length})</h2>
          <p className="text-sm text-muted-foreground">View department candidates and the single theme each department has confirmed for QCC Management.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" disabled={!themes.length || exporting !== null} onClick={() => void exportFile("xlsx")}>
            {exporting === "xlsx" ? "Exporting…" : "📊 Export Excel"}
          </Button>
          <Button variant="outline" disabled={!themes.length || exporting !== null} onClick={() => void exportFile("pdf")}>
            {exporting === "pdf" ? "Exporting…" : "📄 Export PDF"}
          </Button>
        </div>
      </div>
      {themes.length === 0 ? (
        <EmptyNote emoji="🏢">No department theme candidates have been submitted yet.</EmptyNote>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {themes.map((theme) => <ThemeCard key={theme.id} theme={theme} />)}
        </div>
      )}
    </section>
  )
}

export function SecretariatPanel({
  dashboard,
  onSaved,
}: {
  dashboard: AnniversaryDashboard
  onSaved: () => Promise<unknown>
}) {
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null)
  const [celebrate, setCelebrate] = useState(false)
  const [recommendedOnly, setRecommendedOnly] = useState(false)
  const secretariat = dashboard.secretariat
  if (!secretariat) return null

  const themes = recommendedOnly
    ? secretariat.themes.filter((theme) => theme.status !== "forwarded")
    : secretariat.themes
  const selectedRegionalScopes = new Set(
    secretariat.themes
      .filter((theme) => theme.category !== "department" && ["recommended", "final"].includes(theme.status) && theme.regionScopeId)
      .map((theme) => theme.regionScopeId as string),
  )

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

  const exportFile = async (format: "xlsx" | "pdf") => {
    setExporting(format)
    try {
      await exportAnniversaryThemes(themes, "qcc-management", format)
      toast({ title: format === "xlsx" ? "Theme submissions exported to Excel." : "Theme submissions exported to PDF." })
    } catch (error) {
      toast({ title: "Export failed", description: (error as Error).message, variant: "destructive" })
    } finally {
      setExporting(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-festive text-2xl font-extrabold">
            {dashboard.capabilities.isCommittee
              ? `🏆 COCOBOD Committee decision (${secretariat.themes.length})`
              : `🏛️ Themes for QCC Management (${secretariat.themes.length})`}
          </h2>
          <p className="text-sm text-muted-foreground">
            QCC Management review deadline: {formatAccra(dashboard.period.review_deadline)}
          </p>
        </div>
        {dashboard.capabilities.isSecretariat && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                className="size-5 accent-leaf"
                checked={recommendedOnly}
                onChange={(event) => setRecommendedOnly(event.target.checked)}
              />
              🏅 Recommended only
            </label>
            <Button size="sm" variant="outline" disabled={!themes.length || exporting !== null} onClick={() => void exportFile("xlsx")}>
              {exporting === "xlsx" ? "Exporting…" : "📊 Export Excel"}
            </Button>
            <Button size="sm" variant="outline" disabled={!themes.length || exporting !== null} onClick={() => void exportFile("pdf")}>
              {exporting === "pdf" ? "Exporting…" : "📄 Export PDF"}
            </Button>
          </div>
        )}
      </div>

      {themes.length === 0 ? (
        <EmptyNote emoji="📬">
          Regional top-three selections and each department&apos;s official theme will arrive here.
        </EmptyNote>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {themes.map((theme) => (
            <ThemeCard key={theme.id} theme={theme} highlighted={theme.status === "final"}>
              {dashboard.capabilities.isSecretariat && theme.category !== "department" && theme.status === "forwarded" && selectedRegionalScopes.has(theme.regionScopeId || "") && (
                <p className="text-sm font-semibold text-muted-foreground">✅ QCC Management has already picked this region&apos;s theme for COCOBOD.</p>
              )}
              {theme.status !== "final" && !dashboard.finalTheme && !theme.contentHidden && (
                <div className="flex flex-wrap gap-2">
                  {dashboard.capabilities.isSecretariat && secretariat.reviewOpen && ["forwarded", "recommended"].includes(theme.status) &&
                    (theme.status === "recommended" || theme.category === "department" || !selectedRegionalScopes.has(theme.regionScopeId || "")) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void act(theme.status === "recommended" ? "unrecommend" : "recommend", theme.id)}
                    >
                      {theme.status === "recommended" ? "↩️ Remove QCC selection" : "🏅 Select for COCOBOD Committee"}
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
