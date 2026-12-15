import { useMemo, useState } from "react"
import { FileText, Search } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

export type FdRejectionRow = {
  id: string
  request_number?: string | null
  staff_full_name?: string | null
  loan_type_label?: string | null
  fd_score?: number | string | null
  fd_verification_memo?: string | null
  review_decision?: string | null
  accounts_reviewer_name?: string | null
  updated_at?: string | null
}

type FdRejectionMemoMonitorProps = {
  rows: FdRejectionRow[]
  threshold: number
  onOpenMemo: (loanId: string) => void
}

const FALLBACK_REASON = "FD score below the required threshold"

function formatRejectedOn(value?: string | null) {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
}

function formatScore(score?: number | string | null) {
  return score === null || score === undefined || score === "" ? "N/A" : `${score}%`
}

export function FdRejectionMemoMonitor({ rows, threshold, onOpenMemo }: FdRejectionMemoMonitorProps) {
  const [search, setSearch] = useState("")

  const visibleRows = useMemo(() => {
    const term = search.trim().toLowerCase()
    const newestFirst = [...rows].sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))
    if (!term) return newestFirst
    return newestFirst.filter((row) =>
      [row.request_number, row.staff_full_name, row.loan_type_label].some((value) => String(value || "").toLowerCase().includes(term)),
    )
  }, [rows, search])

  return (
    <Card>
      <CardHeader>
        <CardTitle>FD Rejection Memos</CardTitle>
        <CardDescription>
          Loans rejected because the FD score was below {threshold}%. Open a memo to see the copy sent to the staff member.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Badge variant="outline">{rows.length} rejected</Badge>
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <Input
              aria-label="Search FD rejections"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search request, staff or loan type"
              className="pl-9"
            />
          </div>
        </div>

        {visibleRows.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-slate-500">
            {rows.length === 0 ? "No FD rejections yet." : "No rejections match this search."}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Request</TableHead>
                  <TableHead>Staff</TableHead>
                  <TableHead>Loan type</TableHead>
                  <TableHead>FD score</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Reviewed by</TableHead>
                  <TableHead>Rejected on</TableHead>
                  <TableHead>
                    <span className="sr-only">Memo</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap font-medium">{row.request_number || "—"}</TableCell>
                    <TableCell>{row.staff_full_name || "Staff member"}</TableCell>
                    <TableCell>{row.loan_type_label || "—"}</TableCell>
                    <TableCell>
                      <Badge className="bg-rose-100 text-rose-800 hover:bg-rose-100">{formatScore(row.fd_score)}</Badge>
                    </TableCell>
                    <TableCell className="max-w-xs text-xs leading-5 text-slate-600">
                      {row.review_decision || row.fd_verification_memo || FALLBACK_REASON}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{row.accounts_reviewer_name || "—"}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{formatRejectedOn(row.updated_at)}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => onOpenMemo(row.id)}>
                        <FileText className="mr-1 h-4 w-4" aria-hidden="true" /> Open memo
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
