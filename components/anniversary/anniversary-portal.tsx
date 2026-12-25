"use client"

import useSWR from "swr"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { anniversaryFetcher, type AnniversaryDashboard } from "@/lib/anniversary"
import { EmptyNote, festiveFont } from "./festive"
import { AnniversaryHero } from "./hero"
import { MyThemePanel } from "./my-theme-panel"
import { ParticipationPanel } from "./participation-panel"
import { PeriodManager } from "./period-manager"
import { AdminRegionalSubmissionsPanel, RegionalPanel } from "./regional-panel"
import { DepartmentThemesPanel, SecretariatPanel } from "./secretariat-panel"

export function AnniversaryPortal({
  userId,
  compose,
  focus,
}: {
  userId: string
  compose: boolean
  focus?: "personal" | "department" | "regional"
}) {
  const { data, error, mutate } = useSWR<AnniversaryDashboard>(
    `/api/anniversary?u=${userId}`,
    anniversaryFetcher,
    { refreshInterval: 60_000 },
  )

  if (!data) {
    return (
      <div className={`${festiveFont.variable} flex flex-col gap-4 py-10`}>
        {error ? (
          <>
            <EmptyNote emoji="⚠️">{error.message}</EmptyNote>
            <Button onClick={() => void mutate()} className="self-center">
              Try again
            </Button>
          </>
        ) : (
          <p role="status" className="text-center text-muted-foreground">
            Setting up the celebration... 🎉
          </p>
        )}
      </div>
    )
  }

  const { capabilities } = data
  const onSaved = () => mutate()
  const departmentReminderFocus = compose && capabilities.departmentHod && focus !== "regional" && (
    focus === "department" || (!focus && !data.departmentThemes.some((theme) => ["forwarded", "recommended", "final"].includes(theme.status)))
  )
  const regionalReminderFocus = compose && focus === "regional"
  const tabs = [
    capabilities.kind && { value: "mine", label: "✍️ My theme" },
    capabilities.departmentHod && { value: "department", label: "🏢 Department theme" },
    capabilities.isSecretariat && { value: "department-themes", label: "🏢 Department themes" },
    (capabilities.canShortlist || capabilities.canApproveRegion) && { value: "regional", label: "🌟 Regional selection" },
    capabilities.canManagePeriod && { value: "regional-admin", label: "Regional submissions" },
    capabilities.isSecretariat && { value: "secretariat", label: "🏛️ QCC Management" },
    capabilities.isCommittee && { value: "committee", label: "🏆 COCOBOD committee decision" },
    capabilities.isSecretariat && { value: "participation", label: "📊 Participation" },
    capabilities.isSecretariat && { value: "period", label: "⏰ Submission period" },
  ].filter(Boolean) as Array<{ value: string; label: string }>

  return (
    <div className={`${festiveFont.variable} flex min-w-0 flex-col gap-6`}>
      <AnniversaryHero dashboard={data} />

      {data.finalTheme && (
        <section aria-labelledby="official-theme" className="flex flex-col items-center gap-2 rounded-3xl bg-gold px-6 py-8 text-center text-cocoa">
          <h2 id="official-theme" className="text-sm font-bold">
            🏆 THE OFFICIAL 80th ANNIVERSARY THEME 🏆
          </h2>
          <p className="text-balance font-festive text-3xl font-extrabold leading-tight sm:text-4xl">
            &ldquo;{data.finalTheme.title}&rdquo;
          </p>
          <p className="text-sm">
            Proposed by {data.finalTheme.authorName} · {data.finalTheme.origin} 👏
          </p>
        </section>
      )}

      <Tabs defaultValue={departmentReminderFocus ? "department" : regionalReminderFocus ? "regional" : tabs[0]?.value} className="min-w-0 gap-5">
        <TabsList className="h-auto w-full flex-wrap justify-start gap-2 bg-transparent p-0">
          {tabs.map((tab) => (
            <TabsTrigger
              key={tab.value}
              value={tab.value}
              className="h-10 flex-none rounded-full border border-border px-4 font-festive text-base font-bold data-[state=active]:border-cocoa data-[state=active]:bg-cocoa data-[state=active]:text-gold"
            >
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {capabilities.kind && (
          <TabsContent value="mine">
            <MyThemePanel dashboard={data} userId={userId} mode="personal" autoFocus={compose && !departmentReminderFocus && !regionalReminderFocus} onSaved={onSaved} />
          </TabsContent>
        )}
        {capabilities.departmentHod && (
          <TabsContent value="department">
            <MyThemePanel dashboard={data} userId={userId} mode="department" autoFocus={departmentReminderFocus || (compose && !capabilities.kind && !regionalReminderFocus)} onSaved={onSaved} />
          </TabsContent>
        )}
        {(capabilities.canShortlist || capabilities.canApproveRegion) && (
          <TabsContent value="regional">
            <RegionalPanel dashboard={data} onSaved={onSaved} />
          </TabsContent>
        )}
        {capabilities.canManagePeriod && (
          <TabsContent value="regional-admin">
            <AdminRegionalSubmissionsPanel themes={data.adminRegionalSubmissions} onSaved={onSaved} />
          </TabsContent>
        )}
        {capabilities.isSecretariat && (
          <>
            <TabsContent value="department-themes">
              <DepartmentThemesPanel dashboard={data} />
            </TabsContent>
            <TabsContent value="secretariat">
              <SecretariatPanel dashboard={data} onSaved={onSaved} />
            </TabsContent>
            <TabsContent value="participation">
              <ParticipationPanel />
            </TabsContent>
            <TabsContent value="period">
              <PeriodManager key={JSON.stringify(data.period)} dashboard={data} onSaved={onSaved} />
            </TabsContent>
          </>
        )}
        {capabilities.isCommittee && (
          <TabsContent value="committee">
            <SecretariatPanel dashboard={data} onSaved={onSaved} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  )
}
