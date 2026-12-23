import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { CLOSED_TITLE, windowState, type ThemeStatus } from "@/lib/anniversary"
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
  title: z.string().trim().min(5, "Your theme needs at least 5 characters.").max(150),
  description: z.string().trim().max(1500).default(""),
  intent: z.enum(["draft", "submit"]),
})

async function requireOpenWindow(context: AnniversaryContext) {
  const { kind } = context.capabilities
  if (!kind) return jsonError("Your role does not submit themes.", 403)
  const state = windowState(await loadPeriod(context.admin), kind)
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

    const closed = await requireOpenWindow(context)
    if (closed) return closed

    const { admin, userId, capabilities, profile } = context
    const kind = capabilities.kind!
    const { id, title, description, intent } = parsed.data
    const now = new Date().toISOString()
    const themes = () => admin.from("anniversary_themes")

    let status: ThemeStatus
    let savedId: string

    if (kind === "department") {
      if (!profile.departmentId) return jsonError("Your profile has no department.", 409)
      const { data: existing, error } = await themes()
        .select("id, status")
        .eq("category", "department")
        .eq("department_id", profile.departmentId)
        .maybeSingle()
      if (error) throw error
      if (existing && existing.status !== "draft") {
        return jsonError("Your department's theme has already been forwarded and is locked.", 409)
      }

      status = intent === "submit" ? "forwarded" : "draft"
      const values = {
        title,
        description,
        status,
        author_id: userId,
        updated_at: now,
        submitted_at: intent === "submit" ? now : null,
        approved_by: intent === "submit" ? userId : null,
        approved_at: intent === "submit" ? now : null,
      }
      const result = existing
        ? await themes().update(values).eq("id", existing.id).eq("status", "draft").select("id").maybeSingle()
        : await themes()
            .insert({ ...values, category: kind, department_id: profile.departmentId })
            .select("id")
            .maybeSingle()
      if (result.error?.code === "23505") {
        return jsonError("Another department head saved a theme just now. Please refresh.", 409)
      }
      if (result.error) throw result.error
      if (!result.data) return jsonError("This theme changed while you were editing. Please refresh.", 409)
      savedId = result.data.id
    } else if (id) {
      const { data: current, error } = await themes()
        .select("id, status")
        .eq("id", id)
        .eq("author_id", userId)
        .neq("category", "department")
        .maybeSingle()
      if (error) throw error
      if (!current) return jsonError("Theme not found.", 404)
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
      if (result.error) throw result.error
      if (!result.data) return jsonError("This theme changed while you were editing. Please refresh.", 409)
      savedId = result.data.id
    } else {
      const region = (await loadRegionResolver(admin))(profile.locationId)
      if (!region) return jsonError("Your work location is not linked to a regional office.", 409)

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

    await auditAnniversary(
      admin,
      userId,
      status === "draft" ? "THEME_DRAFT_SAVED" : status === "forwarded" ? "THEME_FORWARDED" : "THEME_SUBMITTED",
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

    const closed = await requireOpenWindow(context)
    if (closed) return closed

    const { admin, userId, capabilities, profile } = context
    let query = admin.from("anniversary_themes").delete().eq("id", id.data).eq("status", "draft")
    query =
      capabilities.kind === "department"
        ? query.eq("category", "department").eq("department_id", profile.departmentId!)
        : query.eq("author_id", userId).neq("category", "department")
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
