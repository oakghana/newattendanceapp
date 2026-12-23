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
    const state = windowState(period, kind)
    const inScope = kind === "department" ? Boolean(profile.departmentId) : Boolean(kind && region)

    let shouldRemind = false
    if (kind && inScope && state === "open") {
      const base = admin
        .from("anniversary_themes")
        .select("id", { count: "exact", head: true })
      const { count, error } =
        kind === "department"
          ? await base.eq("category", "department").eq("department_id", profile.departmentId!).eq("status", "forwarded")
          : await base.neq("category", "department").eq("author_id", userId).neq("status", "draft")
      if (error) throw error
      shouldRemind = !count
    }

    let regionalNotice: string | null = null
    if (region && !isPast(period.regional_deadline) && (capabilities.canShortlist || capabilities.canApproveRegion)) {
      const { data, error } = await admin
        .from("anniversary_themes")
        .select("status")
        .eq("region_scope_id", region.scopeId)
        .neq("category", "department")
        .neq("status", "draft")
      if (error) throw error
      const statuses = (data || []).map((row) => row.status)
      const shortlisted = statuses.filter((status) => status === "shortlisted").length
      const forwarded = statuses.some((status) => ["forwarded", "recommended", "final"].includes(status))

      if (!forwarded && capabilities.canShortlist && shortlisted === 0 && statuses.length >= 3) {
        regionalNotice = `${statuses.length} themes are in for your region. Please shortlist three.`
      }
      if (!forwarded && capabilities.canApproveRegion && shortlisted === 3) {
        regionalNotice = "Three shortlisted themes are waiting for your approval."
      }
    }

    const status: AnniversaryStatus = {
      shouldRemind,
      state,
      deadline: submissionDeadline(period, kind),
      regionalNotice,
    }
    return NextResponse.json(status)
  } catch (error) {
    console.error("[anniversary] Status check failed:", error)
    return jsonError("Reminder status is unavailable.", 500)
  }
}
