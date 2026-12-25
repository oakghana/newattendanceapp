import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { canAccessDepartmentThemeContent, isPast, PARTICIPATION_DISABLED_MESSAGE } from "@/lib/anniversary"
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
  z.object({ action: z.literal("recommend"), themeId: z.string().uuid() }),
  z.object({ action: z.literal("unrecommend"), themeId: z.string().uuid() }),
  z.object({ action: z.literal("final"), themeId: z.string().uuid() }),
])

const REGION_ERRORS: Record<string, string> = {
  ANNIVERSARY_EXACTLY_THREE: "Choose exactly three different themes.",
  ANNIVERSARY_REGION_FORWARDED: "Your region has already forwarded its three themes.",
  ANNIVERSARY_INVALID_SELECTION: "Some selected themes are no longer available. Please refresh.",
  ANNIVERSARY_SHORTLIST_CHANGED: "The shortlist changed. Please refresh and review it again.",
  ANNIVERSARY_SHORTLIST_LOCKED: "This region's approved top three are now with QCC Management.",
}

export async function POST(request: NextRequest) {
  try {
    const context = await getAnniversaryContext()
    if ("error" in context) return context.error
    const { admin, userId, capabilities, profile, participationDisabled } = context

    const parsed = reviewSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Invalid request.", 400)
    const input = parsed.data
    const period = await loadPeriod(admin)

    if (input.action === "select_department") {
      if (participationDisabled) return jsonError(PARTICIPATION_DISABLED_MESSAGE, 403)
      if (!capabilities.departmentHod || !profile.departmentId) {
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

    if (capabilities.departmentContentRestricted) {
      const { data: target, error: targetError } = await admin
        .from("anniversary_themes")
        .select("category, department_id")
        .eq("id", input.themeId)
        .maybeSingle()
      if (targetError) throw targetError
      if (
        target?.category === "department" &&
        !canAccessDepartmentThemeContent(capabilities.departmentContentRestricted, profile.departmentId, target.department_id)
      ) {
        return jsonError("You cannot act on another department's theme.", 403)
      }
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
    if (error?.code === "23505") {
      return input.action === "recommend"
        ? jsonError("QCC Management has already selected this region's nominee for COCOBOD.", 409)
        : jsonError("The COCOBOD Committee has already selected the official theme.", 409)
    }
    if (error) throw error
    if (!data) return jsonError("This theme changed. Please refresh.", 409)

    await auditAnniversary(admin, userId, input.action.toUpperCase(), data.id, data)
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error("[anniversary] Review action failed:", error)
    return jsonError("The action could not be completed. Please try again.", 500)
  }
}
