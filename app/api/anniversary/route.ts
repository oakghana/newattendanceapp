import { NextResponse } from "next/server"
import {
  canAccessDepartmentThemeContent,
  isPast,
  PARTICIPATION_DISABLED_MESSAGE,
  submissionDeadline,
  windowState,
  type AnniversaryDashboard,
  type AnniversaryTheme,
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
    const { admin, userId, capabilities, profile, participationDisabled } = context
    const { kind } = capabilities

    const [period, resolveRegion] = await Promise.all([loadPeriod(admin), loadRegionResolver(admin)])
    const region = resolveRegion(profile.locationId)
    const themeQuery = () => admin.from("anniversary_themes").select(THEME_COLUMNS)

    let myRows: any[] = []
    if (kind) {
      const { data, error } = await themeQuery()
        .eq("author_id", userId)
        .neq("category", "department")
        .order("created_at", { ascending: false })
      if (error) throw error
      myRows = data || []
    }

    let departmentRows: any[] = []
    if (capabilities.departmentHod && profile.departmentId) {
      const { data, error } = await themeQuery()
        .eq("category", "department")
        .eq("department_id", profile.departmentId)
        .order("created_at", { ascending: false })
      if (error) throw error
      const officialTheme = (data || []).find((row) => ["forwarded", "recommended", "final"].includes(row.status))
      // Every HOD sees submitted candidates and one official selection, but only their own draft.
      departmentRows = officialTheme
        ? [officialTheme]
        : (data || []).filter((row) => row.status !== "draft" || row.author_id === userId)
    }

    let departmentReviewRows: any[] = []
    if (capabilities.isSecretariat) {
      const { data, error } = await themeQuery()
        .eq("category", "department")
        .neq("status", "draft")
        .order("created_at", { ascending: false })
      if (error) throw error
      departmentReviewRows = data || []
    }

    // Department heads can see that another department has submitted, never what it submitted.
    const hideOtherDepartmentContent = async (rows: any[]): Promise<AnniversaryTheme[]> => {
      const themes = await toThemes(admin, rows)
      if (!capabilities.departmentContentRestricted) return themes
      return themes.map((theme, index) => {
        const row = rows[index]
        if (
          row.category !== "department" ||
          canAccessDepartmentThemeContent(capabilities.departmentContentRestricted, profile.departmentId, row.department_id)
        ) return theme
        return {
          ...theme,
          authorId: undefined,
          title: "Theme submitted",
          description: "",
          authorName: "Department Head",
          contentHidden: true,
        }
      })
    }

    let adminRegionalSubmissions: AnniversaryTheme[] = []
    if (capabilities.canManagePeriod) {
      const { data, error } = await themeQuery()
        .in("category", ["district", "regional_hr", "regional_manager"])
        .in("status", ["submitted", "shortlisted"])
        .order("submitted_at", { ascending: true })
      if (error) throw error
      adminRegionalSubmissions = await toThemes(admin, data || [])
    }

    let regional: AnniversaryDashboard["regional"] = null
    if ((capabilities.canShortlist || capabilities.canApproveRegion) && region) {
      const { data, error } = await themeQuery()
        .eq("region_scope_id", region.scopeId)
        .neq("category", "department")
        .neq("status", "draft")
        .order("submitted_at", { ascending: true })
      if (error) throw error
      const rows = data || []
      const reviewedRows = rows.filter((row) => ["shortlisted", "forwarded", "recommended", "final"].includes(row.status))
      const managerApproved = reviewedRows.length === 3 && reviewedRows.every((row) => Boolean(row.approved_at))
      const forwarded = rows.some((row) => ["forwarded", "recommended", "final"].includes(row.status))
      regional = {
        regionName: region.name,
        themes: await toThemes(admin, rows),
        forwarded,
        managerApproved,
        decisionsOpen: !isPast(period.regional_deadline),
      }
    }

    let secretariat: AnniversaryDashboard["secretariat"] = null
    if (capabilities.isSecretariat || capabilities.isCommittee) {
      let reviewQuery = themeQuery().order("submitted_at", { ascending: true })
      reviewQuery = capabilities.isCommittee
        ? reviewQuery.eq("status", "recommended")
        : reviewQuery.in("status", ["forwarded", "recommended", "final"])
      const { data, error } = await reviewQuery
      if (error) throw error
      secretariat = {
        themes: await hideOtherDepartmentContent(data || []),
        reviewOpen: !isPast(period.review_deadline),
      }
    }

    const { data: finalRows, error: finalError } = await themeQuery().eq("status", "final")
    if (finalError) throw finalError

    const personalState = windowState(period, kind)
    const departmentState = windowState(period, "department")
    let personalBlockedReason: string | null = null
    if (kind && !region) {
      personalBlockedReason = "Your work location is not linked to a regional office yet. Please ask an administrator to update it."
    }
    let departmentBlockedReason = capabilities.departmentHod && !profile.departmentId
      ? "Your profile is not linked to a department yet. Please ask an administrator to update it."
      : null
    if (participationDisabled) {
      personalBlockedReason = PARTICIPATION_DISABLED_MESSAGE
      departmentBlockedReason = PARTICIPATION_DISABLED_MESSAGE
    }
    const state = kind ? personalState : capabilities.departmentHod ? departmentState : windowState(period, null)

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
        deadline: submissionDeadline(period, kind ?? (capabilities.departmentHod ? "department" : null)),
        canWrite: Boolean(kind) && personalState === "open" && !personalBlockedReason,
        blockedReason: personalBlockedReason,
      },
      departmentSubmission: capabilities.departmentHod
        ? {
            state: departmentState,
            deadline: submissionDeadline(period, "department"),
            canWrite: departmentState === "open" && !departmentBlockedReason,
            blockedReason: departmentBlockedReason,
          }
        : null,
      myThemes: await toThemes(admin, myRows),
      departmentThemes: await toThemes(admin, departmentRows),
      departmentReviewThemes: await hideOtherDepartmentContent(departmentReviewRows),
      adminRegionalSubmissions,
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
