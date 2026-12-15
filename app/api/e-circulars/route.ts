import { NextResponse } from "next/server"
import { put } from "@vercel/blob"
import { createAdminClient, createClient } from "@/lib/supabase/server"

const PUBLISHERS = new Set(["admin", "administrator", "hr_records", "hr_records_officer", "hr_records_manager"])
const ADMINISTRATORS = new Set(["admin", "administrator"])
const ANALYSTS = new Set(["admin", "administrator", "hr_records", "hr_records_officer", "hr_records_manager"])

type AdminClient = Awaited<ReturnType<typeof createAdminClient>>

async function loadPendingApprovals(admin: AdminClient) {
  const { data } = await admin
    .from("e_circulars")
    .select("id,title,commentary,file_name,audience_roles,is_downloadable,submitted_at,published_by")
    .eq("approval_status", "pending_approval")
    .order("submitted_at", { ascending: false })
  const submitterIds = Array.from(new Set((data || []).map((item: any) => item.published_by).filter(Boolean)))
  const { data: submitters } = submitterIds.length
    ? await admin.from("user_profiles").select("id,first_name,last_name,position").in("id", submitterIds)
    : { data: [] }
  const submitterMap = new Map((submitters || []).map((submitter: any) => [submitter.id, submitter]))
  return (data || []).map((item: any) => {
    const submitter: any = submitterMap.get(item.published_by)
    return {
      ...item,
      publisher_name: submitter ? `${submitter.first_name || ""} ${submitter.last_name || ""}`.trim() || "HR Records" : "HR Records",
      publisher_position: submitter?.position || "HR Records",
    }
  })
}

async function actor() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const admin = await createAdminClient()
  const { data: profile } = await admin.from("user_profiles").select("id, role, assigned_location_id").eq("id", user.id).maybeSingle()
  return profile ? { user, profile, admin } : null
}

export async function GET() {
  const current = await actor()
  if (!current) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  const { data, error } = await current.admin.from("e_circulars").select("id,title,commentary,file_url,file_name,mime_type,is_downloadable,audience_roles,published_at,published_by").eq("is_published", true).order("published_at", { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const role = String(current.profile.role)
  const publishedByIds = Array.from(new Set((data || []).map((item: any) => item.published_by).filter(Boolean)))
  const visibleIds = (data || []).map((item: any) => item.id)
  const [{ data: publishers }, { data: reads, error: readStateError }] = await Promise.all([
    publishedByIds.length ? current.admin.from("user_profiles").select("id,first_name,last_name,role,position").in("id", publishedByIds) : Promise.resolve({ data: [] }),
    visibleIds.length ? current.admin.from("e_circular_reads").select("circular_id").eq("user_id", current.user.id).in("circular_id", visibleIds) : Promise.resolve({ data: [], error: null }),
  ])
  if (readStateError) console.error("[e-circulars] Read receipts unavailable:", readStateError.message)
  const publisherMap = new Map((publishers || []).map((publisher: any) => [publisher.id, publisher]))
  const includeUploader = ADMINISTRATORS.has(role)
  const enriched = (data || []).map((item: any) => {
    if (!includeUploader) return item
    const publisher = publisherMap.get(item.published_by)
    return { ...item, publisher_name: publisher ? `${publisher.first_name || ""} ${publisher.last_name || ""}`.trim() || "HR Records" : "HR Records", publisher_role: publisher?.role || "hr_records", publisher_position: publisher?.position || "HR Records" }
  })
  const visible = enriched.filter((item: any) => {
    if (!item.audience_roles?.length) return true
    if (item.audience_roles.includes(role)) return true
    if (item.audience_roles.includes("department_head_and_regional_manager") && ["department_head", "hod", "regional_manager", "rm"].includes(role)) return true
    if (item.audience_roles.includes("regional_hr_office") && ["regional_hr", "regional_hr_office", "regional_hr_officer", "regional_hr_leave_office", "regional_leave_office"].includes(role)) return true
    return false
  })
  const pendingApprovals = ADMINISTRATORS.has(role) ? await loadPendingApprovals(current.admin) : []
  return NextResponse.json({ circulars: visible, pendingApprovals, readCircularIds: (reads || []).map((read: any) => read.circular_id), readStateAvailable: !readStateError, canPublish: PUBLISHERS.has(role), canManage: ADMINISTRATORS.has(role), canViewAnalytics: ANALYSTS.has(role) })
}

export async function PUT(request: Request) {
  const current = await actor()
  if (!current) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (!ADMINISTRATORS.has(String(current.profile.role))) return NextResponse.json({ error: "Only Admin can edit circulars" }, { status: 403 })
  const form = await request.formData()
  const id = String(form.get("id") || "")
  const title = String(form.get("title") || "").trim()
  const commentary = String(form.get("commentary") || "").trim()
  const audienceRoles = JSON.parse(String(form.get("audienceRoles") || "[]"))
  const isDownloadable = String(form.get("isDownloadable") || "false") === "true"
  if (!id || !title) return NextResponse.json({ error: "Circular id and title are required" }, { status: 400 })
  const file = form.get("file")
  const updates: Record<string, unknown> = { title, commentary: commentary || null, audience_roles: Array.isArray(audienceRoles) ? audienceRoles : [], is_downloadable: isDownloadable, updated_at: new Date().toISOString() }
  if (file instanceof File && file.size > 0) {
    const allowed = ["application/pdf", "image/png", "image/jpeg", "image/webp"]
    if (!allowed.includes(file.type)) return NextResponse.json({ error: "Upload a PDF, PNG, JPG, or WEBP file" }, { status: 400 })
    if (file.size > 15 * 1024 * 1024) return NextResponse.json({ error: "Files must be 15MB or smaller" }, { status: 400 })
    const blob = await put(`e-circulars/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "-")}`, file, { access: "public", addRandomSuffix: true })
    Object.assign(updates, { file_url: blob.url, file_name: file.name, mime_type: file.type })
  }
  const { data, error } = await current.admin.from("e_circulars").update(updates).eq("id", id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ circular: data })
}

export async function DELETE(request: Request) {
  const current = await actor()
  if (!current) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (!ADMINISTRATORS.has(String(current.profile.role))) return NextResponse.json({ error: "Only Admin can delete circulars" }, { status: 403 })
  const { id } = await request.json()
  if (!id) return NextResponse.json({ error: "Circular id is required" }, { status: 400 })
  const { error } = await current.admin.from("e_circulars").update({ is_published: false, approval_status: "rejected", updated_at: new Date().toISOString() }).eq("id", id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true })
}

