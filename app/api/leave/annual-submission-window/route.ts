import { NextRequest, NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import {
  ANNUAL_LEAVE_WINDOW_SETTINGS_KEY,
  getAnnualLeaveWindowState,
  isAnnualLeaveDeadlinePassed,
} from "@/lib/annual-leave-window"

export const dynamic = "force-dynamic"

function normalizeRole(role: string | null | undefined) {
  return String(role || "").toLowerCase().trim().replace(/[\s-]+/g, "_")
}

async function getAuthenticatedProfile() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }

  const admin = await createAdminClient()
  const { data: profile, error: profileError } = await admin
    .from("user_profiles")
    .select("role, first_name, last_name")
    .eq("id", user.id)
    .maybeSingle()

  if (profileError || !profile) {
    return { response: NextResponse.json({ error: "Profile not found" }, { status: 404 }) }
  }

  return { admin, user, profile }
}

export async function GET() {
  try {
    const auth = await getAuthenticatedProfile()
    if ("response" in auth) return auth.response

    const { data: row, error } = await auth.admin
      .from("system_settings")
      .select("settings")
      .eq("id", 1)
      .maybeSingle()
    if (error) return NextResponse.json({ error: "Unable to load the annual leave window." }, { status: 500 })

    const state = getAnnualLeaveWindowState(row?.settings)
    const isAdmin = ["admin", "administrator"].includes(normalizeRole(auth.profile.role))

    return NextResponse.json({
      window: {
        leaveYear: state.leaveYear,
        deadline: state.deadline,
        deadlinePassed: state.deadlinePassed,
        isOpen: state.isOpen,
        ...(isAdmin ? {
          overrideOpen: state.overrideOpen,
          changedAt: state.changedAt,
          changedByName: state.changedByName,
          reason: state.reason,
        } : {}),
      },
    })
  } catch (error) {
    console.error("[annual-leave-window] GET failed:", error)
    return NextResponse.json({ error: "Unable to load the annual leave window." }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await getAuthenticatedProfile()
    if ("response" in auth) return auth.response

    if (!["admin", "administrator"].includes(normalizeRole(auth.profile.role))) {
      return NextResponse.json({ error: "Administrator access required." }, { status: 403 })
    }

    if (!isAnnualLeaveDeadlinePassed()) {
      return NextResponse.json({ error: "The admin override is available after the December 14, 2026 deadline." }, { status: 409 })
    }

    const body = await request.json().catch(() => null)
    if (!body || typeof body.isOpen !== "boolean") {
      return NextResponse.json({ error: "Choose whether to open or close the submission window." }, { status: 400 })
    }

    const reason = String(body.reason || "").trim().slice(0, 500)
    const { data: current, error: readError } = await auth.admin
      .from("system_settings")
      .select("settings")
      .eq("id", 1)
      .maybeSingle()
    if (readError) return NextResponse.json({ error: "Unable to update the annual leave window." }, { status: 500 })

    const existingSettings = current?.settings && typeof current.settings === "object" && !Array.isArray(current.settings)
      ? current.settings as Record<string, unknown>
      : {}
    const changedAt = new Date().toISOString()
    const changedByName = [auth.profile.first_name, auth.profile.last_name].filter(Boolean).join(" ").trim() || "Administrator"
    const settings = {
      ...existingSettings,
      [ANNUAL_LEAVE_WINDOW_SETTINGS_KEY]: {
        isOpen: body.isOpen,
        changedAt,
        changedBy: auth.user.id,
        changedByName,
        reason: reason || null,
      },
    }

    const { error: updateError } = await auth.admin
      .from("system_settings")
      .upsert({ id: 1, settings, updated_at: changedAt }, { onConflict: "id" })
    if (updateError) return NextResponse.json({ error: "Unable to update the annual leave window." }, { status: 500 })

    return NextResponse.json({
      success: true,
      window: {
        ...getAnnualLeaveWindowState(settings),
      },
    })
  } catch (error) {
    console.error("[annual-leave-window] PATCH failed:", error)
    return NextResponse.json({ error: "Unable to update the annual leave window." }, { status: 500 })
  }
}
