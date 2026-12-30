"use client";
import { Breakdown } from "@/components/spend/breakdown";
import { Efficiency, SpendTrends } from "@/components/spend/efficiency";
import { TokenChart } from "@/components/spend/token-chart";
import { CiCard, CostBySource, useCi } from "@/components/spend/cost-source";
import { Context } from "@/components/spend/context";
import { KindCard } from "@/components/spend/kind";
import { NotRecorded } from "@/components/spend/not-recorded";
import { Mechanical } from "@/components/spend/mechanical";
import { TierOutcomes } from "@/components/spend/tier-outcomes";
import { SessionDrawer } from "@/components/spend/drawer";
import { Sessions } from "@/components/spend/sessions";
import { useState } from "react";
import { EmptyRange } from "@/components/dashboard/states";
import { useDash } from "@/components/dashboard/state";
import { WeekLabel } from "@/components/dashboard/week-label";
import { Button } from "@/components/ui/button";

const Sk = ({ className }: { className: string }) => <div data-slot="skeleton" className={`animate-pulse rounded-xl bg-muted ${className}`} />;

export default function Spend() {
  const { data, error, refetch, account, tz, otherTool, hasClaude } = useDash();
  const [session, setSession] = useState<{ id: string; pc?: string } | null>(null);
  const open = (id: string, pc?: string) => setSession({ id, pc });
  const [ciOpen, setCiOpen] = useState(false);
  const ci = useCi(data, account, tz);
  if (!data && error) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6">
        <p className="font-medium">Could not load the dashboard.</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" className="h-8" onClick={refetch}>Retry</Button>
      </div>
    );
  }
  if (!data) return <div className="space-y-4" aria-busy="true" aria-label="Loading"><Sk className="h-80 w-full" /><Sk className="h-96 w-full" /></div>;
  if (data.totals.messages === 0) return <div className="flex flex-col gap-4"><WeekLabel /><EmptyRange /></div>;
  return (
    <div className="flex flex-col gap-4 transition-opacity">
      <WeekLabel />
      <TokenChart d={data} />
      <Breakdown d={data} />
      <Efficiency d={data} />
      <SpendTrends />
      <div className={`grid gap-4 ${otherTool && !hasClaude ? "" : "lg:grid-cols-[2fr_1fr]"}`}>
        <Sessions d={data} onOpen={open} />
        {otherTool ? <NotRecorded /> : <CostBySource d={data} ci={ci.data} open={ciOpen} onToggle={() => setCiOpen(!ciOpen)} />}
      </div>
      {ciOpen && !otherTool ? <CiCard d={data} ci={ci.data} onChanged={ci.reload} /> : null}
      {otherTool ? null : <Mechanical d={data} onOpen={open} />}
      {otherTool ? null : <TierOutcomes d={data} />}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
        <KindCard d={data} onOpen={open} />
        <Context d={data} />
      </div>
      <SessionDrawer id={session?.id ?? null} pc={session?.pc} onClose={() => setSession(null)} />
    </div>
  );
}
