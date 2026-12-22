"use client"

import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useToast } from "@/hooks/use-toast"

interface PermanentMemoCcEditorProps {
  recipients: string[]
  canEdit: boolean
  updatedAt?: string | null
  updatedByName?: string | null
  onSave: (recipients: string[]) => Promise<void>
}

export function PermanentMemoCcEditor({ recipients, canEdit, updatedAt, updatedByName, onSave }: PermanentMemoCcEditorProps) {
  const { toast } = useToast()
  const inputId = useId()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState("")
  const [saving, setSaving] = useState(false)

  const openEditor = () => {
    setDraft(recipients.join("\n"))
    setOpen(true)
  }

  const save = async () => {
    const nextRecipients = draft
      .split(/\r?\n/)
      .map((recipient) => recipient.replace(/\s+/g, " ").trim())
      .filter(Boolean)
    if (nextRecipients.length > 30 || nextRecipients.some((recipient) => recipient.length > 120)) {
      toast({
        title: "CC list is too long",
        description: "Use at most 30 recipients, with no recipient longer than 120 characters.",
        variant: "destructive",
      })
      return
    }

    setSaving(true)
    try {
      await onSave(nextRecipients)
      setOpen(false)
      toast({ title: "Permanent CC list updated", description: "The new list will be used for leave memos." })
    } catch (error) {
      toast({
        title: "Could not update permanent CC list",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs font-semibold text-slate-700">Permanent CC List</Label>
        {canEdit && (
          <Button type="button" size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={openEditor}>
            Edit list
          </Button>
        )}
      </div>
      <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 whitespace-pre-line">
        {recipients.length ? recipients.join("\n") : "No permanent CC recipients configured."}
      </div>
      {(updatedAt || updatedByName) && (
        <p className="text-[11px] text-slate-500">
          {updatedByName ? `Last updated by ${updatedByName}` : "Last updated"}
          {updatedAt ? ` · ${new Date(updatedAt).toLocaleString()}` : ""}
        </p>
      )}

      {canEdit && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Edit permanent leave memo CC list</DialogTitle>
              <DialogDescription>
                This shared list is included on leave memos. Enter one position or recipient per line; edits apply to new and existing memo PDFs.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor={inputId}>Permanent CC recipients</Label>
              <Textarea
                id={inputId}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={8}
                maxLength={4000}
                placeholder="Managing Director\nDeputy Director-HR"
                className="resize-y"
              />
              <p className="text-xs text-muted-foreground">Up to 30 entries, one per line. You can remove any position that should no longer be copied.</p>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
              <Button type="button" onClick={() => void save()} disabled={saving}>
                {saving ? "Saving…" : "Save permanent CC list"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