export async function PATCH(request: Request) {
  const current = await actor()
  if (!current) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (!ADMINISTRATORS.has(String(current.profile.role))) return NextResponse.json({ error: "Only Admin can approve or reject circulars" }, { status: 403 })
  const { id, decision } = await request.json()
  if (!id || !["approve", "reject"].includes(decision)) return NextResponse.json({ error: "Circular id and a valid decision are required" }, { status: 400 })
  const now = new Date().toISOString()
  const updates = decision === "approve"
    ? { approval_status: "approved", is_published: true, published_at: now, approved_by: current.user.id, approved_at: now, updated_at: now }
    : { approval_status: "rejected", is_published: false, updated_at: now }
  const { data, error } = await current.admin.from("e_circulars").update(updates).eq("id", id).eq("approval_status", "pending_approval").select("id").maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: "This circular is no longer waiting for approval." }, { status: 409 })
  return NextResponse.json({ success: true })
}

export async function POST(request: Request) {
  const current = await actor()
  if (!current) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (!PUBLISHERS.has(String(current.profile.role))) return NextResponse.json({ error: "Only HR Records users can publish circulars" }, { status: 403 })
  const form = await request.formData()
  const title = String(form.get("title") || "").trim()
  const commentary = String(form.get("commentary") || "").trim()
  const audienceRoles = JSON.parse(String(form.get("audienceRoles") || "[]"))
  const file = form.get("file")
  const isDownloadable = String(form.get("isDownloadable") || "false") === "true"
  if (!title || !(file instanceof File)) return NextResponse.json({ error: "Title and circular file are required" }, { status: 400 })
  const allowed = ["application/pdf", "image/png", "image/jpeg", "image/webp"]
  if (!allowed.includes(file.type)) return NextResponse.json({ error: "Upload a PDF, PNG, JPG, or WEBP file" }, { status: 400 })
  if (file.size > 15 * 1024 * 1024) return NextResponse.json({ error: "Files must be 15MB or smaller" }, { status: 400 })
  const blob = await put(`e-circulars/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "-")}`, file, { access: "public", addRandomSuffix: true })
  const isAdminPublisher = ADMINISTRATORS.has(String(current.profile.role))
  const now = new Date().toISOString()
  const approvalFields = isAdminPublisher
    ? { is_published: true, approval_status: "approved", approved_by: current.user.id, approved_at: now }
    : { is_published: false, approval_status: "pending_approval", submitted_by: current.user.id, submitted_at: now }
  const { data, error } = await current.admin.from("e_circulars").insert({ title, commentary: commentary || null, file_url: blob.url, file_name: file.name, mime_type: file.type, is_downloadable: isDownloadable, audience_roles: Array.isArray(audienceRoles) ? audienceRoles : [], published_by: current.user.id, ...approvalFields }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ circular: data, pendingApproval: !isAdminPublisher }, { status: 201 })
}
