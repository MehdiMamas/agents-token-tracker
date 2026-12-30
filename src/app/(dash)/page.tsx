"use client";
import { useDash } from "@/components/dashboard/state";
import { WeekLabel } from "@/components/dashboard/week-label";
import { AccountDays } from "@/components/usage/account-days";
import { UsageChart } from "@/components/usage/chart";
import { AccountLimits } from "@/components/usage/limits";
import { DeviceSync, RecentSessions } from "@/components/usage/links";
import { ModelMix, OverviewTotals } from "@/components/usage/summary";
import { Button } from "@/components/ui/button";
import { periodName } from "@/lib/filters";
import s from "@/components/usage/usage.module.css";

export default function Home() {
  const { data, error, refetch, range, tz, tool, loading, account, filters } = useDash();
  if (!data && error) return (
    <div role="alert" className={s.card + " " + s.pad}>
      <h2>Could not load the dashboard.</h2>
      <p className={s.muted}>{error}</p>
      <Button variant="outline" className="mt-3" onClick={refetch}>Retry</Button>
    </div>
  );
  if (!data) return (
    <div aria-busy="true" aria-label="Loading" className="space-y-4">
      <div className="h-32 animate-pulse rounded-xl bg-muted" />
      <div className="h-80 animate-pulse rounded-xl bg-muted" />
    </div>
  );
  return (
    <div key={account} aria-busy={loading} inert={loading} className={loading ? "opacity-60" : undefined}>
      {"preset" in range && (range.preset === "week" || range.preset === "5h") && <div className="mb-3"><WeekLabel /></div>}
      <OverviewTotals d={data} name={periodName(range, tz)} />
      <div className={s.grid + (data.limitReadings?.length ? " " + s.withHistory : "")}>
        <UsageChart d={data} />
        <ModelMix series={data.series} tool={tool} />
        <AccountLimits d={data} />
      </div>
      <AccountDays d={data} account={account} filters={filters} />
      <div className={s.grid}>
        <RecentSessions d={data} />
        <DeviceSync d={data} />
      </div>
    </div>
  );
}
