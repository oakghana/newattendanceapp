import { NextResponse } from "next/server"
import { isPast, submissionDeadline, windowState, type AnniversaryStatus } from "@/lib/anniversary"
import {
  districtOfficerIdsForScope,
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
        .eq("status", "forwarded")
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
      (capabilities.canShortlist || capabilities.canApproveRegion || kind === "district")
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
        regionalNotice = "At least three themes are in. Please shortlist exactly three for your Regional Manager."
      } else if (!forwarded && capabilities.canApproveRegion && shortlistedRows.length === 3 && !approvedShortlist) {
        regionalNotice = "Three themes are waiting for your Regional Manager approval."
      } else if (!forwarded && approvedShortlist && kind === "district") {
        const eligibleVoters = await districtOfficerIdsForScope(admin, resolveRegion, region.scopeId)
        const { data: votes, error: voteError } = await admin
          .from("anniversary_region_votes")
          .select("voter_id")
          .eq("region_scope_id", region.scopeId)
        if (voteError) throw voteError
        const hasVoted = (votes || []).some((vote) => vote.voter_id === userId)
        if (!hasVoted) {
          regionalNotice = `The top three are ready. ${votes?.length || 0} of ${eligibleVoters.length} District Officers have voted; cast your regional ballot.`
        }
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
