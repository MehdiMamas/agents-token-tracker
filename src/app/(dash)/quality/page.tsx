"use client";
import { useState } from "react";
import { Scorecard } from "@/components/dashboard/scorecard";
import { useDash } from "@/components/dashboard/state";
import { NextSteps, PrQuality, RecentPrs, TasksCard, useQuality } from "@/components/quality/cards";
import { CardError } from "@/components/spend/card-error";
import { SessionDrawer } from "@/components/spend/drawer";
import { Button } from "@/components/ui/button";

const Sk = ({ className }: { className: string }) => <div data-slot="skeleton" className={`animate-pulse rounded-xl bg-muted ${className}`} />;

export default function Quality() {
  const { data, error, refetch } = useDash();
  const q = useQuality(data);
  const [openId, setOpenId] = useState<string | null>(null);
  if (!data && error) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6">
        <p className="font-medium">Could not load the dashboard.</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" className="h-8" onClick={refetch}>Retry</Button>
      </div>
    );
  }
  if (!data || (!q.data && !q.failed)) return <div className="space-y-4" aria-busy="true" aria-label="Loading"><Sk className="h-40 w-full" /><Sk className="h-96 w-full" /></div>;
  if (!q.data) return <CardError label="Quality" onRetry={q.reload} />;
  return (
    <div className="flex flex-col gap-4 transition-opacity">
      <NextSteps q={q.data} />
      <Scorecard linked={false} />
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <RecentPrs q={q.data} />
        <TasksCard d={data} onOpen={setOpenId} />
      </div>
      <PrQuality q={q.data} />
      <SessionDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
