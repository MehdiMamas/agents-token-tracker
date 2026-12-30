"use client";
// Spend card 11: long contexts, calls over 150k and 300k tokens, worker start size, cache after model switches (v4 ScreenSpend).
import { useDash } from "@/components/dashboard/state";
import { TierBar, TierLegend } from "@/components/dashboard/shared";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { periodName } from "@/lib/filters";
import { compact, int, usd } from "@/lib/format";
import { modelName, sortModels } from "@/lib/model-names";
import { useCard } from "@/lib/use-card";
import { CardError } from "./card-error";

type T = { calls: number; calls_150k: number; calls_300k: number; tokens: number; tokens_150k: number; tokens_300k: number; cache_read_tokens: number; cache_write_tokens: number };
type Ctx = { models: Record<string, T>; worker_start: { median: number; sessions: number }; switches: { calls: number; recache_usd: number; extra_usd: number }[] };
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

export function Context({ d }: { d: DashboardResponse }) {
  const { account, tz, range, otherTool } = useDash();
  const c = useCard<Ctx>("context-spend", d, account, tz);
  if (c.failed) return <CardError label="Long contexts" onRetry={c.reload} />;
  if (!c.data) return <section className="min-h-40 animate-pulse rounded-xl border bg-card" aria-busy="true" aria-label="Long contexts" />;
  const { models: totals = {}, worker_start: ws, switches } = c.data;
  const tiers = sortModels(Object.keys(totals));
  const sum = (f: (t: T) => number) => tiers.reduce((s, t) => s + f(totals[t]), 0);
  const by = (f: (t: T) => number) => Object.fromEntries(tiers.map((t) => [t, f(totals[t])]));
  const calls = sum((t) => t.calls), c150 = sum((t) => t.calls_150k);
  const sw = { n: switches.reduce((s, r) => s + r.calls, 0), extra: switches.reduce((s, r) => s + r.extra_usd, 0), re: switches.reduce((s, r) => s + r.recache_usd, 0) };
  const cr = sum((t) => t.cache_read_tokens), cw = sum((t) => t.cache_write_tokens);
  const bar = (n: 150 | 300) => {
    const f = (t: T) => (n === 150 ? t.tokens_150k : t.tokens_300k);
    return (
      <div className="mb-3 space-y-1.5" data-testid={`context-bar-${n}k`}>
        <p className="text-xs text-muted-foreground">Tokens in calls over {n === 150 ? "150,000" : "300,000"}: <span className="font-medium text-foreground tabular-nums">{compact(sum(f))}</span></p>
        <TierBar by={by(f)} fmt={compact} /><TierLegend by={by(f)} fmt={compact} />
      </div>
    );
  };
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Long contexts" data-testid="context-card">
      <div className="mb-3"><h2 className="font-semibold text-base">Long contexts</h2><p className="text-xs text-muted-foreground">Calls whose context was over 150k or 300k tokens, last {periodName(range, tz)}. Every call re-reads its whole context, so these cost the most.</p></div>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div><p className="text-xs text-muted-foreground">Calls over 150k</p><p className="font-semibold text-xl tabular-nums" data-testid="context-calls-150k">{int(c150)}</p><p className="text-xs tabular-nums text-muted-foreground">{pct(c150, calls)}% of {int(calls)} calls</p></div>
        {otherTool ? null : <div><p className="text-xs text-muted-foreground">Median worker start</p><p className="font-semibold text-xl tabular-nums" data-testid="context-worker-start">{compact(ws.median)} tokens</p><p className="text-xs text-muted-foreground">first call of {ws.sessions} workers</p></div>}
        <div><p className="text-xs text-muted-foreground">Cache after model switches</p><p className="font-semibold text-xl tabular-nums" data-testid="context-recache">{usd(sw.re)}</p><p className="text-xs text-muted-foreground">{sw.n} switches, {usd(sw.extra)} more than reading it from cache</p></div>
      </div>
      {bar(150)}{bar(300)}
      <div className="mt-3">
        <p className="mb-1 px-2 text-xs text-muted-foreground">Share of each model&apos;s tokens (and calls) in long contexts</p>
        <ul className="flex flex-col gap-1">
          {tiers.map((t) => { const x = totals[t]; return (
            <li key={t} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-2 text-sm" data-testid={`context-tier-${t}`}>
              <span className="flex items-center gap-1.5">{modelName(t)}</span>
              <span className="text-right tabular-nums">over 150k {pct(x.tokens_150k, x.tokens)}% ({x.calls_150k} calls) · over 300k {pct(x.tokens_300k, x.tokens)}% ({x.calls_300k} calls)</span>
            </li>); })}
        </ul>
      </div>
      <div className="mt-4 space-y-1.5" data-testid="context-cache">
        <p className="text-xs text-muted-foreground">Cache tokens: read <span className="font-medium text-foreground tabular-nums">{compact(cr)}</span> · written <span className="font-medium text-foreground tabular-nums">{compact(cw)}</span> ({pct(cw, cr + cw)}% written)</p>
        <TierBar by={by((t) => t.cache_write_tokens)} fmt={compact} /><TierLegend by={by((t) => t.cache_write_tokens)} fmt={compact} />
        <p className="text-xs text-muted-foreground">Bar: cache tokens written per model. A switch makes the new model write the context again.</p>
      </div>
    </section>
  );
}
