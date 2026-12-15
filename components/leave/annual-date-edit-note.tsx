import { Info } from "lucide-react"

const NOTE_COPY = {
  "hr-office": "You can change annual leave dates for HOD-approved requests at any time. Dates lock once the HR Executive approves.",
  regional: "You can change regional annual leave dates at any time. Dates lock once the Regional Manager approves.",
} as const

type AnnualDateEditNoteProps = {
  variant: keyof typeof NOTE_COPY
}

export function AnnualDateEditNote({ variant }: AnnualDateEditNoteProps) {
  return (
    <aside
      aria-label="Annual leave date editing rule"
      className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm"
    >
      <Info className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden="true" />
      <p className="leading-6">{NOTE_COPY[variant]}</p>
    </aside>
  )
}
