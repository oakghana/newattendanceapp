import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import {
  canAdminDeleteRegionalTheme,
  CLOSED_TITLE,
  PARTICIPATION_DISABLED_MESSAGE,
  windowState,
  type AnniversaryKind,
  type ThemeStatus,
} from "@/lib/anniversary"
import {
  auditAnniversary,
  getAnniversaryContext,
  jsonError,
  loadPeriod,
  loadRegionResolver,
  type AnniversaryContext,
} from "@/lib/anniversary-server"

const MAX_THEMES_PER_OFFICER = 10

const themeSchema = z.object({
  id: z.string().uuid().optional(),
  category: z.enum(["district", "regional_hr", "regional_manager", "department"]).optional(),
  title: z.string().trim().min(5, "Your theme needs at least 5 characters.").max(150),
  description: z.string().trim().max(1500).default(""),
  intent: z.enum(["draft", "submit"]),
})

async function requireOpenWindow(context: AnniversaryContext, category: AnniversaryKind) {
  if (context.participationDisabled) return jsonError(PARTICIPATION_DISABLED_MESSAGE, 403)
  if (category === "department" && !context.capabilities.departmentHod) {
    return jsonError("Your assigned role cannot submit a department theme.", 403)
  }
  if (category !== "department" && category !== context.capabilities.kind) {
    return jsonError("Your role cannot submit this theme category.", 403)
  }
  const state = windowState(await loadPeriod(context.admin), category)
  if (state === "open") return null
  if (state === "closed") return jsonError(CLOSED_TITLE, 409)
  return jsonError("Theme submissions have not opened yet.", 409)
}

