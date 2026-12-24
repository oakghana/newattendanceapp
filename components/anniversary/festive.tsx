"use client"

import type React from "react"
import { LockKeyhole } from "lucide-react"
import { Baloo_2 } from "next/font/google"
import { STATUS_LABELS, type AnniversaryTheme, type ThemeStatus } from "@/lib/anniversary"
import { cn } from "@/lib/utils"

export const festiveFont = Baloo_2({ subsets: ["latin"], variable: "--font-anniversary", display: "swap" })

const CONFETTI_COLORS = ["bg-gold", "bg-leaf", "bg-pod", "bg-cocoa"]

export function Confetti({ pieces = 80 }: { pieces?: number }) {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[130] overflow-hidden">
      {Array.from({ length: pieces }, (_, index) => (
        <span
          key={index}
          className={cn(
            "absolute top-0 block h-3 w-2 rounded-sm opacity-0",
            CONFETTI_COLORS[index % CONFETTI_COLORS.length],
          )}
          style={
            {
              left: `${(index * 37) % 100}%`,
              "--drift": `${((index * 53) % 160) - 80}px`,
              animation: `anniversary-confetti ${2.4 + (index % 7) * 0.3}s ${(index % 14) * 0.1}s ease-in forwards`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  )
}

const SOURCE_LABELS: Record<AnniversaryTheme["category"], string> = {
  district: "District Officer",
  regional_hr: "Regional HR",
  regional_manager: "Regional Manager",
  department: "Department",
}

const STATUS_STYLES: Record<ThemeStatus, string> = {
  draft: "bg-muted text-foreground",
  submitted: "bg-cream text-cocoa border border-gold",
  shortlisted: "bg-gold text-cocoa",
  forwarded: "bg-leaf text-cream",
  recommended: "bg-pod text-cream",
  final: "bg-cocoa text-gold",
}

export function StatusChip({ status }: { status: ThemeStatus }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-full px-3 py-1 text-xs font-semibold", STATUS_STYLES[status])}>
      {STATUS_LABELS[status]}
    </span>
  )
}

export function ThemeCard({
  theme,
  highlighted,
  children,
}: {
  theme: AnniversaryTheme
  highlighted?: boolean
  children?: React.ReactNode
}) {
  return (
    <article
      className={cn(
        "flex flex-col gap-3 rounded-2xl border bg-card p-4 shadow-sm transition-shadow hover:shadow-md sm:p-5",
        highlighted ? "border-gold bg-cream text-cocoa ring-2 ring-gold/40" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 flex-1 text-pretty break-words font-festive text-xl font-bold leading-snug">
          {theme.contentHidden ? theme.origin : <>&ldquo;{theme.title}&rdquo;</>}
        </h3>
        <StatusChip status={theme.status} />
      </div>
      {theme.contentHidden ? (
        <p className="text-sm leading-relaxed opacity-80">
          <LockKeyhole aria-hidden="true" className="mr-1 inline size-4" />
          This department has submitted a theme. Full details are visible only to this department and designated reviewers.
        </p>
      ) : (
        <>
          {theme.description && (
            <p className="whitespace-pre-line break-words text-sm leading-relaxed opacity-80">{theme.description}</p>
          )}
          <p className="text-sm opacity-70">
            <span aria-hidden="true">👤 </span>
            {theme.authorName} · {SOURCE_LABELS[theme.category]} · {theme.origin}
          </p>
        </>
      )}
      {children}
    </article>
  )
}

export function EmptyNote({ emoji, children }: { emoji: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-gold bg-cream px-6 py-10 text-center text-cocoa">
      <span aria-hidden="true" className="text-4xl" style={{ animation: "anniversary-bob 3s ease-in-out infinite" }}>
        {emoji}
      </span>
      <p className="max-w-md text-pretty text-sm leading-relaxed">{children}</p>
    </div>
  )
}
