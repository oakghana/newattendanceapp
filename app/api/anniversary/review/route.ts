import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { isPast } from "@/lib/anniversary"
import {
  auditAnniversary,
  getAnniversaryContext,
  jsonError,
  loadPeriod,
  loadRegionResolver,
} from "@/lib/anniversary-server"

const threeThemes = z.array(z.string().uuid()).length(3, "Choose exactly three themes.")
const reviewSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("shortlist"), themeIds: threeThemes }),
  z.object({ action: z.literal("approve_region"), themeIds: threeThemes }),
  z.object({ action: z.literal("return_region"), themeIds: threeThemes }),
  z.object({ action: z.literal("select_department"), themeId: z.string().uuid() }),
  z.object({ action: z.literal("district_vote"), themeId: z.string().uuid() }),
  z.object({ action: z.literal("finalize_vote") }),
  z.object({ action: z.literal("recommend"), themeId: z.string().uuid() }),
  z.object({ action: z.literal("unrecommend"), themeId: z.string().uuid() }),
  z.object({ action: z.literal("final"), themeId: z.string().uuid() }),
])

const REGION_ERRORS: Record<string, string> = {
  ANNIVERSARY_EXACTLY_THREE: "Choose exactly three different themes.",
  ANNIVERSARY_REGION_FORWARDED: "Your region has already forwarded its three themes.",
  ANNIVERSARY_INVALID_SELECTION: "Some selected themes are no longer available. Please refresh.",
  ANNIVERSARY_SHORTLIST_CHANGED: "The shortlist changed. Please refresh and review it again.",
}

