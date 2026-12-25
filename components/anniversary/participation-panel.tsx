"use client"

import { useState } from "react"
import useSWR from "swr"
import { Download } from "lucide-react"
import { Button } from "@/components/ui/button"
import { utils, writeFile } from "xlsx"
import { anniversaryFetcher, type AnniversaryParticipation } from "@/lib/anniversary"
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
  const { data, error } = useSWR<AnniversaryParticipation>("/api/anniversary/participation", anniversaryFetcher)
  const [region, setRegion] = useState("")
  const [department, setDepartment] = useState("")
  const [status, setStatus] = useState("")

  if (error) return <EmptyNote emoji="⚠️">{error.message}</EmptyNote>
  if (!data) return <p role="status" className="py-10 text-center text-muted-foreground">Counting the celebrations... 🎈</p>

  const of = (kind: string) => data.officers.filter((officer) => officer.kind === kind)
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

  const matchesStatus = (submitted: boolean) => !status || (status === "Submitted") === submitted
  const officers = data.officers.filter(
    (officer) =>
      (!region || displayRegionName(officer.region) === region) &&
      (!department || officer.department === department) &&
      matchesStatus(officer.submitted),
  )
  const departments = data.departments.filter(
    (item) => (!department || item.name === department) && matchesStatus(item.forwarded),
  )
  const allDepartmentHeads = data.departmentHeads || []
  const departmentHeads = allDepartmentHeads.filter(
    (head) =>
      (!region || displayRegionName(head.region) === region) &&
      (!department || head.department === department) &&
      matchesStatus(head.departmentForwarded),
  )
  type ParticipantRow = {
    id: string
    employeeId: string
    name: string
    roles: string[]
    region: string
    district: string
    department: string
    officerSubmitted: boolean | null
    departmentForwarded: boolean | null
  }
  const participantRowsById = new Map<string, ParticipantRow>()
  for (const officer of officers) {
    participantRowsById.set(officer.id, {
      id: officer.id,
      employeeId: officer.employeeId,
      name: officer.name,
      roles: [KIND_LABELS[officer.kind]],
      region: officer.region,
      district: officer.district,
      department: officer.department,
      officerSubmitted: officer.submitted,
      departmentForwarded: null,
    })
  }
  for (const head of departmentHeads) {
    const existing = participantRowsById.get(head.id)
    if (existing) {
      if (!existing.roles.includes("Department Head")) existing.roles.push("Department Head")
      if (!existing.employeeId) existing.employeeId = head.employeeId
      existing.department = head.department
      existing.departmentForwarded = head.departmentForwarded
    } else {
      participantRowsById.set(head.id, {
        id: head.id,
        employeeId: head.employeeId,
        name: head.name,
        roles: ["Department Head"],
        region: head.region,
        district: "",
        department: head.department,
        officerSubmitted: null,
        departmentForwarded: head.departmentForwarded,
      })
    }
  }
  const participants = Array.from(participantRowsById.values()).sort(
    (a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name),
  )
  const participantStatus = (participant: ParticipantRow) => {
    const statuses: string[] = []
    if (participant.officerSubmitted !== null) {
      statuses.push(`Theme: ${participant.officerSubmitted ? "Submitted" : "Outstanding"}`)
    }
    if (participant.departmentForwarded !== null) {
      statuses.push(`Department theme: ${participant.departmentForwarded ? "Forwarded" : "Outstanding"}`)
    }
    return statuses.join(" · ")
  }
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
        "Theme Submission": officer.submitted ? "Submitted" : "Outstanding",
        "Department Theme": "Not applicable",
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
          "Department Theme": head.departmentForwarded ? "Forwarded" : "Outstanding",
        })
      }
    }

    const rows = Array.from(rowsByProfile.values()).sort(
      (a, b) => a.Region.localeCompare(b.Region) || a.Department.localeCompare(b.Department) || a.Name.localeCompare(b.Name),
    )
    const worksheet = utils.json_to_sheet(rows, {
      header: ["Staff Number", "Name", "Participant Type", "Portal Role", "Position", "Region", "District", "Department", "Theme Submission", "Department Theme"],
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

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="grid flex-1 gap-3 sm:grid-cols-3">
          <Filter id="filter-region" label="📍 Region" value={region} onChange={setRegion} options={unique([...data.officers.map((officer) => displayRegionName(officer.region)), ...allDepartmentHeads.map((head) => displayRegionName(head.region))])} />
          <Filter id="filter-department" label="🏢 Department" value={department} onChange={setDepartment} options={unique(data.departments.map((d) => d.name))} />
          <Filter id="filter-status" label="📋 Submission status" value={status} onChange={setStatus} options={["Submitted", "Outstanding"]} />
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={exportParticipantsToExcel}
          disabled={officers.length === 0 && departmentHeads.length === 0}
          className="shrink-0"
        >
          <Download data-icon="inline-start" />
          Export participants (.xlsx)
        </Button>
      </div>

      <div className="max-h-96 overflow-auto rounded-2xl border border-border bg-card">
        <table className="w-full min-w-[44rem] text-left text-sm">
          <caption className="sr-only">Anniversary participant submission status</caption>
          <thead className="sticky top-0 bg-cocoa text-cream">
            <tr>
              {["Participant", "Role", "Region", "District", "Department", "Status"].map((heading) => (
                <th key={heading} scope="col" className="px-4 py-3 font-semibold">
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {participants.map((participant) => (
              <tr key={participant.id} className="border-t border-border">
                <td className="px-4 py-2 font-medium">{participant.name}</td>
                <td className="px-4 py-2">{participant.roles.join(" / ")}</td>
                <td className="px-4 py-2">{displayRegionName(participant.region)}</td>
                <td className="px-4 py-2">{participant.district || "—"}</td>
                <td className="px-4 py-2">{participant.department}</td>
                <td className="whitespace-nowrap px-4 py-2">{participantStatus(participant)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {participants.length === 0 && <p className="p-4 text-sm text-muted-foreground">No participants match these filters.</p>}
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
