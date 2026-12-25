"use client"

import { useState } from "react"
import {
  TrendingUp,
  BookOpen,
  Calendar,
  BarChart,
  Plus,
  CheckSquare,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { HrLeaveAnalyticsPanel } from "./hr-leave-analytics-panel"
import { LeaveBalanceWidget } from "@/components/leave/leave-balance-widget"
import { TeamCalendarView } from "@/components/leave/team-calendar-view"
import { HrExecutiveOverviewPanel } from "@/components/leave/hr-executive-overview-panel"
import { LeaveCenterWithTabs } from "@/components/leave/leave-center-with-tabs"
import { LeavePlanningClient } from "../leave-planning/leave-planning-client"
import { LeaveManagementClient } from "./leave-management-client"

// ── Tab type ─────────────────────────────────────────────────────────────────
type Tab = "overview" | "leave-approvals" | "analytics" | "balance-calendar" | "apply-leave" | "my-requests"

// ── Overview panel ────────────────────────────────────────────────────────────
function OverviewPanel({ onNavigate, userId }: { onNavigate: (tab: Tab) => void; userId: string }) {
  return <HrExecutiveOverviewPanel userId={userId} onNavigateToTab={onNavigate} />
}

// ── Main module ───────────────────────────────────────────────────────────────
interface HrExecutiveLeaveModuleProps {
  userId: string
  userRole: string | null
  userDepartment: string | null
  userFirstName: string | null
  userLastName: string | null
  inactivityDays: number
  userDepartmentName: string | null
  userDepartmentCode: string | null
  userLocationName: string | null
  hasHodLinkage: boolean
  isAssignedHod?: boolean
  initialStaffRequests: any[]
  initialManagerNotifications: any[]
  initialApprovedStaffRequests: any[]
}

const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: "overview", label: "Overview", icon: BookOpen },
  { id: "apply-leave", label: "Apply for Leave", icon: Plus },
  { id: "my-requests", label: "My Requests", icon: CheckSquare },
  { id: "leave-approvals", label: "Leave Center", icon: Calendar },
  { id: "balance-calendar", label: "Balance & Calendar", icon: BarChart },
  { id: "analytics", label: "Analytics", icon: TrendingUp },
]

export function HrExecutiveLeaveModule({
  userId, userRole, userDepartment, userFirstName, userLastName,
  inactivityDays, userDepartmentName, userDepartmentCode, userLocationName,
  hasHodLinkage, initialStaffRequests, initialManagerNotifications, initialApprovedStaffRequests,
  isAssignedHod = false,
}: HrExecutiveLeaveModuleProps) {
  const [activeTab, setActiveTab] = useState<Tab>("overview")
  const [balanceView, setBalanceView] = useState<"balances" | "calendar">("balances")

  return (
    <div className="space-y-4">
      <nav aria-label="Leave dashboard sections">
        <div className="flex w-full flex-nowrap gap-1.5 overflow-x-auto rounded-xl border border-border bg-muted/40 p-1.5 sm:grid sm:grid-cols-3 sm:overflow-visible lg:grid-cols-6">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={activeTab === id}
              onClick={() => setActiveTab(id)}
              className={`flex min-w-max items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-w-0 ${
                activeTab === id
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "text-muted-foreground hover:bg-background hover:text-foreground"
              }`}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">{label}</span>
            </button>
          ))}
        </div>
      </nav>

      {/* Tab content */}
      <div className="w-full">
        {activeTab === "overview" && (
          <OverviewPanel onNavigate={setActiveTab} userId={userId} />
        )}

        {activeTab === "leave-approvals" && (
          <LeaveCenterWithTabs
            userDepartmentId={userDepartment ?? ""}
            userName={userFirstName && userLastName ? `${userFirstName} ${userLastName}` : undefined}
            userRole={userRole}
          />
        )}

        {activeTab === "balance-calendar" && (
          <div className="space-y-4">
            <div className="flex flex-col gap-3 border-b border-slate-200 pb-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex items-center gap-2">
                <BarChart className="h-5 w-5 text-teal-600" />
                <div>
                  <h2 className="text-base font-semibold">Leave Availability</h2>
                  <p className="text-xs text-muted-foreground">Review leave balances or check the team calendar.</p>
                </div>
              </div>
              <div className="flex w-full rounded-md border border-slate-200 bg-slate-50 p-1 sm:w-auto">
                <button
                  type="button"
                  onClick={() => setBalanceView("balances")}
                  className={`flex-1 rounded px-3 py-1.5 text-xs font-medium sm:flex-none ${balanceView === "balances" ? "bg-white text-emerald-700 shadow-sm" : "text-slate-500"}`}
                >
                  Balances
                </button>
                <button
                  type="button"
                  onClick={() => setBalanceView("calendar")}
                  className={`flex-1 rounded px-3 py-1.5 text-xs font-medium sm:flex-none ${balanceView === "calendar" ? "bg-white text-emerald-700 shadow-sm" : "text-slate-500"}`}
                >
                  Team calendar
                </button>
              </div>
            </div>
            {balanceView === "balances" ? <LeaveBalanceWidget /> : <TeamCalendarView isHrOffice />}
          </div>
        )}

        {activeTab === "apply-leave" && (
          <LeavePlanningClient
            profile={{
              id: userId,
              role: userRole || "hr_executive",
              firstName: userFirstName || "",
              lastName: userLastName || "",
              departmentName: userDepartmentName,
              departmentCode: userDepartmentCode,
            }}
          />
        )}

        {activeTab === "my-requests" && (
          <LeaveManagementClient
            userId={userId}
            userRole={userRole || "staff"}
            userDepartment={userDepartment || ""}
            userFirstName={userFirstName || ""}
            userLastName={userLastName || ""}
            hasHodLinkage={hasHodLinkage}
            isAssignedHod={isAssignedHod}
            inactivityDays={inactivityDays}
            initialStaffRequests={initialStaffRequests}
            initialManagerNotifications={initialManagerNotifications}
            initialApprovedStaffRequests={initialApprovedStaffRequests}
          />
        )}

        {activeTab === "analytics" && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-5 w-5 text-purple-600" />
              <div>
                <h2 className="text-base font-semibold">Leave Analytics</h2>
                <p className="text-xs text-muted-foreground">Trends, statistics and department summaries</p>
              </div>
            </div>
            <HrLeaveAnalyticsPanel />
          </div>
        )}
      </div>
    </div>
  )
}
