import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { AnniversaryPortal } from "@/components/anniversary/anniversary-portal"
import { getAnniversaryCapabilities } from "@/lib/anniversary"
import { createAdminClient, createClientAndGetUser } from "@/lib/supabase/server"

export const metadata: Metadata = { title: "80th Anniversary Theme | QCC Attendance" }

export default async function AnniversaryThemePage({
  searchParams,
}: {
  searchParams: Promise<{ compose?: string }>
}) {
  const { user } = await createClientAndGetUser()
  if (!user) redirect("/auth/login")

  const admin = await createAdminClient()
  const { data: profile } = await admin
    .from("user_profiles")
    .select("role, is_active")
    .eq("id", user.id)
    .maybeSingle()

  if (!profile || profile.is_active === false || !getAnniversaryCapabilities(profile.role).authorised) {
    redirect("/dashboard/attendance")
  }

  const { compose } = await searchParams
  return <AnniversaryPortal userId={user.id} compose={compose === "1"} />
}