export async function POST(request: NextRequest) {
  try {
    const context = await getAnniversaryContext()
    if ("error" in context) return context.error

    const parsed = themeSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Please check your theme.", 400)

    const { admin, userId, capabilities, profile } = context
    const kind = parsed.data.category ?? capabilities.kind
    if (!kind) return jsonError("Your role does not submit themes.", 403)
    const closed = await requireOpenWindow(context, kind)
    if (closed) return closed
    const { id, title, description, intent } = parsed.data
    const now = new Date().toISOString()
    const themes = () => admin.from("anniversary_themes")

    let status: ThemeStatus
    let savedId: string

    if (kind === "department") {
      if (!profile.departmentId) return jsonError("Your profile has no department.", 409)
      const { data: departmentRows, error } = await themes()
        .select("id, status, author_id")
        .eq("category", "department")
        .eq("department_id", profile.departmentId)
      if (error) throw error
      const alreadyForwarded = (departmentRows || []).find((row) => ["forwarded", "recommended", "final"].includes(row.status))
      if (alreadyForwarded) {
        return jsonError("Your department has already selected its one official theme for the Secretariat.", 409)
      }
      const ownDraft = (departmentRows || []).find((row) => row.status === "draft" && row.author_id === userId)
      if (id && (!ownDraft || ownDraft.id !== id)) return jsonError("Only your own draft can be edited.", 403)

      status = intent === "submit" ? "submitted" : "draft"
      const values = {
        title,
        description,
        status,
        author_id: userId,
        updated_at: now,
        submitted_at: intent === "submit" ? now : null,
      }
      const result = ownDraft
        ? await themes().update(values).eq("id", ownDraft.id).eq("author_id", userId).eq("status", "draft").select("id").maybeSingle()
        : await themes()
            .insert({ ...values, category: kind, department_id: profile.departmentId })
            .select("id")
            .maybeSingle()
      if (result.error?.code === "23505") {
        return jsonError("Another department head forwarded your department's official theme first.", 409)
      }
      if (result.error) throw result.error
      if (!result.data) return jsonError("This theme changed while you were editing. Please refresh.", 409)
      savedId = result.data.id
    } else {
      const region = (await loadRegionResolver(admin))(profile.locationId)
      if (!region) return jsonError("Your work location is not linked to a regional office.", 409)

      if (id) {
        const { data: current, error } = await themes()
          .select("id, status, region_location_id, category")
          .eq("id", id)
          .eq("author_id", userId)
          .neq("category", "department")
          .maybeSingle()
        if (error) throw error
        if (!current) return jsonError("Theme not found.", 404)
        if (current.category !== kind || current.region_location_id !== region.id) {
          return jsonError("This theme is outside your role or region.", 403)
        }
        if (!["draft", "submitted"].includes(current.status)) {
          return jsonError("This theme has been shortlisted and can no longer be edited.", 409)
        }

        status = intent === "submit" || current.status === "submitted" ? "submitted" : "draft"
        const result = await themes()
          .update({
            title,
            description,
            status,
            updated_at: now,
            ...(current.status === "draft" && status === "submitted" ? { submitted_at: now } : {}),
          })
          .eq("id", id)
          .eq("status", current.status)
          .select("id")
          .maybeSingle()
        if (result.error?.code === "23505") {
          return jsonError("Another Regional Manager has already submitted your region's single theme.", 409)
        }
        if (result.error) throw result.error
        if (!result.data) return jsonError("This theme changed while you were editing. Please refresh.", 409)
        savedId = result.data.id
      } else {
        const { count, error: countError } = await themes()
          .select("id", { count: "exact", head: true })
          .eq("author_id", userId)
        if (countError) throw countError
        if ((count || 0) >= MAX_THEMES_PER_OFFICER) {
          return jsonError(`You can keep up to ${MAX_THEMES_PER_OFFICER} themes. Edit or delete one first.`, 409)
        }

        status = intent === "submit" ? "submitted" : "draft"
        const result = await themes()
          .insert({
            author_id: userId,
            category: kind,
            region_location_id: region.id,
            region_scope_id: region.scopeId,
            department_id: profile.departmentId,
            title,
            description,
            status,
            submitted_at: intent === "submit" ? now : null,
          })
          .select("id")
          .single()
        if (result.error) throw result.error
        savedId = result.data.id
      }
    }

    await auditAnniversary(
      admin,
      userId,
      status === "draft" ? "THEME_DRAFT_SAVED" : "THEME_SUBMITTED",
      savedId,
      { title, description, status },
    )
    return NextResponse.json({ id: savedId, status })
  } catch (error) {
    console.error("[anniversary] Saving theme failed:", error)
    return jsonError("Your theme could not be saved. Please try again.", 500)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const context = await getAnniversaryContext()
    if ("error" in context) return context.error
    const id = z.string().uuid().safeParse(request.nextUrl.searchParams.get("id"))
    if (!id.success) return jsonError("A valid theme is required.", 400)
    const category = z.enum(["district", "regional_hr", "regional_manager", "department"]).safeParse(
      request.nextUrl.searchParams.get("category"),
    )
    if (!category.success) return jsonError("A valid theme category is required.", 400)

    const { admin, userId, profile, capabilities } = context

    if (capabilities.canManagePeriod && category.data !== "department") {
      const { data: target, error: targetError } = await admin
        .from("anniversary_themes")
        .select("id, title, category, status")
        .eq("id", id.data)
        .maybeSingle()
      if (targetError) throw targetError
      if (!target) return jsonError("Theme not found.", 404)
      if (target.category !== category.data) return jsonError("The selected category does not match this theme.", 409)

      if (target.status !== "draft") {
        if (!canAdminDeleteRegionalTheme(capabilities.canManagePeriod, target.category, target.status as ThemeStatus)) {
          return jsonError("Only submitted or shortlisted regional themes that have not been forwarded can be deleted.", 409)
        }

        const { data: deleted, error: deleteError } = await admin
          .from("anniversary_themes")
          .delete()
          .eq("id", id.data)
          .eq("category", category.data)
          .in("status", ["submitted", "shortlisted"])
          .select("id, title, category, status")
          .maybeSingle()
        if (deleteError) throw deleteError
        if (!deleted) return jsonError("The Regional Manager may have forwarded this theme. Refresh and try again.", 409)

        await auditAnniversary(admin, userId, "ADMIN_REGIONAL_THEME_DELETED", id.data, null, deleted)
        return NextResponse.json({ ok: true })
      }
    }

    const closed = await requireOpenWindow(context, category.data)
    if (closed) return closed

    let query = admin.from("anniversary_themes").delete().eq("id", id.data).eq("status", "draft")
    query = category.data === "department"
      ? query.eq("category", "department").eq("department_id", profile.departmentId!).eq("author_id", userId)
      : query.eq("category", category.data).eq("author_id", userId)
    const { data, error } = await query.select("id, title")
    if (error) throw error
    if (!data?.length) return jsonError("Only your own drafts can be deleted.", 409)

    await auditAnniversary(admin, userId, "THEME_DRAFT_DELETED", id.data, null, data[0])
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error("[anniversary] Deleting draft failed:", error)
    return jsonError("The draft could not be deleted.", 500)
  }
}
