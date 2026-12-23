import { NextResponse } from "next/server"
import {
  isPast,
  submissionDeadline,
  windowState,
  type AnniversaryDashboard,
} from "@/lib/anniversary"
import {
  THEME_COLUMNS,
  getAnniversaryContext,
  jsonError,
  loadPeriod,
  loadRegionResolver,
  toThemes,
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
    const themeQuery = () => admin.from("anniversary_themes").select(THEME_COLUMNS)

    let myRows: any[] = []
    if (kind === "department" && profile.departmentId) {
      const { data, error } = await themeQuery()
        .eq("category", "department")
        .eq("department_id", profile.departmentId)
      if (error) throw error
      myRows = data || []
    } else if (kind) {
      const { data, error } = await themeQuery()
        .eq("author_id", userId)
        .neq("category", "department")
        .order("created_at", { ascending: false })
      if (error) throw error
      myRows = data || []
    }

    let regional: AnniversaryDashboard["regional"] = null
    if ((capabilities.canShortlist || capabilities.canApproveRegion) && region) {
      const { data, error } = await themeQuery()
        .eq("region_location_id", region.id)
        .neq("category", "department")
        .neq("status", "draft")
        .order("submitted_at", { ascending: true })
      if (error) throw error
      const rows = data || []
      regional = {
        regionName: region.name,
        themes: await toThemes(admin, rows),
        forwarded: rows.some((row) => ["forwarded", "recommended", "final"].includes(row.status)),
        decisionsOpen: !isPast(period.regional_deadline),
      }
    }

    let secretariat: AnniversaryDashboard["secretariat"] = null
    if (capabilities.isSecretariat) {
      const { data, error } = await themeQuery()
        .in("status", ["forwarded", "recommended", "final"])
        .order("submitted_at", { ascending: true })
      if (error) throw error
      secretariat = {
        themes: await toThemes(admin, data || []),
        reviewOpen: !isPast(period.review_deadline),
      }
    }

    const { data: finalRows, error: finalError } = await themeQuery().eq("status", "final")
    if (finalError) throw finalError

    const state = windowState(period, kind)
    let blockedReason: string | null = null
    if (kind === "department" && !profile.departmentId) {
      blockedReason = "Your profile is not linked to a department yet. Please ask an administrator to update it."
    } else if (kind && kind !== "department" && !region) {
      blockedReason = "Your work location is not linked to a regional office yet. Please ask an administrator to update it."
    }

    const dashboard: AnniversaryDashboard = {
      me: {
        name: profile.name,
        employeeId: profile.employeeId,
        position: profile.position,
        department: profile.departmentName,
        region: region?.name ?? null,
      },
      capabilities,
      period,
      submission: {
        state,
        deadline: submissionDeadline(period, kind),
        canWrite: Boolean(kind) && state === "open" && !blockedReason,
        blockedReason,
      },
      myThemes: await toThemes(admin, myRows),
      regional,
      secretariat,
      finalTheme: (await toThemes(admin, finalRows || []))[0] ?? null,
    }

    return NextResponse.json(dashboard)
  } catch (error) {
    console.error("[anniversary] Dashboard load failed:", error)
    return jsonError("The anniversary section could not be loaded.", 500)
  }
}
