import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { AnniversaryPortal } from "@/components/anniversary/anniversary-portal"
import { getAnniversaryCapabilities } from "@/lib/anniversary"
import { createAdminClient, createClientAndGetUser } from "@/lib/supabase/server"

export const metadata: Metadata = { title: "80th Anniversary Theme | QCC Attendance" }

export default async function AnniversaryThemePage({
  searchParams,
}: {
  searchParams: Promise<{ compose?: string; focus?: string }>
}) {
  const { user } = await createClientAndGetUser()
  if (!user) redirect("/auth/login")

  const admin = await createAdminClient()
  const { data: profile } = await admin
    .from("user_profiles")
    .select("role, is_active, departments(name)")
    .eq("id", user.id)
    .maybeSingle()

  const department = Array.isArray(profile?.departments) ? profile.departments[0] : profile?.departments
  const departmentName = String((department as { name?: string } | null)?.name || "")
  if (!profile || profile.is_active === false || !getAnniversaryCapabilities(profile.role, departmentName).authorised) {
    redirect("/dashboard/attendance")
  }

  const { compose, focus } = await searchParams
  const reminderFocus = ["personal", "department", "regional"].includes(focus || "") ? focus as "personal" | "department" | "regional" : undefined
  return <AnniversaryPortal userId={user.id} compose={compose === "1"} focus={reminderFocus} />
}
