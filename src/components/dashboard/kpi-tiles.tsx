"use client";
// The five KPI tiles under the scorecard (v4 GenUiC2 "kpi-tiles.tsx"): value, sub line, sparkline and the change against the previous period.
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { TierBar, TierLegend } from "@/components/dashboard/shared";
import { useDash } from "@/components/dashboard/state";
import type { BreakdownRow, DashboardResponse, SeriesPoint, Totals } from "@/lib/dashboard-types";
import { compact, int, usd } from "@/lib/format";
import { priceFor } from "@/lib/pricing";
import { changeTone, costPerActiveHour, costPerMessage, costPerMillionSplit, costPerMillionTokens, mtokPerActiveHour, savedByRouting, tokensPerActiveHour } from "@/lib/rate";

const cacheHit = (t: Totals) => { const d = t.input + t.cache_read + t.cache_write; return d > 0 ? (t.cache_read / d) * 100 : null; };

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <div className="h-8" />;
  const max = Math.max(...values, 1e-9);
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${(30 - (v / max) * 28).toFixed(1)}`).join(" ");
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-8 w-full text-muted-foreground" aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

const TONE = { better: "text-green-600 dark:text-green-500", worse: "text-red-600 dark:text-red-500", same: "text-muted-foreground" };
/** Relative change in whole percent (under 0.5% reads 0); lowerIsBetter undefined leaves it grey. */
function Change({ cur, prev, label, lowerIsBetter }: { cur: number | null; prev: number | null; label: string; lowerIsBetter?: boolean }) {
  if (cur === null || prev === null || !(prev > 0)) return <p data-tone="same" className="flex items-center gap-1 text-xs text-muted-foreground">No data {label}</p>;
  const raw = ((cur - prev) / prev) * 100, r = Math.abs(raw) < 0.5 ? 0 : Math.round(raw);
  const tone = lowerIsBetter === undefined ? "same" : changeTone(r, lowerIsBetter);
  const Icon = r > 0 ? ArrowUpRight : r < 0 ? ArrowDownRight : Minus;
  return (
    <p data-tone={tone} className={`flex items-center gap-1 text-xs ${TONE[tone]}`}>
      <Icon className="size-3.5" aria-hidden /><span className="tabular-nums">{r > 0 ? "+" : ""}{r}%</span> {label}
    </p>
  );
}

const note = "text-xs text-muted-foreground tabular-nums";
function Tile({ title, value, sub, spark, children, hint }: { title: string; value: string; sub: string; spark: number[]; children?: ReactNode; hint?: string }) {
  return (
    <div data-testid="kpi-tile" title={hint} className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4">
      <p className="text-sm text-muted-foreground">{title}</p>
      <p className="text-2xl leading-tight font-semibold tracking-tight tabular-nums">{value}</p>
      <p className={`min-h-4 ${note}`}>{sub}</p>
      <Spark values={spark} />
      {children}
    </div>
  );
}

/** Sum the underlying increments once, regardless of the plot's running-total setting. */
export function ModelMix({ series }: { series: Pick<SeriesPoint, "models">[] }) {
  const [exact, setExact] = useState(false);
  const byModel: Record<string, number> = Object.create(null);
  for (const x of series) for (const [m, v] of Object.entries(x.models ?? {})) byModel[m] = (byModel[m] ?? 0) + v.tokens;
  if (!Object.values(byModel).some((n) => n > 0)) return null;
  return (
    <div className="my-1 grid min-w-0 gap-2" role="group" aria-label="Model mix">
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <h3 className="font-medium">Model mix</h3>
        <button type="button" aria-label="Exact token counts" aria-pressed={exact} onClick={() => setExact(!exact)}
          className="min-h-7 rounded-md border px-2 aria-pressed:bg-foreground aria-pressed:text-background">Exact</button>
      </div>
      <TierBar by={byModel} fmt={compact} />
      <TierLegend by={byModel} fmt={exact ? int : compact} />
    </div>
  );
}

export function KpiTiles({ d, name }: { d: DashboardResponse; name: string }) {
  const { otherTool, tool } = useDash();
  const unpriced = ((d.breakdowns as unknown as Record<string, BreakdownRow[]>).model ?? []).filter((r) => r.tokens > 0 && !priceFor(r.key)).reduce((s, r) => s + r.tokens, 0);
  const t = d.totals, p = d.prevTotals, full = d.prevFullTotals;
  const label = `vs previous ${name}${full ? ", same point" : ""}`;
  const series = d.series;
  const perHour = costPerActiveHour(t), perM = costPerMillionTokens(t), perMsg = costPerMessage(t), routing = savedByRouting(t);
  const split = costPerMillionSplit(t, d.totalsByTier);
  const hrs = Math.round(t.active_minutes / 60), hit = cacheHit(t), tph = tokensPerActiveHour(t);
  const hint = [
    "Cost per active minute × 60: the rate for a continuous hour of work, so idle minutes don't dilute it",
    tph !== null ? `Tokens per active hour: ${compact(tph)}/h` : "",
    hit !== null ? `Cache hit ${Math.round(hit)}%: ${compact(t.cache_read)} read, ${compact(t.cache_write)} written` : "",
    costPerActiveHour(p) !== null ? `Previous window: ${usd(costPerActiveHour(p)!)}/h` : "",
    full && costPerActiveHour(full) !== null ? `Previous ${name}: ${usd(costPerActiveHour(full)!)}/h over the whole window` : "",
  ].filter(Boolean).join(". ");
  const total = (text: string, testid?: string) => (full ? <p data-testid={testid} className={note}>Previous {name}: {text} in total</p> : null);
  return (
    <section aria-label="Totals" className="grid grid-cols-2 gap-3 lg:grid-cols-5 [&>*:last-child]:col-span-2 lg:[&>*:last-child]:col-span-1">
      <Tile title="Tokens" value={compact(t.tokens)} sub={`${compact(t.output)} output`} spark={series.map((x) => x.totalTokens)}>
        <ModelMix series={series} />
        <Change cur={t.tokens} prev={p.tokens} label={label} />
        {full ? total(compact(full.tokens), "last-week-total") : null}
      </Tile>
      <Tile title="Cost" value={usd(t.cost)} sub={otherTool ? `API-equivalent, not your ${tool.plan} plan` : "at list prices"} spark={series.map((x) => x.totalCost)}>
        <Change cur={t.cost} prev={p.cost} label={label} />
        {full ? total(usd(full.cost), "last-week-total") : null}
        {unpriced > 0 ? <p data-testid="no-price" className={note}>{compact(unpriced)} tokens have no known price and are not in this sum</p> : null}
        {routing && !otherTool ? <p data-testid="routing-savings" className={note}>{usd(routing.opus)} at Opus rates: routing saved {usd(routing.saved)} ({Math.round(routing.pct)}%)</p> : null}
      </Tile>
      <Tile title="Cost per active hour" hint={hint} value={perHour === null ? "-" : `${usd(perHour)}/h`} sub={perHour === null ? "no activity" : `${hrs} active hour${hrs === 1 ? "" : "s"}`}
        spark={series.map((x) => (x.activeMinutes > 0 ? (x.totalCost / x.activeMinutes) * 60 : 0))}>
        <Change cur={perHour} prev={costPerActiveHour(p)} label={label} />
        <div data-testid="volume-change" className={note}>Volume (M tokens/h): <Change cur={mtokPerActiveHour(t)} prev={mtokPerActiveHour(p)} label={label} /></div>
      </Tile>
      <Tile title="Cost per million tokens" hint="Cost divided by tokens. The main driver is the share of cheap cache reads versus new tokens; larger models also cost more per token than smaller ones"
        value={perM === null ? "-" : `${usd(perM)} / M`} sub={perM === null ? "no tokens" : perMsg === null ? "" : `${usd(perMsg)} per message`}
        spark={series.map((x) => (x.totalTokens > 0 ? (x.totalCost / x.totalTokens) * 1e6 : 0))}>
        <Change cur={perM} prev={costPerMillionTokens(p)} label={label} lowerIsBetter />
        {split ? <p data-testid="cpm-split" className={note}>Output {usd(split.output)} - cache read {usd(split.cache_read)} - cache write {usd(split.cache_write)} - input {usd(split.input)}</p> : null}
        {perMsg !== null ? <div data-testid="cost-per-message" className={note}>Per message: {usd(perMsg)} <Change cur={perMsg} prev={costPerMessage(p)} label={label} lowerIsBetter /></div> : null}
        {t.cache_write > 0 && !otherTool ? <p data-testid="cache-write-split" className={note}>Cache writes: {Math.round((t.cache_write_1h / t.cache_write) * 100)}% at the 1-hour rate (2x), rest 5-minute (1.25x)</p> : null}
      </Tile>
      <Tile title="Sessions" value={int(t.sessions)} sub="with at least one message" spark={series.map((x) => x.sessions)}>
        <Change cur={t.sessions} prev={p.sessions} label={label} />
        {full ? total(int(full.sessions)) : null}
      </Tile>
    </section>
  );
}
