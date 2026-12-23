import { NextResponse } from "next/server"
import { createAdminClient, createClient } from "@/lib/supabase/server"
import { isHrLeaveOfficeRole, isRegionalHrOfficerRole } from "@/lib/leave-planning"
import {
  LEAVE_MEMO_CC_SETTINGS_KEY,
  getPermanentLeaveMemoCc,
  normalizePermanentLeaveMemoCc,
} from "@/lib/leave-memo-cc"

export const dynamic = "force-dynamic"

function normalizeRole(role: unknown) {
  return String(role || "").toLowerCase().trim().replace(/[\s-]+/g, "_")
}

function toSettingsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function canManagePermanentCc(role: string) {
  return ["admin", "administrator"].includes(role)
    || isHrLeaveOfficeRole(role)
    || isRegionalHrOfficerRole(role)
}

function cacheHeaders() {
  return {
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    Pragma: "no-cache",
    Expires: "0",
  }
}

async function authenticate() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { response: NextResponse.json({ error: "Authentication required." }, { status: 401 }) }

  const admin = await createAdminClient()
  const { data: profile, error: profileError } = await admin
    .from("user_profiles")
    .select("id, role, first_name, last_name")
    .eq("id", user.id)
    .maybeSingle()
  if (profileError || !profile) return { response: NextResponse.json({ error: "Profile not found." }, { status: 404 }) }

  return { admin, user, profile, role: normalizeRole(profile.role) }
}

export async function GET() {
  try {
    const auth = await authenticate()
    if ("response" in auth) return auth.response

    const { data: row, error } = await auth.admin
      .from("system_settings")
      .select("settings")
      .eq("id", 1)
      .maybeSingle()
    if (error) return NextResponse.json({ error: "Unable to load the permanent CC list." }, { status: 500, headers: cacheHeaders() })

    const settings = toSettingsRecord(row?.settings)
    const canManage = canManagePermanentCc(auth.role)
    const config = canManage ? toSettingsRecord(settings[LEAVE_MEMO_CC_SETTINGS_KEY]) : {}
    const updatedByName = typeof config.updatedByName === "string" ? config.updatedByName : null
    const updatedAt = typeof config.updatedAt === "string" ? config.updatedAt : null

    return NextResponse.json({
      permanentCc: getPermanentLeaveMemoCc(settings),
      updatedAt,
      updatedByName,
    }, { headers: cacheHeaders() })
  } catch (error) {
    console.error("[leave-memo-cc-settings] GET failed:", error)
    return NextResponse.json({ error: "Unable to load the permanent CC list." }, { status: 500, headers: cacheHeaders() })
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await authenticate()
    if ("response" in auth) return auth.response

    if (!canManagePermanentCc(auth.role)) {
      return NextResponse.json({ error: "Only HR Leave Office and Regional HR roles can edit the permanent CC list." }, { status: 403 })
    }

    const body = await request.json().catch(() => null)
    if (!body || !Array.isArray(body.permanentCc) || body.permanentCc.length > 30) {
      return NextResponse.json({ error: "Submit up to 30 CC recipients as a list." }, { status: 400 })
    }
    if (body.permanentCc.some((recipient: unknown) => typeof recipient !== "string" || recipient.length > 120)) {
      return NextResponse.json({ error: "Each CC recipient must be text no longer than 120 characters." }, { status: 400 })
    }

    const permanentCc = normalizePermanentLeaveMemoCc(body.permanentCc)
    const { data: current, error: readError } = await auth.admin
      .from("system_settings")
      .select("settings, updated_at")
      .eq("id", 1)
      .maybeSingle()
    if (readError) return NextResponse.json({ error: "Unable to save the permanent CC list." }, { status: 500 })

    const existingSettings = toSettingsRecord(current?.settings)
    const updatedAt = new Date().toISOString()
    const updatedByName = [auth.profile.first_name, auth.profile.last_name].filter(Boolean).join(" ").trim() || "HR Office"
    const settings = {
      ...existingSettings,
      [LEAVE_MEMO_CC_SETTINGS_KEY]: {
        recipients: permanentCc,
        updatedAt,
        updatedBy: auth.user.id,
        updatedByName,
      },
    }

    if (current) {
      let updateQuery = auth.admin
        .from("system_settings")
        .update({ settings, updated_at: updatedAt })
        .eq("id", 1)
      updateQuery = current.updated_at == null
        ? updateQuery.is("updated_at", null)
        : updateQuery.eq("updated_at", current.updated_at)
      const { data: updated, error: updateError } = await updateQuery.select("id").maybeSingle()
      if (updateError) return NextResponse.json({ error: "Unable to save the permanent CC list." }, { status: 500 })
      if (!updated) return NextResponse.json({ error: "Settings changed while you were editing. Reload and try again." }, { status: 409 })
    } else {
      const { error: insertError } = await auth.admin.from("system_settings").insert({ id: 1, settings, updated_at: updatedAt })
      if (insertError?.code === "23505") {
        return NextResponse.json({ error: "Settings changed while you were editing. Reload and try again." }, { status: 409 })
      }
      if (insertError) return NextResponse.json({ error: "Unable to initialize the permanent CC settings." }, { status: 500 })
    }

    return NextResponse.json({ success: true, permanentCc, updatedAt, updatedByName }, { headers: cacheHeaders() })
  } catch (error) {
    console.error("[leave-memo-cc-settings] PATCH failed:", error)
    return NextResponse.json({ error: "Unable to save the permanent CC list." }, { status: 500 })
  }
}
