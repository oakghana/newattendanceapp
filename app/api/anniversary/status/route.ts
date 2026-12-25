import { NextResponse } from "next/server"
import { isPast, submissionDeadline, windowState, type AnniversaryStatus } from "@/lib/anniversary"
import {
  getAnniversaryContext,
  jsonError,
  loadPeriod,
  loadRegionResolver,
} from "@/lib/anniversary-server"

export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const context = await getAnniversaryContext()
    if ("error" in context) return context.error
    const { admin, userId, capabilities, profile, participationDisabled } = context
    const { kind } = capabilities

    const [period, resolveRegion] = await Promise.all([loadPeriod(admin), loadRegionResolver(admin)])
    const region = resolveRegion(profile.locationId)
    const personalState = windowState(period, kind)
    const departmentState = capabilities.departmentHod && profile.departmentId
      ? windowState(period, "department")
      : null
    const state = kind ? personalState : departmentState || windowState(period, null)
    let shouldRemind = false
    let departmentOutstanding = false

    if (kind && region && personalState === "open" && !participationDisabled) {
      const { count, error } = await admin
        .from("anniversary_themes")
        .select("id", { count: "exact", head: true })
        .eq("author_id", userId)
        .neq("category", "department")
        .neq("status", "draft")
      if (error) throw error
      shouldRemind = !count
    }

    if (capabilities.departmentHod && profile.departmentId && departmentState === "open" && !participationDisabled) {
      const { count, error } = await admin
        .from("anniversary_themes")
        .select("id", { count: "exact", head: true })
        .eq("category", "department")
        .eq("department_id", profile.departmentId)
        .in("status", ["forwarded", "recommended", "final"])
      if (error) throw error
      departmentOutstanding = !count
      shouldRemind = shouldRemind || departmentOutstanding
    }

    let regionalActionNeeded = false
    let regionalNotice: string | null = null
    if (
      region &&
      !isPast(period.regional_deadline) &&
      (capabilities.canShortlist || capabilities.canApproveRegion)
    ) {
      const { data, error } = await admin
        .from("anniversary_themes")
        .select("status, approved_at")
        .eq("region_scope_id", region.scopeId)
        .neq("category", "department")
        .neq("status", "draft")
      if (error) throw error
      const rows = data || []
      const statuses = rows.map((row) => row.status)
      const submittedRows = rows.filter((row) => row.status === "submitted")
      const shortlistedRows = rows.filter((row) => row.status === "shortlisted")
      const approvedShortlist = shortlistedRows.length === 3 && shortlistedRows.every((row) => Boolean(row.approved_at))
      const forwarded = statuses.some((status) => ["forwarded", "recommended", "final"].includes(status))

      if (!forwarded && capabilities.canShortlist && submittedRows.length + shortlistedRows.length >= 3 && shortlistedRows.length < 3) {
        const remaining = 3 - shortlistedRows.length
        regionalNotice = `Select ${remaining} more theme${remaining === 1 ? "" : "s"} to complete your region's top three for the Regional Manager.`
      } else if (!forwarded && capabilities.canApproveRegion && shortlistedRows.length === 3 && !approvedShortlist) {
        regionalNotice = "Regional HR picked three. Approve the shortlist to send it to QCC Management."
      }
      if (regionalNotice) {
        regionalActionNeeded = true
        shouldRemind = true
      }
    }

    const focus: AnniversaryStatus["focus"] = !shouldRemind
      ? null
      : departmentOutstanding
        ? "department"
        : regionalActionNeeded
          ? "regional"
          : "personal"
    const requiredDeadline = focus === "department"
      ? submissionDeadline(period, "department")
      : focus === "regional"
        ? period.regional_deadline
        : submissionDeadline(period, kind)

    const status: AnniversaryStatus = {
      shouldRemind,
      state,
      deadline: requiredDeadline,
      focus,
      regionalNotice,
    }
    return NextResponse.json(status)
  } catch (error) {
    console.error("[anniversary] Status check failed:", error)
    return jsonError("Reminder status is unavailable.", 500)
  }
}
