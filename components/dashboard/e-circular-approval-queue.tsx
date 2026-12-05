"use client"

import { CheckCheck, FileText, Pencil, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"

export type PendingCircular = {
  id: string
  title: string
  commentary: string | null
  file_name: string
  audience_roles?: string[]
  is_downloadable: boolean
  submitted_at: string | null
  publisher_name?: string
  publisher_position?: string
}

type EcircularApprovalQueueProps = {
  items: PendingCircular[]
  busyId: string | null
  onEdit: (item: PendingCircular) => void
  onReview: (item: PendingCircular, decision: "approve" | "reject") => void
}

export function EcircularApprovalQueue({ items, busyId, onEdit, onReview }: EcircularApprovalQueueProps) {
  if (!items.length) return null

  return (
    <section aria-labelledby="circular-approval-heading" className="space-y-3 rounded-2xl border border-amber-400/30 bg-slate-900 p-4">
      <div className="space-y-1">
        <h2 id="circular-approval-heading" className="text-lg font-semibold text-amber-200">Awaiting approval</h2>
        <p className="text-sm text-slate-400">Review or edit these circulars, then approve them to post to their audience. Staff cannot see them until they are approved.</p>
      </div>
      <ul className="space-y-3">
        {items.map((item) => {
          const isBusy = busyId === item.id
          return (
            <li key={item.id}>
              <Card className="border-slate-800 bg-slate-950 text-slate-100">
                <CardContent className="flex flex-col gap-4 p-4 md:flex-row md:items-center md:justify-between">
                  <div className="min-w-0 space-y-1">
                    <h3 className="font-semibold">{item.title}</h3>
                    {item.commentary && <p className="line-clamp-2 text-sm text-slate-400">{item.commentary}</p>}
                    <p className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
                      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{item.file_name}</span>
                      <span aria-hidden="true">·</span>
                      <span>Submitted by {item.publisher_name || "HR Records"} ({item.publisher_position || "HR Records"})</span>
                      {item.submitted_at && <span>· {new Date(item.submitted_at).toLocaleDateString()}</span>}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={() => onEdit(item)} className="border-slate-700 bg-transparent text-slate-200 hover:bg-slate-800">
                      <Pencil className="mr-2 h-4 w-4" /> Edit
                    </Button>
                    <Button type="button" size="sm" disabled={isBusy} onClick={() => onReview(item, "approve")} className="bg-emerald-500 text-slate-950 hover:bg-emerald-400">
                      <CheckCheck className="mr-2 h-4 w-4" /> Approve and post
                    </Button>
                    <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={() => onReview(item, "reject")} className="border-rose-500/40 bg-transparent text-rose-300 hover:bg-rose-500/10">
                      <X className="mr-2 h-4 w-4" /> Reject
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
