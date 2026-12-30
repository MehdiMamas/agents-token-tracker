"use client";
// Spend card 9: helper jobs by model, how often the router moved one up (v4 ScreenSpend). Empty until the plugin sends router data.
import { useDash } from "@/components/dashboard/state";
import { TIER_NAME } from "@/components/dashboard/shared";
import type { DashboardResponse, Tier } from "@/lib/dashboard-types";
import { int, usd } from "@/lib/format";
import { useCard } from "@/lib/use-card";
import { CardError } from "./card-error";

export type Period = { tiers: { tier: string; jobs: number; escalated: number; escalation_rate: number | null; opus_share: number | null; costed_jobs: number; success_rate: number | null; cost_usd: number | null; avg_tool_calls: number | null }[]; top_rules: { rule: string; count: number }[] };
const rate = (v: number | null) => (v === null ? "-" : `${v}%`);

export function TierOutcomes({ d }: { d: DashboardResponse }) {
  const { account, tz } = useDash();
  const c = useCard<{ this_week: Period; last_week: Period }>("tier-outcomes", d, account, tz, false);
  if (c.failed) return <CardError label="Helper jobs by model" onRetry={c.reload} />;
  const cur = c.data?.this_week, prev = c.data?.last_week;
  const empty = !!cur && cur.tiers.every((t) => t.jobs === 0) && prev!.tiers.every((t) => t.jobs === 0);
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Helper jobs by model" data-testid="tier-outcomes-card" aria-busy={!c.data}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div><h2 className="font-semibold text-base">Helper jobs by model</h2><p className="text-xs text-muted-foreground">How many helper jobs ran on each model, and how often the router moved one up. Last 7 days, with the 7 before.</p></div>
        <button type="button" className="shrink-0 rounded-md border px-2 py-1 text-xs hover:bg-muted/60 disabled:opacity-50" disabled={!c.data} onClick={c.reload}>Refresh</button>
      </div>
      {!cur ? <div className="py-4 text-sm text-muted-foreground">Loading...</div> : empty ? (
        <div className="py-4 text-sm text-muted-foreground" data-testid="tier-outcomes-empty"><p>No router data uploaded yet.</p><p className="text-xs">Update the tracker plugin to 1.15.9 or newer so model-router decisions are sent.</p></div>
      ) : (
        <div className="space-y-4">
          <PeriodTable label="This week" p={cur} />
          <PeriodTable label="Last week" p={prev!} />
        </div>
      )}
    </section>
  );
}

const NA = "text-right text-xs text-muted-foreground";
function PeriodTable({ label, p }: { label: string; p: Period }) {
  const th = "px-2 py-1 font-normal";
  return (
    <div>
      <p className="mb-1 px-2 text-xs text-muted-foreground">{label}</p>
      <div className="overflow-x-auto" data-testid="tier-outcomes-table">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground">
            <th className={th}>Tier</th>{["Jobs", "Escalated", "Escalation rate", "Cost", "Success", "Tool calls", "Rework", "First-try CI"].map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}
          </tr></thead>
          <tbody>{p.tiers.map((t) => (
            <tr key={t.tier} className="border-t" data-tier={t.tier}>
              <td className="px-2 py-1.5"><span className="flex items-center gap-1.5"><i aria-hidden className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: `var(--tier-${t.tier})` }} />{TIER_NAME[t.tier as Tier]}</span></td>
              <td className="px-2 py-1.5 text-right tabular-nums">{int(t.jobs)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{int(t.escalated)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums" title={t.opus_share === null ? undefined : `${t.opus_share}% of escalations went to Opus`}>{rate(t.escalation_rate)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums" title={t.costed_jobs ? `Own cost of ${t.costed_jobs} of ${t.jobs} jobs (the rest are not linked)` : "No job of this tier is linked to its own usage yet"}>{t.cost_usd === null ? "-" : usd(t.cost_usd)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{rate(t.success_rate)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums" title="Average tool calls per job with an outcome line">{t.avg_tool_calls ?? "-"}</td>
              <td className={`px-2 py-1.5 ${NA}`}>not logged yet</td>
              <td className={`px-2 py-1.5 ${NA}`}>not logged yet</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {p.top_rules.length ? <p className="mt-2 px-2 text-xs text-muted-foreground" data-testid="tier-outcomes-rules">Top escalation rules: {p.top_rules.map((r) => `${r.rule} (${r.count})`).join(", ")}</p> : null}
    </div>
  );
}
