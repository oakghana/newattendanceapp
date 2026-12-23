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
    const { admin, userId, capabilities, profile } = context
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

    if (kind && region && personalState === "open") {
      const { count, error } = await admin
        .from("anniversary_themes")
        .select("id", { count: "exact", head: true })
        .eq("author_id", userId)
        .neq("category", "department")
        .neq("status", "draft")
      if (error) throw error
      shouldRemind = !count
    }

    if (capabilities.departmentHod && profile.departmentId && departmentState === "open") {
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

    const requiredDeadline = departmentOutstanding
      ? submissionDeadline(period, "department")
      : submissionDeadline(period, kind)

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
      const shortlistedRows = rows.filter((row) => row.status === "shortlisted")
      const approvedShortlist = shortlistedRows.length === 3 && shortlistedRows.every((row) => Boolean(row.approved_at))
      const forwarded = statuses.some((status) => ["forwarded", "recommended", "final"].includes(status))

      if (!forwarded && capabilities.canShortlist && shortlistedRows.length === 0 && statuses.filter((status) => status === "submitted").length >= 3) {
        regionalNotice = "New theme ideas are in. Pick your region's top three for the Regional Manager."
      } else if (!forwarded && capabilities.canApproveRegion && shortlistedRows.length === 3 && !approvedShortlist) {
        regionalNotice = "Regional HR picked three. Approve the shortlist to send it to QCC Management."
      }
    }

    const status: AnniversaryStatus = {
      shouldRemind,
      state,
      deadline: requiredDeadline,
      regionalNotice,
    }
    return NextResponse.json(status)
  } catch (error) {
    console.error("[anniversary] Status check failed:", error)
    return jsonError("Reminder status is unavailable.", 500)
  }
}
