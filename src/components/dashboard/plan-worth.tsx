"use client";
// What a Codex account's use this month would cost at OpenAI's API prices, against what its owner pays for the plan.
import { useCallback, useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { PlanForm, type PlanInfo, type PlanValue, type StoredPlan } from "@/components/dashboard/plan-form";
import { Button } from "@/components/ui/button";
import { PLAN_LABEL } from "@/lib/account-plan";
import { toolOf } from "@/lib/tools";
import { compact, usd } from "@/lib/format";

type Reply = { plan: StoredPlan; value: PlanValue; month?: { used_usd: number; unpriced_tokens: number } };

export function PlanWorth({ account }: { account: string }) {
  const { viewOnly } = useDash();
  const [r, setR] = useState<Reply | null>(null);
  const [info, setInfo] = useState<PlanInfo | null>(null);
  const [edit, setEdit] = useState(false);
  const load = useCallback(() => {
    Promise.all([
      fetch(`/api/account-plan?account=${encodeURIComponent(account)}`).then((x) => (x.ok ? x.json() : null)),
      fetch("/api/accounts").then((x) => (x.ok ? x.json() : null)),
    ]).then(([plan, list]: [Reply | null, { accounts: PlanInfo[] } | null]) => {
      setInfo(list?.accounts.find((a) => a.account === account) ?? { account, plan: null, organization: null });
      setR(plan); setEdit(false);
    }).catch(() => {});
  }, [account]);
  useEffect(() => { load(); }, [load]);
  if (!r?.month || !info) return null; // someone who may not see this account's plan
  const { used_usd: used, unpriced_tokens: rest } = r.month, paid = r.plan?.monthly_usd ?? 0;
  return (
    <section aria-label="Worth of the plan" data-testid="plan-worth" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <h2 className="text-sm font-medium">Worth of the plan, this month</h2>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{rest > 0 ? "over " : ""}{usd(used)} <span className="text-xl font-medium text-muted-foreground">at API prices</span></p>
        {r.plan ? <p className="text-sm tabular-nums">{paid > 0 ? <><b className="font-semibold">{rest > 0 ? "over " : ""}{(used / paid).toFixed(1)}x</b> the {usd(paid)} paid for {PLAN_LABEL[r.plan.plan]}</> : PLAN_LABEL[r.plan.plan]}
          {viewOnly || edit ? null : <Button variant="ghost" className="ml-2 h-8" onClick={() => setEdit(true)}>Change</Button>}</p> : null}
      </div>
      {rest > 0 ? <p className="text-sm text-muted-foreground">Another {compact(rest)} tokens this month came from cloud tasks or other devices. {toolOf(account).maker} doesn&apos;t say which model ran, so they have no price and the real worth is higher.</p> : null}
      {!viewOnly && (!r.plan || edit) ? (
        <>
          {r.plan ? null : <p className="text-sm text-muted-foreground">Pick the plan and type what it costs per month to compare.</p>}
          <PlanForm account={account} info={info} stored={r.plan} value={null} reload={load} />
        </>
      ) : null}
      <p className="text-xs text-muted-foreground">The month starts on the 1st, in UTC. Each model&apos;s own cost is on the Spend tab.</p>
    </section>
  );
}
