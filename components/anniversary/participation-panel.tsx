"use client"

import { useState } from "react"
import useSWR from "swr"
import { Download } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/hooks/use-toast"
import { utils, writeFile } from "xlsx"
import { anniversaryFetcher, anniversaryRequest, type AnniversaryParticipation } from "@/lib/anniversary"
import { EmptyNote } from "./festive"

const KIND_LABELS = { district: "District Officer", regional_hr: "Regional HR", regional_manager: "Regional Manager" }

function displayRegionName(value: string) {
  const region = String(value || "").trim().replace(/\s+/g, " ")
  if (!region || /^no regional office$/i.test(region)) return "No region assigned"
  return region.replace(/\s+(?:regional\s+office|region)$/i, "").trim().split(/\s+/).slice(0, 2).join(" ")
}

function Filter({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string
  label: string
  value: string
  options: string[]
  onChange: (value: string) => void
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 rounded-md border border-input bg-background px-3 text-sm"
      >
        <option value="">All</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </div>
  )
}

export function ParticipationPanel() {
  const { data, error, mutate } = useSWR<AnniversaryParticipation>("/api/anniversary/participation", anniversaryFetcher)
  const [region, setRegion] = useState("")
  const [department, setDepartment] = useState("")
  const [status, setStatus] = useState("")
  const [search, setSearch] = useState("")
  const [pendingAccessId, setPendingAccessId] = useState<string | null>(null)

  if (error) return <EmptyNote emoji="⚠️">{error.message}</EmptyNote>
  if (!data) return <p role="status" className="py-10 text-center text-muted-foreground">Counting the celebrations... 🎈</p>

  const setSubmissionAccess = async (participantId: string, name: string, canSubmit: boolean) => {
    setPendingAccessId(participantId)
    try {
      await anniversaryRequest("/api/anniversary/participation/access", "POST", { userId: participantId, disabled: !canSubmit })
      await mutate()
      toast({
        title: canSubmit ? "Theme submissions turned on" : "Theme submissions turned off",
        description: canSubmit
          ? `${name} can submit themes again.`
          : `${name} can no longer add themes and is no longer counted as outstanding.`,
      })
    } catch (accessError) {
      toast({ title: "Could not update access", description: (accessError as Error).message, variant: "destructive" })
    } finally {
      setPendingAccessId(null)
    }
  }

  const of = (kind: string) => data.officers.filter((officer) => officer.kind === kind && !officer.participationDisabled)
  const done = (kind: string) => of(kind).filter((officer) => officer.submitted).length
  const stats = [
    { emoji: "👥", label: "Eligible District Officers", value: of("district").length },
    { emoji: "✅", label: "District Officers submitted", value: done("district") },
    { emoji: "⏳", label: "District Officers yet to submit", value: of("district").length - done("district") },
    { emoji: "🧑‍💼", label: "Regional HR Heads submitted", value: `${done("regional_hr")}/${of("regional_hr").length}` },
    { emoji: "🧭", label: "Regional Managers submitted", value: `${done("regional_manager")}/${of("regional_manager").length}` },
    { emoji: "🚀", label: "Departments forwarded", value: data.departments.filter((item) => item.forwarded).length },
    { emoji: "📌", label: "Departments yet to forward", value: data.departments.filter((item) => !item.forwarded).length },
    { emoji: "🗳️", label: "Regional shortlists awaiting approval", value: data.awaitingApproval.length },
  ]

  const matchesStatus = (submitted: boolean, disabled = false) =>
    !status || (!disabled && (status === "Submitted") === submitted)
  const normalizedSearch = search.trim().toLowerCase()
  const matchesSearch = (values: Array<string | null | undefined>) =>
    !normalizedSearch || values.some((value) => String(value || "").toLowerCase().includes(normalizedSearch))
  const officers = data.officers.filter(
    (officer) =>
      (!region || displayRegionName(officer.region) === region) &&
      (!department || officer.department === department) &&
      matchesStatus(officer.submitted, officer.participationDisabled) &&
      matchesSearch([officer.name, officer.employeeId, officer.region, displayRegionName(officer.region), officer.district, officer.department, officer.participationDisabled ? "turned off disabled" : officer.submitted ? "submitted" : "outstanding"]),
  )
  const departments = data.departments.filter(
    (item) => (!department || item.name === department) && matchesStatus(item.forwarded),
  )
  const allDepartmentHeads = data.departmentHeads || []
  const departmentHeads = allDepartmentHeads.filter(
    (head) =>
      (!region || displayRegionName(head.region) === region) &&
      (!department || head.department === department) &&
      matchesStatus(head.departmentForwarded, head.participationDisabled) &&
      matchesSearch([head.name, head.employeeId, head.region, displayRegionName(head.region), head.department, head.position, head.participationDisabled ? "turned off disabled" : head.departmentForwarded ? "forwarded" : "outstanding"]),
  )
  type ParticipantRow = {
    id: string
    employeeId: string
    name: string
    region: string
    district: string
    department: string
    officerSubmitted: boolean | null
    departmentForwarded: boolean | null
    participationDisabled: boolean
  }
  const participantRowsById = new Map<string, ParticipantRow>()
  for (const officer of officers) {
    participantRowsById.set(officer.id, {
      id: officer.id,
      employeeId: officer.employeeId,
      name: officer.name,
      region: officer.region,
      district: officer.district,
      department: officer.department,
      officerSubmitted: officer.submitted,
      departmentForwarded: null,
      participationDisabled: officer.participationDisabled,
    })
  }
  for (const head of departmentHeads) {
    const existing = participantRowsById.get(head.id)
    if (existing) {
      if (!existing.employeeId) existing.employeeId = head.employeeId
      existing.department = head.department
      existing.departmentForwarded = head.departmentForwarded
      existing.participationDisabled = existing.participationDisabled || head.participationDisabled
    } else {
      participantRowsById.set(head.id, {
        id: head.id,
        employeeId: head.employeeId,
        name: head.name,
        region: head.region,
        district: "",
        department: head.department,
        officerSubmitted: null,
        departmentForwarded: head.departmentForwarded,
        participationDisabled: head.participationDisabled,
      })
    }
  }
  const participants = Array.from(participantRowsById.values()).sort(
    (a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name),
  )
  const participantStatus = (participant: ParticipantRow) => {
    if (participant.participationDisabled) return "Submissions turned off"
    const statuses: string[] = []
    if (participant.officerSubmitted !== null) {
      statuses.push(`Theme: ${participant.officerSubmitted ? "Submitted" : "Outstanding"}`)
    }
    if (participant.departmentForwarded !== null) {
      statuses.push(`Department theme: ${participant.departmentForwarded ? "Forwarded" : "Outstanding"}`)
    }
    return statuses.join(" · ")
  }
  const visibleParticipants = participants
  const unique = (values: string[]) => Array.from(new Set(values)).sort()

  const exportParticipantsToExcel = () => {
    type ParticipantExportRow = {
      "Staff Number": string
      Name: string
      "Participant Type": string
      "Portal Role": string
      Position: string
      Region: string
      District: string
      Department: string
      "Theme Submission": string
      "Department Theme": string
      "Theme Submissions Allowed": string
    }
    const rowsByProfile = new Map<string, ParticipantExportRow>()

    for (const officer of officers) {
      rowsByProfile.set(officer.id, {
        "Staff Number": officer.employeeId,
        Name: officer.name,
        "Participant Type": "Anniversary Officer",
        "Portal Role": KIND_LABELS[officer.kind],
        Position: "",
        Region: officer.region,
        District: officer.district,
        Department: officer.department,
        "Theme Submission": officer.participationDisabled ? "Turned off" : officer.submitted ? "Submitted" : "Outstanding",
        "Department Theme": "Not applicable",
        "Theme Submissions Allowed": officer.participationDisabled ? "No" : "Yes",
      })
    }

    for (const head of departmentHeads) {
      const existing = rowsByProfile.get(head.id)
      if (existing) {
        existing["Participant Type"] = "Anniversary Officer and Department HOD"
        existing["Portal Role"] = `${existing["Portal Role"]} / Department HOD`
        existing.Position = head.position
        existing["Department Theme"] = head.departmentForwarded ? "Forwarded" : "Outstanding"
      } else {
        rowsByProfile.set(head.id, {
          "Staff Number": head.employeeId,
          Name: head.name,
          "Participant Type": "Department HOD",
          "Portal Role": head.role,
          Position: head.position,
          Region: head.region,
          District: "",
          Department: head.department,
          "Theme Submission": "Not applicable",
          "Department Theme": head.participationDisabled ? "Turned off" : head.departmentForwarded ? "Forwarded" : "Outstanding",
          "Theme Submissions Allowed": head.participationDisabled ? "No" : "Yes",
        })
      }
    }

    const rows = Array.from(rowsByProfile.values()).sort(
      (a, b) => a.Region.localeCompare(b.Region) || a.Department.localeCompare(b.Department) || a.Name.localeCompare(b.Name),
    )
    const worksheet = utils.json_to_sheet(rows, {
      header: ["Staff Number", "Name", "Participant Type", "Portal Role", "Position", "Region", "District", "Department", "Theme Submission", "Department Theme", "Theme Submissions Allowed"],
    })
    worksheet["!cols"] = [
      { wch: 16 },
      { wch: 32 },
      { wch: 34 },
      { wch: 26 },
      { wch: 30 },
      { wch: 28 },
      { wch: 30 },
      { wch: 28 },
      { wch: 20 },
      { wch: 20 },
      { wch: 24 },
    ]
    const workbook = utils.book_new()
    utils.book_append_sheet(workbook, worksheet, "Participants")
    writeFile(workbook, `80th-anniversary-participants-${new Date().toISOString().slice(0, 10)}.xlsx`)
  }

  return (
    <div className="flex flex-col gap-5">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className="flex flex-col-reverse justify-end gap-1 rounded-2xl border border-gold bg-cream p-4 text-cocoa">
            <dt className="text-sm leading-snug">{stat.label}</dt>
            <dd className="font-festive text-3xl font-extrabold">
              <span aria-hidden="true" className="mr-2 text-2xl">
                {stat.emoji}
              </span>
              {stat.value}
            </dd>
          </div>
        ))}
      </dl>
      {data.awaitingApproval.length > 0 && (
        <p className="text-sm">
          <strong>Awaiting Regional Manager approval:</strong> {unique(data.awaitingApproval.map(displayRegionName)).join(", ")}
        </p>
      )}

      <div className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Filter id="filter-region" label="📍 Region" value={region} onChange={setRegion} options={unique([...data.officers.map((officer) => displayRegionName(officer.region)), ...allDepartmentHeads.map((head) => displayRegionName(head.region))])} />
        <Filter id="filter-department" label="🏢 Department" value={department} onChange={setDepartment} options={unique(data.departments.map((d) => d.name))} />
        <Filter id="filter-status" label="📋 Submission status" value={status} onChange={setStatus} options={["Submitted", "Outstanding"]} />
        <div className="flex flex-col gap-1">
          <label htmlFor="participant-search" className="text-sm font-semibold">Search participants</label>
          <Input
            id="participant-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Name, staff number, district…"
            aria-label="Search participants by name, staff number, district, region, department or status"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={exportParticipantsToExcel}
          disabled={officers.length === 0 && departmentHeads.length === 0}
          className="w-full xl:w-auto"
        >
          <Download data-icon="inline-start" />
          Export participants (.xlsx)
        </Button>
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        Showing {visibleParticipants.length} of {participants.length} participants
        {participants.some((participant) => participant.participationDisabled) &&
          ` · ${participants.filter((participant) => participant.participationDisabled).length} with submissions turned off`}
      </p>
      <div className="max-h-96 overflow-auto rounded-2xl border border-border bg-card">
        <table className="w-full min-w-[46rem] text-left text-sm">
          <caption className="sr-only">Anniversary participant submission status, filtered by region, department, status and search</caption>
          <thead className="sticky top-0 bg-cocoa text-cream">
            <tr>
              {["Participant", "Region", "District", "Department", "Status", "Can submit"].map((heading) => (
                <th key={heading} scope="col" className="px-4 py-3 font-semibold">
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleParticipants.map((participant) => (
              <tr key={participant.id} className={participant.participationDisabled ? "border-t border-border text-muted-foreground" : "border-t border-border"}>
                <td className="px-4 py-2 font-medium">{participant.name}</td>
                <td className="px-4 py-2">{displayRegionName(participant.region)}</td>
                <td className="px-4 py-2">{participant.district || "—"}</td>
                <td className="px-4 py-2">{participant.department}</td>
                <td className="whitespace-nowrap px-4 py-2">{participantStatus(participant)}</td>
                <td className="px-4 py-2">
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={!participant.participationDisabled}
                      disabled={pendingAccessId === participant.id}
                      onCheckedChange={(canSubmit) => void setSubmissionAccess(participant.id, participant.name, canSubmit)}
                      aria-label={`Allow ${participant.name} to submit a theme`}
                    />
                    <span className="w-6 text-xs font-medium" aria-hidden="true">
                      {participant.participationDisabled ? "Off" : "On"}
                    </span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visibleParticipants.length === 0 && <p className="p-4 text-sm text-muted-foreground">No participants match these filters.</p>}
      </div>

      <section aria-labelledby="department-status-heading" className="flex flex-col gap-3">
        <h3 id="department-status-heading" className="font-festive text-lg font-bold">
          🏢 Departments
        </h3>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {departments.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm">
              <span className="font-medium">{item.name}</span>
              <span className="text-right">
                {item.forwarded ? "✅ Forwarded" : item.hasHead ? "⏳ Outstanding" : "⚠️ No HOD account"}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
