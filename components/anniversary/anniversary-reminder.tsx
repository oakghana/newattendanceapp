"use client"

import { useEffect, useState } from "react"
import Image from "next/image"
import { usePathname, useRouter } from "next/navigation"
import useSWR from "swr"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ToastAction } from "@/components/ui/toast"
import { toast } from "@/hooks/use-toast"
import {
  ANNIVERSARY_CHECK_IN_EVENT,
  ANNIVERSARY_PATH,
  ANNIVERSARY_STATUS_KEY,
  anniversaryFetcher,
  formatAccra,
  getAnniversaryCapabilities,
  type AnniversaryStatus,
} from "@/lib/anniversary"
import { createClient } from "@/lib/supabase/client"
import { Confetti, festiveFont } from "./festive"

async function loginSessionId() {
  const { data } = await createClient().auth.getSession()
  try {
    const payload = data.session!.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")
    return String(JSON.parse(atob(payload)).session_id || "session")
  } catch {
    return "session"
  }
}

function readFlag(key: string) {
  try {
    return window.localStorage.getItem(key) === "1"
  } catch {
    return false
  }
}

function writeFlag(key: string) {
  try {
    window.localStorage.setItem(key, "1")
  } catch {
    // Private browsing can block storage; the in-memory state still closes the popup.
  }
}

export function AnniversaryReminder({
  userId,
  role,
  departmentName,
  suppressed,
}: {
  userId: string
  role?: string | null
  departmentName?: string | null
  suppressed: boolean
}) {
  const capabilities = getAnniversaryCapabilities(role, departmentName)
  const eligible = capabilities.kind !== null || capabilities.departmentHod
  const pathname = usePathname()
  const router = useRouter()
  const [dismissKey, setDismissKey] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(true)
  const [checkInPrompt, setCheckInPrompt] = useState(false)
  const { data, mutate: refreshStatus } = useSWR<AnniversaryStatus>(
    eligible ? `${ANNIVERSARY_STATUS_KEY}?u=${userId}` : null,
    anniversaryFetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )

  useEffect(() => {
    if (!eligible) return
    void loginSessionId().then((sessionId) => {
      // Keyed by login session and date, so a new login or a new morning shows it again.
      const key = `anniversary-reminder:${userId}:${sessionId}:${new Date().toISOString().slice(0, 10)}`
      setDismissKey(key)
      setDismissed(readFlag(key))
    })
  }, [eligible, userId])

  useEffect(() => {
    if (!eligible) return
    const handleCheckIn = () => {
      setDismissed(false)
      setCheckInPrompt(true)
      void refreshStatus()
    }
    window.addEventListener(ANNIVERSARY_CHECK_IN_EVENT, handleCheckIn)
    return () => window.removeEventListener(ANNIVERSARY_CHECK_IN_EVENT, handleCheckIn)
  }, [eligible, refreshStatus])

  const regionalNotice = data?.regionalNotice

  useEffect(() => {
    if (!dismissKey || !regionalNotice || readFlag(`${dismissKey}:regional`)) return
    if (pathname === ANNIVERSARY_PATH || (data?.focus === "regional" && data.shouldRemind && !dismissed && !suppressed)) {
      writeFlag(`${dismissKey}:regional`)
      return
    }
    writeFlag(`${dismissKey}:regional`)
    toast({
      title: "🗳️ 80th Anniversary regional selection",
      description: regionalNotice,
      duration: 30_000,
      action: (
        <ToastAction asChild altText="Open regional selection">
          <a href={`${ANNIVERSARY_PATH}?compose=1&focus=regional`}>Open regional selection</a>
        </ToastAction>
      ),
    })
  }, [dismissKey, regionalNotice, data?.focus, data?.shouldRemind, dismissed, suppressed, pathname])

  const dismiss = () => {
    if (dismissKey) writeFlag(dismissKey)
    setDismissed(true)
    setCheckInPrompt(false)
  }

  const open =
    eligible && Boolean(data?.shouldRemind) && !dismissed && !suppressed && pathname !== ANNIVERSARY_PATH

  return (
    <>
      {open && <Confetti pieces={90} />}
      <Dialog open={open} onOpenChange={(next) => !next && dismiss()}>
      <DialogContent
        showCloseButton={false}
        className={`${festiveFont.variable} z-[110] max-h-[92dvh] gap-0 overflow-y-auto border-2 border-gold bg-cream p-0 text-center text-cocoa sm:max-w-md`}
      >
        <div className="relative h-36 shrink-0 sm:h-44">
          <Image src="/images/anniversary-hero.png" alt="" fill sizes="448px" className="object-cover object-right" />
        </div>
        <div className="flex flex-col gap-3 p-6">
          <div aria-hidden="true" className="flex items-center justify-center gap-4 text-4xl" style={{ animation: "anniversary-bob 3s ease-in-out infinite" }}>
            🎈 🫧 🎈
          </div>
          <DialogTitle className="font-festive text-2xl font-extrabold leading-tight">
            {checkInPrompt
              ? data?.focus === "regional"
                ? "🎈 Your region needs its top-three selection!"
                : data?.focus === "department"
                  ? "🎈 Confirm your department's theme!"
                  : "🎊 Great check-in! Share your 80th Anniversary idea!"
              : "🎉 COCOBOD 80TH ANNIVERSARY"}
          </DialogTitle>
          <DialogDescription className="flex flex-col gap-2 text-sm leading-relaxed text-cocoa">
            <span className="font-festive text-lg font-bold text-leaf">
              {data?.focus === "regional"
                ? "Your regional selection is needed! 🌟"
                : data?.focus === "department"
                  ? "Your department needs one official theme! 🏢"
                  : "Your Anniversary Theme Contribution Is Needed! 🌱"}
            </span>
            <span>
              {data?.focus === "regional"
                ? "Review the themes from your region and complete its next selection step for the COCOBOD 80th Anniversary."
                : data?.focus === "department"
                  ? "Review your department's candidate themes together and confirm the one official theme for the Secretariat."
                  : "Share a meaningful anniversary theme that reflects COCOBOD's achievements, commitment to stakeholders and aspirations for the future."}
            </span>
            <span>
              {data?.focus === "regional"
                ? data.regionalNotice || "Open your regional panel to continue the selection."
                : data?.focus === "department"
                  ? "Confirm one department theme before the departmental deadline."
                  : "Submit your proposed theme before the official deadline. 🍫✨"}
            </span>
          </DialogDescription>
          <p className="rounded-xl bg-gold px-3 py-2 text-sm font-bold">
            📅 Submission Deadline: {formatAccra(data?.deadline ?? null)}
          </p>
          <Button
            size="lg"
            onClick={() => {
              dismiss()
              router.push(`${ANNIVERSARY_PATH}?compose=1&focus=${data?.focus || "personal"}`)
            }}
            className="bg-leaf font-festive text-base font-bold text-cream hover:bg-leaf/90"
          >
            {data?.focus === "regional" ? "🌟 OPEN REGIONAL SELECTION" : data?.focus === "department" ? "🏢 CONFIRM DEPARTMENT THEME" : "🟢 SUBMIT MY THEME NOW"}
          </Button>
          <Button variant="ghost" onClick={dismiss} className="text-cocoa hover:bg-gold/20 hover:text-cocoa">
            ⚪ REMIND ME LATER
          </Button>
        </div>
      </DialogContent>
      </Dialog>
    </>
  )
}
