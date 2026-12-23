"use client"

import { useEffect, useState } from "react"
import Image from "next/image"
import {
  CLOSED_DETAIL,
  CLOSED_TITLE,
  formatAccra,
  submissionDeadline,
  type AnniversaryDashboard,
} from "@/lib/anniversary"

function Countdown({ until }: { until: string }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const remaining = Math.max(0, new Date(until).getTime() - now)
  const units = [
    { label: "Days", value: Math.floor(remaining / 86_400_000) },
    { label: "Hours", value: Math.floor(remaining / 3_600_000) % 24 },
    { label: "Mins", value: Math.floor(remaining / 60_000) % 60 },
    { label: "Secs", value: Math.floor(remaining / 1000) % 60 },
  ]

  return (
    <div className="flex gap-2" role="timer" aria-label={`Time left until ${formatAccra(until)}`}>
      {units.map((unit) => (
        <div key={unit.label} className="flex w-16 flex-col items-center rounded-xl bg-cream py-2 text-cocoa">
          <span className="font-festive text-2xl font-extrabold tabular-nums leading-none">{unit.value}</span>
          <span className="text-xs">{unit.label}</span>
        </div>
      ))}
    </div>
  )
}

const JOURNEY = [
  { emoji: "✍️", title: "Share your theme" },
  { emoji: "🏢", title: "Departments choose one" },
  { emoji: "🌟", title: "Regions pick their top three" },
  { emoji: "🏛️", title: "QCC Management picks their best theme to COCOBOD" },
  { emoji: "🏆", title: "COCOBOD committee chooses the winner" },
]

export function AnniversaryHero({ dashboard }: { dashboard: AnniversaryDashboard }) {
  const { state, deadline } = dashboard.submission
  const { period } = dashboard
  const audienceDeadlines = [
    { label: "District Officers", value: submissionDeadline(period, "district") },
    { label: "Departments", value: submissionDeadline(period, "department") },
    { label: "Regional Offices / Ports", value: submissionDeadline(period, "regional_manager") },
  ]

  return (
    <header className="overflow-hidden rounded-3xl bg-cocoa text-cream shadow-xl">
      <div className="relative">
        <Image
          src="/images/anniversary-hero.png"
          alt=""
          fill
          priority
          sizes="(min-width: 1024px) 1100px, 100vw"
          className="object-cover object-right"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-cocoa via-cocoa/85 to-cocoa/20" />
        <div className="relative flex max-w-2xl flex-col gap-4 p-6 sm:p-10">
          <p className="w-fit rounded-full bg-gold px-3 py-1 text-sm font-bold text-cocoa">
            🎉 COCOBOD · 1947 – 2027
          </p>
          <h1 className="flex flex-col font-festive font-extrabold leading-none">
            <span className="text-8xl text-gold sm:text-9xl">
              80<span className="align-top text-4xl sm:text-5xl">th</span>
            </span>{" "}
            <span className="text-balance text-3xl sm:text-4xl">Anniversary Theme</span>
          </h1>
          <p className="text-pretty text-base leading-relaxed sm:text-lg">
            Your words could become the voice of our 80th year. Celebrate our farmers, our achievements and
            the future we are growing together 🌱🍫✨
          </p>

          {state === "open" && deadline && (
            <div className="flex flex-col gap-3">
              <p className="font-festive text-lg font-bold">📅 Submission Deadline: {formatAccra(deadline)}</p>
              <Countdown until={deadline} />
            </div>
          )}
          {state === "scheduled" && (
            <p className="rounded-xl bg-cream px-4 py-3 font-semibold text-cocoa">
              🗓️ Submissions open on {formatAccra(period.opens_at)} and close on {formatAccra(deadline)}.
            </p>
          )}
          {state === "unscheduled" && (
            <p className="rounded-xl bg-cream px-4 py-3 font-semibold text-cocoa">
              ⏳ The Secretariat will announce the submission dates soon. Start thinking of your winning words!
            </p>
          )}
          {state === "closed" && (
            <div className="rounded-xl bg-cream px-4 py-3 text-cocoa">
              <p className="font-festive font-extrabold">🔒 {CLOSED_TITLE}</p>
              <p className="text-sm">{CLOSED_DETAIL} 🙏</p>
            </div>
          )}
          {audienceDeadlines.some((item) => item.value) && (
            <aside aria-labelledby="anniversary-deadline-guide" className="rounded-xl border border-gold/40 bg-cream px-4 py-3 text-cocoa">
              <p id="anniversary-deadline-guide" className="font-bold">Submission deadline guide</p>
              <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-3">
                {audienceDeadlines.map((item) => (
                  <li key={item.label}>
                    <span className="font-semibold">{item.label}:</span> {formatAccra(item.value)}
                  </li>
                ))}
              </ul>
            </aside>
          )}
        </div>
      </div>

      <ol className="grid grid-cols-2 gap-px bg-gold/30 md:grid-cols-5">
        {JOURNEY.map((step) => (
          <li key={step.title} className="flex items-center gap-3 bg-leaf px-4 py-3">
            <span aria-hidden="true" className="text-2xl">
              {step.emoji}
            </span>
            <span className="font-festive text-sm font-bold leading-tight sm:text-base">{step.title}</span>
          </li>
        ))}
      </ol>
    </header>
  )
}
