import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { isPast, type PeriodSettings } from "@/lib/anniversary"
import {
  auditAnniversary,
  getAnniversaryContext,
  jsonError,
  loadPeriod,
} from "@/lib/anniversary-server"

const date = z.string().datetime().nullable().optional()
const periodSchema = z.object({
  action: z.enum(["save", "open", "extend", "close", "reopen"]),
  opensAt: date,
  closesAt: date,
  regionalDeadline: date,
  departmentDeadline: date,
  reviewDeadline: date,
})

export async function POST(request: NextRequest) {
  try {
    const context = await getAnniversaryContext()
    if ("error" in context) return context.error
    if (!context.capabilities.canManagePeriod) {
      return jsonError("Only an Administrator can change the anniversary submission period.", 403)
    }

    const parsed = periodSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return jsonError("Please check the dates entered.", 400)
    const input = parsed.data
    const { admin, userId } = context
    const current = await loadPeriod(admin)
    const now = new Date()
    const nowIso = now.toISOString()
    const closesAt = input.closesAt || current.closes_at
    let changes: Partial<PeriodSettings>

    if (input.action === "close") {
      changes = { manually_closed: true }
    } else if (input.action === "extend") {
      if (!input.closesAt || !current.closes_at) return jsonError("Set a submission deadline before extending it.", 400)
      if (new Date(input.closesAt) <= new Date(current.closes_at) || new Date(input.closesAt) <= now) {
        return jsonError("The new closing time must be later than the current one.", 400)
      }
      changes = { closes_at: input.closesAt }
    } else if (input.action === "open" || input.action === "reopen") {
      if (!closesAt || new Date(closesAt) <= now) {
        return jsonError("Enter a closing date and time in the future first.", 400)
      }
      const opensAlready = current.opens_at && new Date(current.opens_at) <= now
      changes = {
        opens_at: input.action === "reopen" && opensAlready ? current.opens_at : nowIso,
        closes_at: closesAt,
        manually_closed: false,
        ...(isPast(current.department_deadline) ? { department_deadline: null } : {}),
      }
    } else {
      if (!input.opensAt || !input.closesAt) return jsonError("Opening and closing date and time are required.", 400)
      const opens = new Date(input.opensAt)
      const laterDates = [
        input.closesAt,
        input.regionalDeadline,
        input.departmentDeadline,
        input.reviewDeadline,
      ]
      if (laterDates.some((value) => value && new Date(value) <= opens)) {
        return jsonError("Every deadline must be after the opening time.", 400)
      }
      changes = {
        opens_at: input.opensAt,
        closes_at: input.closesAt,
        regional_deadline: input.regionalDeadline ?? null,
        department_deadline: input.departmentDeadline ?? null,
        review_deadline: input.reviewDeadline ?? null,
      }
    }

    const { error } = await admin
      .from("anniversary_theme_settings")
      .update({ ...changes, updated_by: userId, updated_at: nowIso })
      .eq("id", 1)
    if (error) throw error

    await auditAnniversary(admin, userId, `PERIOD_${input.action.toUpperCase()}`, null, changes, current)
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error("[anniversary] Period update failed:", error)
    return jsonError("The submission period could not be updated.", 500)
  }
}
