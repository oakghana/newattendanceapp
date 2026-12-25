import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { getAnniversaryCapabilities } from "@/lib/anniversary"
import { auditAnniversary, getAnniversaryContext, jsonError } from "@/lib/anniversary-server"

export const dynamic = "force-dynamic"

const accessSchema = z.object({
  userId: z.string().uuid("A valid participant is required."),
  disabled: z.boolean(),
})

export async function POST(request: NextRequest) {
  try {
    const context = await getAnniversaryContext()
    if ("error" in context) return context.error
    if (!context.capabilities.isSecretariat) return jsonError("Secretariat access is required.", 403)

    const parsed = accessSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Invalid request.", 400)
    const { userId: targetId, disabled } = parsed.data
    const { admin, userId: actorId } = context

    const { data: target, error: targetError } = await admin
      .from("user_profiles")
      .select("id, role, is_active, departments(name), geofence_locations!user_profiles_assigned_location_id_fkey(name)")
      .eq("id", targetId)
      .maybeSingle()
    if (targetError) throw targetError
    if (!target || target.is_active === false) return jsonError("That participant could not be found.", 404)

    const department = Array.isArray(target.departments) ? target.departments[0] : target.departments
    const location = Array.isArray(target.geofence_locations) ? target.geofence_locations[0] : target.geofence_locations
    const targetCapabilities = getAnniversaryCapabilities(
      target.role,
      String((department as { name?: string } | null)?.name || ""),
      String((location as { name?: string } | null)?.name || ""),
    )
    if (!targetCapabilities.kind && !targetCapabilities.departmentHod) {
      return jsonError("Only theme-submitting participants can be switched on or off.", 409)
    }

    if (disabled) {
      const { error } = await admin
        .from("anniversary_participant_exclusions")
        .upsert({ user_id: targetId, disabled_by: actorId, disabled_at: new Date().toISOString() }, { onConflict: "user_id" })
      if (error) throw error
    } else {
      const { error } = await admin.from("anniversary_participant_exclusions").delete().eq("user_id", targetId)
      if (error) throw error
    }

    await auditAnniversary(admin, actorId, disabled ? "PARTICIPANT_DISABLED" : "PARTICIPANT_ENABLED", null, {
      participant_id: targetId,
    })
    return NextResponse.json({ ok: true, userId: targetId, disabled })
  } catch (error) {
    console.error("[anniversary] Participant access update failed:", error)
    return jsonError("The participant's access could not be updated. Please try again.", 500)
  }
}
