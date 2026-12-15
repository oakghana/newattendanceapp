import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

type OriginalDatesEditorProps = {
  requestId: string
  initialStart: string
  initialEnd: string
  saving: boolean
  onSave: (start: string, end: string) => void
}

export function OriginalDatesEditor({ requestId, initialStart, initialEnd, saving, onSave }: OriginalDatesEditorProps) {
  const [start, setStart] = useState(initialStart)
  const [end, setEnd] = useState(initialEnd)
  const hasChanges = start !== initialStart || end !== initialEnd
  const headingId = `original-dates-${requestId}`

  return (
    <section aria-labelledby={headingId} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="space-y-1">
        <h3 id={headingId} className="text-sm font-semibold text-slate-900">
          Original leave dates
        </h3>
        <p className="text-xs leading-5 text-slate-500">
          Correct the dates the staff member submitted. The adjustment reason below is saved with the change, and the staff member is notified.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`original-start-${requestId}`} className="text-xs font-semibold">
            Original start date
          </Label>
          <Input
            id={`original-start-${requestId}`}
            type="date"
            value={start}
            onChange={(event) => setStart(event.target.value)}
            className="h-9"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`original-end-${requestId}`} className="text-xs font-semibold">
            Original end date
          </Label>
          <Input
            id={`original-end-${requestId}`}
            type="date"
            value={end}
            onChange={(event) => setEnd(event.target.value)}
            className="h-9"
          />
        </div>
      </div>
      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={!hasChanges || saving} onClick={() => onSave(start, end)}>
          {saving ? "Saving..." : "Save original dates"}
        </Button>
      </div>
    </section>
  )
}
