"use client";
import { AgentView } from "@/components/dashboard/agent-view";
import { AccountDays } from "@/components/dashboard/account-days";
import { KpiTiles } from "@/components/dashboard/kpi-tiles";
import { LimitsStrip } from "@/components/dashboard/limits";
import { MainChart } from "@/components/dashboard/main-chart";
import { PlanWorth } from "@/components/dashboard/plan-worth";
import { Scorecard } from "@/components/dashboard/scorecard";
import { EmptyRange } from "@/components/dashboard/states";
import { useDash } from "@/components/dashboard/state";
import { DaysWithoutLogs, WeekLabel } from "@/components/dashboard/week-label";
import { Button } from "@/components/ui/button";
import { periodName } from "@/lib/filters";

const Sk = ({ className }: { className: string }) => <div data-slot="skeleton" className={`animate-pulse rounded-xl bg-muted ${className}`} />;

export default function Home() {
  const { data, error, refetch, range, tz, otherTool, account } = useDash();
  if (!data && error) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6">
        <p className="font-medium">Could not load the dashboard.</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" className="h-8" onClick={refetch}>Retry</Button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading">
        <Sk className="h-56 w-full" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Sk key={i} className="h-36" />)}</div>
        <Sk className="h-80 w-full" />
        <div className="grid gap-4 lg:grid-cols-2"><Sk className="h-96" /><Sk className="h-96" /></div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 transition-opacity">
      <WeekLabel />
      <AgentView d={data}>
      <LimitsStrip />
      <AccountDays />
      {otherTool && account ? <PlanWorth key={account} account={account} /> : null}
      <DaysWithoutLogs />
      {data.totals.messages === 0 ? <EmptyRange /> : (
        <>
          <Scorecard />
          <KpiTiles d={data} name={periodName(range, tz)} />
          <MainChart d={data} />
        </>
      )}
      </AgentView>
    </div>
  );
}
