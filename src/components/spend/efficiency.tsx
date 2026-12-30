"use client";
// Spend cards 3 and 4: Efficiency (four tiles, this period against the previous one) and Spend efficiency (this calendar week against last, from /api/spend-trends).
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import type { BreakdownRow, DashboardResponse, Totals } from "@/lib/dashboard-types";
import { compact, usd } from "@/lib/format";
import { changeTone, costPerActiveHour, costPerMillionTokens } from "@/lib/rate";

const TONE = { better: "text-green-600 dark:text-green-500", worse: "text-red-600 dark:text-red-500", same: "text-muted-foreground" };
const head = (title: string, sub: string) => (
  <div className="mb-3"><h2 className="font-semibold text-base">{title}</h2><p className="text-xs text-muted-foreground">{sub}</p></div>
);
const cacheHit = (t: Totals) => { const n = t.input + t.cache_read + t.cache_write; return n > 0 ? (t.cache_read / n) * 100 : null; };

function Change({ cur, prev, lowerIsBetter }: { cur: number | null; prev: number | null; lowerIsBetter: boolean }) {
  if (cur === null || prev === null || !(prev > 0)) return <span />;
  const raw = ((cur - prev) / prev) * 100, r = Math.abs(raw) < 0.5 ? 0 : Math.round(raw);
  if (r === 0) return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Minus className="size-3.5" aria-hidden />no change</span>;
  const tone = changeTone(r, lowerIsBetter), Icon = r > 0 ? ArrowUpRight : ArrowDownRight;
  return <span data-tone={tone} className={`inline-flex items-center gap-1 text-xs ${TONE[tone]}`}><Icon className="size-3.5" aria-hidden /><span className="tabular-nums">{Math.abs(r)}% vs previous period</span></span>;
}

export function Efficiency({ d }: { d: DashboardResponse }) {
  const { otherTool } = useDash();
  const t = d.totals, p = d.prevTotals;
  const kinds = ((d.breakdowns as unknown as Record<string, BreakdownRow[]>).agent_kind ?? []);
  const helper = t.cost > 0 ? (kinds.filter((k) => k.key !== "main").reduce((s, k) => s + k.cost, 0) / t.cost) * 100 : null;
  const hour = costPerActiveHour(t), million = costPerMillionTokens(t), hit = cacheHit(t);
  const tile = (title: string, value: string, change: React.ReactNode, note?: string) => (
    <div data-testid="efficiency-tile"><p className="text-xs text-muted-foreground">{title}</p><p className="text-2xl font-semibold tabular-nums">{value}</p>{change}{note ? <p className="text-xs text-muted-foreground">{note}</p> : null}</div>
  );
  return (
    <section id="efficiency" className="scroll-mt-20 rounded-xl border bg-card p-4 sm:p-5" aria-label="Efficiency" data-testid="efficiency-card">
      {head("Efficiency", "Is the money going further than in the previous period?")}
      <div className="grid grid-cols-2 gap-x-4 gap-y-5 lg:grid-cols-4">
        {tile("Cost per 1M tokens", million === null ? "-" : usd(million), <Change cur={million} prev={costPerMillionTokens(p)} lowerIsBetter />)}
        {tile("Cost per active hour", hour === null ? "-" : `${usd(hour)}/h`, <Change cur={hour} prev={costPerActiveHour(p)} lowerIsBetter />)}
        {tile("Cache reads (% of input)", hit === null ? "-" : `${Math.round(hit)}%`, <Change cur={hit} prev={cacheHit(p)} lowerIsBetter={false} />)}
        {tile("Helper share of cost", helper === null ? "-" : `${Math.round(helper)}%`, <span />, otherTool ? "Subagents" : "Scouts, workers and routers")}
      </div>
    </section>
  );
}

type Delta = { cur: number | null; prev: number | null; change: number | null; tone: "better" | "worse" | "same" };
type Trends = { deltas: Record<"cache_hit" | "opus_share" | "waste" | "avg_context" | "limit_per_pr", Delta> };
const sign = (c: number) => (c < 0 ? "-" : "+");
const TREND = [
  { id: "cache_hit", name: "Cache hit rate", fmt: (v: number) => `${Math.round(v * 100)}%`, diff: (c: number) => `${sign(c)}${Math.abs(Math.round(c * 100))} pts`, hint: "Share of the text the model read that came from cache (cheap). Higher is better." },
  { id: "opus_share", name: "Opus share of spend", fmt: (v: number) => `${Math.round(v * 100)}%`, diff: (c: number) => `${sign(c)}${Math.abs(Math.round(c * 100))} pts`, hint: "Share of the week's spend that went to Opus, the priciest model. Lower is usually better." },
  { id: "waste", name: "Waste", fmt: usd, diff: (c: number) => `${sign(c)}${usd(Math.abs(c))}`, hint: "Spend on sessions that produced no PR, plus stalled workers and retries. Lower is better." },
  { id: "avg_context", name: "Average context per call", fmt: compact, diff: (c: number) => `${sign(c)}${compact(Math.abs(c))}`, hint: "Tokens the model reads on an average call. Smaller contexts cost less. Lower is better." },
  { id: "limit_per_pr", name: "Weekly limit per merged PR", fmt: (v: number) => `${v.toFixed(1)}%`, diff: (c: number) => `${sign(c)}${Math.abs(c).toFixed(1)}%`, hint: "Percent of the weekly limit used divided by PRs merged that week. Lower is better." },
] as const;

export function SpendTrends() {
  const { account, otherTool } = useDash();
  const [t, setT] = useState<Trends | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    fetch(`/api/spend-trends${account ? `?account=${account}` : ""}`, { signal: ac.signal }).then((r) => (r.ok ? r.json() : null)).then(setT).catch(() => {});
    return () => ac.abort();
  }, [account]);
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Spend efficiency" data-testid="spend-trends">
      {head("Spend efficiency", "Is the money going further? This week against last, by calendar week (Monday to Sunday, UTC).")}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {t ? TREND.filter((m) => !(otherTool && m.id === "opus_share")).map((m) => {
          const x = t.deltas[m.id], Icon = (x.change ?? 0) < 0 ? ArrowDownRight : ArrowUpRight;
          return (
            <div key={m.id} data-testid={`trend-${m.id}`}>
              <p className="text-xs text-muted-foreground">{m.name}</p>
              <p className="text-xl font-semibold tabular-nums">{x.cur === null ? "-" : m.fmt(x.cur)}</p>
              {x.change === null ? null : <span data-tone={x.tone} className={`inline-flex items-center gap-1 text-xs ${TONE[x.tone]}`}><Icon className="size-3.5" aria-hidden /><span className="tabular-nums">{m.diff(x.change)} vs last week</span></span>}
              <p className="text-xs text-muted-foreground">{m.hint}</p>
            </div>
          );
        }) : null}
      </div>
    </section>
  );
}
