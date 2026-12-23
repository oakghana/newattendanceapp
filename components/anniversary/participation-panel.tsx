"use client"

import { useState } from "react"
import useSWR from "swr"
import { anniversaryFetcher, type AnniversaryParticipation } from "@/lib/anniversary"
import { EmptyNote } from "./festive"

const KIND_LABELS = { district: "District Officer", regional_hr: "Regional HR", regional_manager: "Regional Manager" }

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
      (!region || officer.region === region) &&
      (!department || officer.department === department) &&
      matchesStatus(officer.submitted),
  )
  const departments = data.departments.filter(
    (item) => (!department || item.name === department) && matchesStatus(item.forwarded),
  )
  const unique = (values: string[]) => Array.from(new Set(values)).sort()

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
          <strong>Awaiting Regional Manager approval:</strong> {data.awaitingApproval.join(", ")}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <Filter id="filter-region" label="📍 Region" value={region} onChange={setRegion} options={unique(data.officers.map((o) => o.region))} />
        <Filter id="filter-department" label="🏢 Department" value={department} onChange={setDepartment} options={unique(data.departments.map((d) => d.name))} />
        <Filter id="filter-status" label="📋 Submission status" value={status} onChange={setStatus} options={["Submitted", "Outstanding"]} />
      </div>

      <div className="max-h-96 overflow-auto rounded-2xl border border-border bg-card">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <caption className="sr-only">Officer participation</caption>
          <thead className="sticky top-0 bg-cocoa text-cream">
            <tr>
              {["Officer", "Role", "Region", "Department", "Status"].map((heading) => (
                <th key={heading} scope="col" className="px-4 py-3 font-semibold">
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {officers.map((officer) => (
              <tr key={officer.id} className="border-t border-border">
                <td className="px-4 py-2 font-medium">{officer.name}</td>
                <td className="px-4 py-2">{KIND_LABELS[officer.kind]}</td>
                <td className="px-4 py-2">{officer.region}</td>
                <td className="px-4 py-2">{officer.department}</td>
                <td className="whitespace-nowrap px-4 py-2">{officer.submitted ? "✅ Submitted" : "⏳ Outstanding"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {officers.length === 0 && <p className="p-4 text-sm text-muted-foreground">No officers match these filters.</p>}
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
