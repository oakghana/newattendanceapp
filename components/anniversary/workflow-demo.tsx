"use client"

import { useState } from "react"
import { InfoIcon, RotateCcw } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { AnniversaryTheme } from "@/lib/anniversary"
import { ThemeCard } from "./festive"

const departmentCandidates: AnniversaryTheme[] = [
  {
    id: "demo-dept-1",
    title: "80 Years of Quality, Growing Ghana's Future",
    description: "A sample department submission celebrating quality and future growth.",
    status: "submitted",
    category: "department",
    regionScopeId: null,
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo Department HOD 1",
    origin: "Demo Accounts Department",
  },
  {
    id: "demo-dept-2",
    title: "Rooted in Farmers, Rising for Tomorrow",
    description: "A sample candidate connecting farmer partnerships with a shared future.",
    status: "submitted",
    category: "department",
    regionScopeId: null,
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo Department HOD 2",
    origin: "Demo Accounts Department",
  },
  {
    id: "demo-dept-3",
    title: "Cocoa Excellence, Shared Prosperity",
    description: "A sample candidate highlighting cocoa excellence and collective progress.",
    status: "submitted",
    category: "department",
    regionScopeId: null,
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo Department HOD 3",
    origin: "Demo Accounts Department",
  },
]

const regionalCandidates: AnniversaryTheme[] = [
  {
    id: "demo-region-1",
    title: "Quality That Grows with Ghana",
    description: "A sample theme from a District Officer.",
    status: "submitted",
    category: "district",
    regionScopeId: "demo-region",
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo District Officer 1",
    origin: "Demo District Office 1",
  },
  {
    id: "demo-region-2",
    title: "Cocoa Communities, Stronger Futures",
    description: "A sample theme from a District Officer.",
    status: "submitted",
    category: "district",
    regionScopeId: "demo-region",
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo District Officer 2",
    origin: "Demo District Office 2",
  },
  {
    id: "demo-region-3",
    title: "From Farm to Future: 80 Years of Progress",
    description: "A sample theme from a District Officer.",
    status: "submitted",
    category: "district",
    regionScopeId: "demo-region",
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo District Officer 3",
    origin: "Demo District Office 3",
  },
  {
    id: "demo-region-4",
    title: "Excellence in Every Cocoa Bean",
    description: "A sample theme from a District Officer.",
    status: "submitted",
    category: "district",
    regionScopeId: "demo-region",
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo District Officer 4",
    origin: "Demo District Office 4",
  },
  {
    id: "demo-region-5",
    title: "Regional Partnerships, National Progress",
    description: "A sample theme from a Regional HR contributor.",
    status: "submitted",
    category: "regional_hr",
    regionScopeId: "demo-region",
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo Regional HR Officer",
    origin: "Demo Regional Office",
  },
  {
    id: "demo-region-6",
    title: "One Region, One Future for Ghanaian Cocoa",
    description: "A sample theme from a Regional Manager contributor.",
    status: "submitted",
    category: "regional_manager",
    regionScopeId: "demo-region",
    submittedAt: null,
    updatedAt: "",
    authorName: "Demo Regional Manager",
    origin: "Demo Regional Office",
  },
]

