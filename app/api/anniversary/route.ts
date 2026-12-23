import { NextResponse } from "next/server"
import {
  isPast,
  submissionDeadline,
  windowState,
  type AnniversaryDashboard,
} from "@/lib/anniversary"
import {
  THEME_COLUMNS,
  districtOfficerIdsForScope,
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
      const officialTheme = (data || []).find((row) => row.status === "forwarded")
      // Every HOD sees submitted candidates and one official selection, but only their own draft.
      departmentRows = officialTheme
        ? [officialTheme]
        : (data || []).filter((row) => row.status !== "draft" || row.author_id === userId)
    }

    let regional: AnniversaryDashboard["regional"] = null
    if ((capabilities.canShortlist || capabilities.canApproveRegion || kind === "district") && region) {
      const loadRegionalRows = async () => {
        const { data, error } = await themeQuery()
          .eq("region_scope_id", region.scopeId)
          .neq("category", "department")
          .neq("status", "draft")
          .order("submitted_at", { ascending: true })
        if (error) throw error
        return data || []
      }
      let rows = await loadRegionalRows()
      const shortlistRows = () => rows.filter((row) => row.status === "shortlisted")
      const approvedRows = () => rows.filter((row) => ["shortlisted", "forwarded"].includes(row.status))
      const managerApproved = () => approvedRows().length === 3 && approvedRows().every((row) => Boolean(row.approved_at))
      let forwarded = () => rows.some((row) => ["forwarded", "recommended", "final"].includes(row.status))
      let districtVote: NonNullable<NonNullable<AnniversaryDashboard["regional"]>["districtVote"]> | null = null

      if (kind === "district" || capabilities.canShortlist || capabilities.canApproveRegion) {
        const eligibleVoters = await districtOfficerIdsForScope(admin, resolveRegion, region.scopeId)
        let votes: Array<{ voter_id: string; theme_id: string }> = []
        if (managerApproved()) {
          const { data: voteRows, error } = await admin
            .from("anniversary_region_votes")
            .select("voter_id, theme_id")
            .eq("region_scope_id", region.scopeId)
          if (error) throw error
          votes = (voteRows || []) as typeof votes

          if (
            !forwarded() &&
            votes.length > 0 &&
            isPast(period.regional_deadline)
          ) {
            const { error: finalizeError } = await admin.rpc("anniversary_finalize_region_vote", {
              p_region_scope: region.scopeId,
              p_required_voters: eligibleVoters.length,
              p_deadline_passed: true,
              p_actor: userId,
            })
            if (finalizeError && !finalizeError.message.includes("ANNIVERSARY_NO_VOTES")) throw finalizeError
            if (!finalizeError) {
              rows = await loadRegionalRows()
              const { data: updatedVotes, error: updatedVotesError } = await admin
                .from("anniversary_region_votes")
                .select("voter_id, theme_id")
                .eq("region_scope_id", region.scopeId)
              if (updatedVotesError) throw updatedVotesError
              votes = (updatedVotes || []) as typeof votes
            }
          }
        }

        const approvedCandidates = managerApproved() ? approvedRows() : []
        districtVote = {
          candidates: await toThemes(admin, approvedCandidates),
          eligibleCount: eligibleVoters.length,
          votedCount: votes.length,
          myVote: votes.find((vote) => vote.voter_id === userId)?.theme_id || null,
          open: managerApproved() && !forwarded() && !isPast(period.regional_deadline),
        }
      }

      const visibleRows = kind === "district"
        ? managerApproved()
          ? rows.filter((row) => row.status === "shortlisted" || ["forwarded", "recommended", "final"].includes(row.status))
          : []
        : rows
      regional = {
        regionName: region.name,
        themes: await toThemes(admin, visibleRows),
        forwarded: forwarded(),
        managerApproved: managerApproved(),
        decisionsOpen: !isPast(period.regional_deadline),
        districtVote,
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
        themes: await toThemes(admin, data || []),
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
    const departmentBlockedReason = capabilities.departmentHod && !profile.departmentId
      ? "Your profile is not linked to a department yet. Please ask an administrator to update it."
      : null
    const state = kind ? personalState : departmentState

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