export async function POST(request: NextRequest) {
  try {
    const context = await getAnniversaryContext()
    if ("error" in context) return context.error
    const { admin, userId, capabilities, profile } = context

    const parsed = reviewSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Invalid request.", 400)
    const input = parsed.data
    const period = await loadPeriod(admin)

    if (input.action === "select_department") {
      if (capabilities.kind !== "department" || !profile.departmentId) {
        return jsonError("Only an HOD for this department can select its official theme.", 403)
      }
      if (isPast(period.department_deadline ?? period.closes_at)) {
        return jsonError("The departmental selection deadline has passed.", 409)
      }
      const now = new Date().toISOString()
      const { data, error } = await admin
        .from("anniversary_themes")
        .update({ status: "forwarded", approved_by: userId, approved_at: now, updated_at: now })
        .eq("id", input.themeId)
        .eq("department_id", profile.departmentId)
        .eq("category", "department")
        .eq("status", "submitted")
        .select("id, title, status")
        .maybeSingle()
      if (error?.code === "23505") {
        return jsonError("Your department has already selected its one theme for the Secretariat.", 409)
      }
      if (error) throw error
      if (!data) return jsonError("This theme is no longer an available department candidate.", 409)
      await auditAnniversary(admin, userId, "DEPARTMENT_THEME_SELECTED", data.id, data)
      return NextResponse.json({ ok: true, status: "forwarded" })
    }

    if (input.action === "district_vote" || input.action === "finalize_vote") {
      if (!(capabilities.kind === "district" || capabilities.canShortlist || capabilities.canApproveRegion)) {
        return jsonError("Regional selection access is required.", 403)
      }
      const resolveRegion = await loadRegionResolver(admin)
      const region = resolveRegion(profile.locationId)
      if (!region) return jsonError("Your work location is not linked to a regional office.", 409)
      const eligibleVoters = await districtOfficerIdsForScope(admin, resolveRegion, region.scopeId)
      if (!eligibleVoters.length) return jsonError("No active District Officers are linked to this region yet.", 409)

      if (input.action === "district_vote") {
        if (capabilities.kind !== "district" || !eligibleVoters.includes(userId)) {
          return jsonError("Only a linked District Officer can vote for this region.", 403)
        }
        if (isPast(period.regional_deadline)) return jsonError("The regional voting deadline has passed.", 409)
        const { data: candidate, error: candidateError } = await admin
          .from("anniversary_themes")
          .select("id, title, status, approved_at")
          .eq("id", input.themeId)
          .eq("region_scope_id", region.scopeId)
          .eq("status", "shortlisted")
          .not("approved_at", "is", null)
          .maybeSingle()
        if (candidateError) throw candidateError
        if (!candidate) return jsonError("Choose one of the three Regional Manager-approved themes.", 409)

        const { error } = await admin.from("anniversary_region_votes").upsert(
          { region_scope_id: region.scopeId, voter_id: userId, theme_id: input.themeId, updated_at: new Date().toISOString() },
          { onConflict: "region_scope_id,voter_id" },
        )
        if (error) throw error
        await auditAnniversary(admin, userId, "DISTRICT_VOTE_CAST", input.themeId, {
          region: region.name,
          title: candidate.title,
        })

        const { data: votes, error: voteError } = await admin
          .from("anniversary_region_votes")
          .select("voter_id")
          .eq("region_scope_id", region.scopeId)
        if (voteError) throw voteError
        let winnerId: string | null = null
        if ((votes || []).length >= eligibleVoters.length) {
          const { data: winner, error: finalizeError } = await admin.rpc("anniversary_finalize_region_vote", {
            p_region_scope: region.scopeId,
            p_required_voters: eligibleVoters.length,
            p_deadline_passed: false,
            p_actor: userId,
          })
          if (finalizeError && !finalizeError.message.includes("ANNIVERSARY_ALREADY_FORWARDED")) throw finalizeError
          winnerId = typeof winner === "string" ? winner : null
          if (winnerId) await auditAnniversary(admin, userId, "REGION_VOTE_FORWARDED", winnerId, { region: region.name, votes: votes?.length })
        }
        return NextResponse.json({ ok: true, winnerId })
      }

      if (!isPast(period.regional_deadline)) {
        return jsonError("The region may finalize its vote after all District Officers vote or the regional deadline passes.", 409)
      }
      const { data: votes, error: voteError } = await admin
        .from("anniversary_region_votes")
        .select("voter_id")
        .eq("region_scope_id", region.scopeId)
      if (voteError) throw voteError
      if (!(votes || []).length) return jsonError("No District Officer votes were recorded for this region.", 409)
      const { data: winner, error: finalizeError } = await admin.rpc("anniversary_finalize_region_vote", {
        p_region_scope: region.scopeId,
        p_required_voters: eligibleVoters.length,
        p_deadline_passed: true,
        p_actor: userId,
      })
      if (finalizeError) throw finalizeError
      if (typeof winner === "string") {
        await auditAnniversary(admin, userId, "REGION_VOTE_FORWARDED", winner, { region: region.name, votes: votes.length })
      }
      return NextResponse.json({ ok: true, winnerId: typeof winner === "string" ? winner : null })
    }

    if (input.action === "shortlist" || input.action === "approve_region" || input.action === "return_region") {
      const allowed = input.action === "shortlist" ? capabilities.canShortlist : capabilities.canApproveRegion
      if (!allowed) return jsonError("Your role cannot perform this regional action.", 403)
      if (isPast(period.regional_deadline)) return jsonError("The regional shortlisting deadline has passed.", 409)
      const region = (await loadRegionResolver(admin))(profile.locationId)
      if (!region) return jsonError("Your work location is not linked to a regional office.", 409)

      const { error } =
        input.action === "shortlist"
          ? await admin.rpc("anniversary_shortlist_region", {
              p_region: region.scopeId,
              p_ids: input.themeIds,
              p_actor: userId,
            })
          : await admin.rpc("anniversary_decide_region", {
              p_region: region.scopeId,
              p_ids: input.themeIds,
              p_actor: userId,
              p_approve: input.action === "approve_region",
            })
      if (error) {
        const known = Object.keys(REGION_ERRORS).find((code) => error.message.includes(code))
        if (known) return jsonError(REGION_ERRORS[known], 409)
        throw error
      }

      for (const themeId of input.themeIds) {
        await auditAnniversary(admin, userId, input.action.toUpperCase(), themeId, { region: region.name })
      }
      return NextResponse.json({ ok: true })
    }

    if (input.action === "final") {
      if (!capabilities.canFinalApprove) {
        return jsonError("Only a member of the COCOBOD Anniversary Committee can select the official theme.", 403)
      }
    } else {
      if (!capabilities.isSecretariat) return jsonError("Secretariat access is required.", 403)
      if (isPast(period.review_deadline)) return jsonError("The Secretariat review deadline has passed.", 409)
    }

    const now = new Date().toISOString()
    const change =
      input.action === "recommend"
        ? { from: ["forwarded"], values: { status: "recommended", recommended_by: userId, recommended_at: now } }
        : input.action === "unrecommend"
          ? { from: ["recommended"], values: { status: "forwarded", recommended_by: null, recommended_at: null } }
          : { from: ["recommended"], values: { status: "final", final_by: userId, final_at: now } }

    const { data, error } = await admin
      .from("anniversary_themes")
      .update({ ...change.values, updated_at: now })
      .eq("id", input.themeId)
      .in("status", change.from)
      .select("id, title, status")
      .maybeSingle()
    if (error?.code === "23505") return jsonError("An official theme has already been approved.", 409)
    if (error) throw error
    if (!data) return jsonError("This theme changed. Please refresh.", 409)

    await auditAnniversary(admin, userId, input.action.toUpperCase(), data.id, data)
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error("[anniversary] Review action failed:", error)
    return jsonError("The action could not be completed. Please try again.", 500)
  }
}