export function WorkflowDemoPanel() {
  const [departmentSubmitted, setDepartmentSubmitted] = useState(false)
  const [departmentSelection, setDepartmentSelection] = useState<string | null>(null)
  const [departmentForwarded, setDepartmentForwarded] = useState(false)
  const [regionalSubmitted, setRegionalSubmitted] = useState(false)
  const [regionalSelection, setRegionalSelection] = useState<string[]>([])
  const [regionalForwarded, setRegionalForwarded] = useState(false)
  const [managerApproved, setManagerApproved] = useState(false)

  const reset = () => {
    setDepartmentSubmitted(false)
    setDepartmentSelection(null)
    setDepartmentForwarded(false)
    setRegionalSubmitted(false)
    setRegionalSelection([])
    setRegionalForwarded(false)
    setManagerApproved(false)
  }

  const toggleRegionalTheme = (themeId: string) => {
    setRegionalSelection((current) => {
      if (current.includes(themeId)) return current.filter((id) => id !== themeId)
      if (current.length >= 3) return current
      return [...current, themeId]
    })
  }

  const visibleDepartmentThemes = departmentCandidates.map((theme) => ({
    ...theme,
    status: departmentForwarded && theme.id === departmentSelection ? "forwarded" as const : "submitted" as const,
  }))
  const visibleRegionalThemes = regionalCandidates.map((theme) => ({
    ...theme,
    status: managerApproved && regionalSelection.includes(theme.id)
      ? "forwarded" as const
      : regionalForwarded && regionalSelection.includes(theme.id)
        ? "shortlisted" as const
        : "submitted" as const,
  }))

  return (
    <div className="flex flex-col gap-5">
      <Alert>
        <InfoIcon />
        <AlertTitle>Non-persistent demonstration</AlertTitle>
        <AlertDescription>
          These are fictional sample themes. The submit, select, shortlist, and approve buttons only change this page&apos;s temporary state; they never call the portal API or write to Supabase. Switching away from this tab or refreshing resets the demo.
        </AlertDescription>
      </Alert>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Department theme flow</CardTitle>
            <CardDescription>Submit HOD candidates, then confirm one department theme for the Secretariat.</CardDescription>
            <CardAction>
              <Badge variant={departmentForwarded ? "default" : departmentSubmitted ? "secondary" : "outline"}>
                {departmentForwarded ? "Forwarded" : departmentSubmitted ? "Submitted" : "Not started"}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {!departmentSubmitted ? (
              <Button onClick={() => setDepartmentSubmitted(true)}>Submit sample department candidates</Button>
            ) : (
              <>
                <fieldset className="flex flex-col gap-3" disabled={departmentForwarded}>
                  <legend className="mb-2 text-sm font-semibold">Choose the one official theme:</legend>
                  {visibleDepartmentThemes.map((theme) => (
                    <label key={theme.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 text-sm">
                      <input
                        type="radio"
                        name="demo-department-theme"
                        className="mt-1 size-4 accent-primary"
                        checked={departmentSelection === theme.id}
                        onChange={() => setDepartmentSelection(theme.id)}
                      />
                      <span className="flex-1">
                        <span className="block font-semibold">{theme.title}</span>
                        <span className="text-muted-foreground">{theme.authorName}</span>
                      </span>
                      <Badge variant={departmentForwarded && theme.id === departmentSelection ? "default" : "outline"}>
                        {departmentForwarded && theme.id === departmentSelection ? "Forwarded" : "Submitted"}
                      </Badge>
                    </label>
                  ))}
                </fieldset>
                {!departmentForwarded ? (
                  <Button disabled={!departmentSelection} onClick={() => setDepartmentForwarded(true)}>
                    Confirm for Secretariat
                  </Button>
                ) : (
                  <p role="status" className="rounded-xl bg-muted p-3 text-sm">
                    The selected sample department theme is now marked as forwarded to the Secretariat.
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Regional theme flow</CardTitle>
            <CardDescription>Submit sample District Officer, Regional HR, and Regional Manager ideas, shortlist three, then approve them for QCC Management.</CardDescription>
            <CardAction>
              <Badge variant={managerApproved ? "default" : regionalForwarded ? "secondary" : "outline"}>
                {managerApproved ? "With QCC Management" : regionalForwarded ? "Awaiting Manager" : regionalSubmitted ? `${regionalSelection.length} of 3 selected` : "Not started"}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {!regionalSubmitted ? (
              <Button onClick={() => setRegionalSubmitted(true)}>Submit sample regional themes</Button>
            ) : (
              <>
                <div className="grid gap-3">
                  {visibleRegionalThemes.map((theme) => (
                    <ThemeCard key={theme.id} theme={theme} highlighted={regionalSelection.includes(theme.id)}>
                      {!regionalForwarded && (
                        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm font-semibold">
                          <input
                            type="checkbox"
                            className="size-5 accent-primary"
                            checked={regionalSelection.includes(theme.id)}
                            disabled={regionalSelection.length >= 3 && !regionalSelection.includes(theme.id)}
                            onChange={() => toggleRegionalTheme(theme.id)}
                          />
                          Select for regional shortlist
                        </label>
                      )}
                    </ThemeCard>
                  ))}
                </div>
                {!regionalForwarded ? (
                  <Button disabled={regionalSelection.length !== 3} onClick={() => setRegionalForwarded(true)}>
                    Send shortlist to Regional Manager
                  </Button>
                ) : !managerApproved ? (
                  <Button onClick={() => setManagerApproved(true)}>Approve shortlist for QCC Management</Button>
                ) : (
                  <p role="status" className="rounded-xl bg-muted p-3 text-sm">
                    The sample top three are approved and marked as forwarded to QCC Management.
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="flex justify-end">
        <Button type="button" variant="outline" onClick={reset}>
          <RotateCcw data-icon="inline-start" />
          Reset demo
        </Button>
      </div>
    </div>
  )
}
