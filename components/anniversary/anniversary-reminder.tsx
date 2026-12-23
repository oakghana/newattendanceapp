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
  const { data } = useSWR<AnniversaryStatus>(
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
    }
    window.addEventListener(ANNIVERSARY_CHECK_IN_EVENT, handleCheckIn)
    return () => window.removeEventListener(ANNIVERSARY_CHECK_IN_EVENT, handleCheckIn)
  }, [eligible])

  const regionalNotice = data?.regionalNotice

  useEffect(() => {
    if (!dismissKey || !regionalNotice || readFlag(`${dismissKey}:regional`)) return
    writeFlag(`${dismissKey}:regional`)
    toast({
      title: "🗳️ 80th Anniversary regional selection",
      description: regionalNotice,
      duration: 30_000,
      action: (
        <ToastAction asChild altText="Open regional selection">
          <a href={ANNIVERSARY_PATH}>Open</a>
        </ToastAction>
      ),
    })
  }, [dismissKey, regionalNotice])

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
            {checkInPrompt ? "🎊 Great check-in! Share your 80th Anniversary idea!" : "🎉 COCOBOD 80TH ANNIVERSARY"}
          </DialogTitle>
          <DialogDescription className="flex flex-col gap-2 text-sm leading-relaxed text-cocoa">
            <span className="font-festive text-lg font-bold text-leaf">
              Your Anniversary Theme Contribution Is Needed! 🌱
            </span>
            <span>
              As COCOBOD prepares to celebrate its 80th Anniversary, your ideas and contributions are important.
              You are invited to submit a meaningful anniversary theme that reflects COCOBOD&apos;s achievements,
              commitment to stakeholders and aspirations for the future.
            </span>
            <span>Please submit your proposed theme before the official deadline. 🍫✨</span>
          </DialogDescription>
          <p className="rounded-xl bg-gold px-3 py-2 text-sm font-bold">
            📅 Submission Deadline: {formatAccra(data?.deadline ?? null)}
          </p>
          <Button
            size="lg"
            onClick={() => {
              dismiss()
              router.push(`${ANNIVERSARY_PATH}?compose=1`)
            }}
            className="bg-leaf font-festive text-base font-bold text-cream hover:bg-leaf/90"
          >
            🟢 SUBMIT MY THEME NOW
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
