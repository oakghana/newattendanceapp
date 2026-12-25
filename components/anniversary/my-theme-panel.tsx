"use client"

import type React from "react"
import { useRef, useState } from "react"
import { useSWRConfig } from "swr"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/hooks/use-toast"
import {
  ANNIVERSARY_STATUS_KEY,
  SUCCESS_DETAIL,
  SUCCESS_MESSAGE,
  anniversaryRequest,
  formatAccra,
  type AnniversaryDashboard,
  type AnniversaryTheme,
} from "@/lib/anniversary"
import { Confetti, EmptyNote, ThemeCard, festiveFont } from "./festive"

const INSPIRATION = ["🏆 Our achievements", "🤝 Farmers and stakeholders", "🌱 Sustainability", "🚀 The next 80 years"]

export function MyThemePanel({
  dashboard,
  userId,
  mode,
  autoFocus,
  onSaved,
}: {
  dashboard: AnniversaryDashboard
  userId: string
  mode: "personal" | "department"
  autoFocus: boolean
  onSaved: () => Promise<unknown>
}) {
  const { mutate } = useSWRConfig()
  const { capabilities, me } = dashboard
  const isDepartment = mode === "department"
  const submission = (isDepartment ? dashboard.departmentSubmission : dashboard.submission) ?? {
    state: "closed" as const,
    deadline: null,
    canWrite: false,
    blockedReason: "Your profile is not eligible for department submissions.",
  }
  const myThemes = isDepartment ? dashboard.departmentThemes : dashboard.myThemes
  const departmentTheme = isDepartment ? myThemes.find((theme) => ["forwarded", "recommended", "final"].includes(theme.status)) : undefined
  const departmentDraft = isDepartment ? myThemes.find((theme) => theme.authorId === userId && theme.status === "draft") : undefined
  const departmentLocked = Boolean(departmentTheme)
  const submissionLockedByAnotherUser = departmentLocked

  const [editing, setEditing] = useState<AnniversaryTheme | null>(departmentLocked ? null : departmentDraft ?? null)
  const [title, setTitle] = useState(editing?.title ?? "")
  const [description, setDescription] = useState(editing?.description ?? "")
  const [busy, setBusy] = useState(false)
  const [celebrate, setCelebrate] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)

  const reset = () => {
    setEditing(null)
    setTitle("")
    setDescription("")
  }

  const refresh = async () => {
    await onSaved()
    await mutate((key) => typeof key === "string" && key.startsWith(ANNIVERSARY_STATUS_KEY))
  }

  const save = async (intent: "draft" | "submit") => {
    if (title.trim().length < 5) {
      toast({ title: "✏️ Add a little more", description: "Your theme needs at least 5 characters.", variant: "destructive" })
      titleRef.current?.focus()
      return
    }
    if (
      intent === "submit" &&
      isDepartment &&
      !window.confirm("Submit this as a theme candidate for your department? An HOD will select one candidate to forward to the Secretariat.")
    ) {
      return
    }
    setBusy(true)
    try {
      const result = await anniversaryRequest("/api/anniversary/themes", "POST", {
        id: editing?.id,
        category: isDepartment ? "department" : capabilities.kind,
        title,
        description,
        intent,
      })
      await refresh()
      if (result.status === "draft") {
        toast({ title: "💾 Draft saved", description: "Remember to submit it before the deadline." })
        if (!isDepartment) reset()
      } else {
        setCelebrate(true)
        reset()
      }
    } catch (error) {
      toast({ title: "Could not save", description: (error as Error).message, variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (theme: AnniversaryTheme) => {
    if (!window.confirm(`Delete the draft "${theme.title}"?`)) return
    setBusy(true)
    try {
      const category = isDepartment ? "department" : theme.category
      await anniversaryRequest(`/api/anniversary/themes?id=${theme.id}&category=${category}`, "DELETE")
      if (editing?.id === theme.id) reset()
      await refresh()
    } catch (error) {
      toast({ title: "Could not delete", description: (error as Error).message, variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }

  const startEditing = (theme: AnniversaryTheme) => {
    setEditing(theme)
    setTitle(theme.title)
    setDescription(theme.description)
    titleRef.current?.focus()
  }

  const selectDepartmentTheme = async (theme: AnniversaryTheme) => {
    if (!window.confirm(`Select “${theme.title}” as your department's one official theme for the Secretariat?`)) return
    setBusy(true)
    try {
      await anniversaryRequest("/api/anniversary/review", "POST", {
        action: "select_department",
        themeId: theme.id,
      })
      await refresh()
      toast({ title: "🏛️ Department theme selected", description: "This is now your department's official theme for the Secretariat." })
    } catch (error) {
      toast({ title: "Theme not selected", description: (error as Error).message, variant: "destructive" })
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const submitForm = (event: React.FormEvent) => {
    event.preventDefault()
    void save("submit")
  }

  const details = [
    { emoji: "👤", value: me.name },
    { emoji: "🆔", value: me.employeeId },
    { emoji: "💼", value: me.position },
    { emoji: "🏢", value: me.department },
    { emoji: "📍", value: me.region },
  ].filter((item) => item.value)

  return (
    <div className="flex flex-col gap-6">
      {isDepartment && !departmentLocked && (
        <p role="note" className="rounded-xl border border-gold bg-cream px-4 py-3 text-sm text-cocoa">
          HODs can submit candidate themes. Discuss them together, then confirm one official department theme here for the Secretariat.
        </p>
      )}
      {submission.blockedReason && <EmptyNote emoji="🛠️">{submission.blockedReason}</EmptyNote>}

      {submission.canWrite && !submissionLockedByAnotherUser && (
        <form onSubmit={submitForm} className="flex flex-col gap-5 rounded-3xl border-2 border-gold bg-card p-5 shadow-lg sm:p-7">
          <div className="flex flex-col gap-2">
            <h2 className="font-festive text-2xl font-extrabold">
              {editing ? "✏️ Polish your theme" : isDepartment ? "🏢 Your department's theme" : "💡 Share your big idea"}
            </h2>
            <ul className="flex flex-wrap gap-2" aria-label="Your staff details">
              {details.map((item) => (
                <li key={item.emoji} className="rounded-full bg-cream px-3 py-1 text-xs font-medium text-cocoa">
                  <span aria-hidden="true">{item.emoji} </span>
                  {item.value}
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="anniversary-title">Your proposed theme</Label>
            <Input
              id="anniversary-title"
              ref={titleRef}
              autoFocus={autoFocus}
              value={title}
              maxLength={150}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="e.g. 80 Years of Quality: Growing Ghana's Golden Future"
              className="h-14 font-festive text-lg font-bold md:text-lg"
            />
            <p className="text-right text-xs text-muted-foreground">{title.length}/150</p>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="anniversary-description">Why this theme? (optional)</Label>
            <Textarea
              id="anniversary-description"
              value={description}
              maxLength={1500}
              rows={4}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Tell us the story behind your words 💬"
            />
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Think about:
              {INSPIRATION.map((idea) => (
                <span key={idea} className="rounded-full border border-border px-2 py-0.5">
                  {idea}
                </span>
              ))}
            </p>
          </div>

          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            {editing && !isDepartment && (
              <Button type="button" variant="ghost" onClick={reset} disabled={busy}>
                Cancel
              </Button>
            )}
            {editing?.status !== "submitted" && (
              <Button type="button" variant="outline" onClick={() => void save("draft")} disabled={busy}>
                💾 Save draft
              </Button>
            )}
            <Button type="submit" size="lg" disabled={busy} className="bg-leaf font-festive text-base font-bold text-cream hover:bg-leaf/90">
              {busy
                ? "Saving..."
                : isDepartment
                  ? "📨 Submit department theme"
                  : editing?.status === "submitted"
                    ? "💚 Update my theme"
                    : "🚀 Submit my theme"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Saved drafts do not count as submissions. Deadline: {formatAccra(submission.deadline)}.
          </p>
        </form>
      )}

      {departmentLocked && (
        <p role="status" className="rounded-2xl bg-leaf px-5 py-4 font-semibold text-cream">
          🎊 Your department&apos;s official theme has been sent to QCC Management and is now locked.
        </p>
      )}

      <section aria-labelledby="my-themes-heading" className="flex flex-col gap-3">
        <h2 id="my-themes-heading" className="font-festive text-xl font-extrabold">
          {isDepartment ? "📜 Department submission" : "📜 My themes"}
        </h2>
        {myThemes.length === 0 ? (
          <EmptyNote emoji="🌱">Nothing here yet. Every great celebration starts with one idea.</EmptyNote>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {myThemes.map((theme) => (
              <ThemeCard key={theme.id} theme={theme}>
                {isDepartment && !departmentLocked && theme.status === "submitted" && submission.canWrite && (
                  <Button size="sm" onClick={() => void selectDepartmentTheme(theme)} disabled={busy} className="bg-leaf text-cream hover:bg-leaf/90">
                    ✅ Confirm for Secretariat
                  </Button>
                )}
                {submission.canWrite && theme.authorId === userId && ["draft", "submitted"].includes(theme.status) && (
                  <div className="flex gap-2">
                    {!isDepartment && (
                      <Button size="sm" variant="outline" onClick={() => startEditing(theme)} disabled={busy}>
                        ✏️ Edit
                      </Button>
                    )}
                    {theme.status === "draft" && (
                      <Button size="sm" variant="ghost" onClick={() => void remove(theme)} disabled={busy}>
                        🗑️ Delete draft
                      </Button>
                    )}
                  </div>
                )}
              </ThemeCard>
            ))}
          </div>
        )}
      </section>

      {celebrate && <Confetti />}
      <Dialog open={celebrate} onOpenChange={setCelebrate}>
        <DialogContent className={`${festiveFont.variable} z-[110] border-2 border-gold bg-cream text-center text-cocoa`}>
          <span aria-hidden="true" className="text-6xl">
            🎉🍫🎊
          </span>
          <DialogTitle className="text-balance font-festive text-2xl font-extrabold leading-tight">
            {SUCCESS_MESSAGE}
          </DialogTitle>
          <DialogDescription className="text-base leading-relaxed text-cocoa">{SUCCESS_DETAIL}</DialogDescription>
          <Button onClick={() => setCelebrate(false)} className="bg-leaf font-festive font-bold text-cream hover:bg-leaf/90">
            Hooray! 🥳
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  )
}
