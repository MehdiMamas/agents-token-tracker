"use client";
// The main usage chart: stacked bars or lines per model tier, a table view, and the toggles above it (v4 GenUiC4 and SpecUiA4 "main-chart.tsx").
import { Settings, Table2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { LimitChart } from "@/components/dashboard/limit-chart";
import { fmtMetric, metricName } from "@/components/dashboard/shared";
import { useDash } from "@/components/dashboard/state";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleItem } from "@/components/ui/toggle-group";
import { type Chart, chartFromParams, DEFAULT_CHART, parseShape, parseStored, parseValues, pctAxis, SHAPES } from "@/lib/chart-type";
import { cumulate } from "@/lib/chart-type";
import { dayLabelLocal, hourLabel } from "@/lib/buckets";
import type { ByChoice, DashboardResponse, Metric, PctWindow, SeriesPoint } from "@/lib/dashboard-types";
import { futureMarks, nullFuture } from "@/lib/future";
import { familyOf, modelColor, modelName, sortModels } from "@/lib/model-names";
import { localDay, tzOffset } from "@/lib/tz";

/** One bucket: its values per exact model under `by`, flat as "m:<model>" for the chart library, which reads a dot in a key as a path. */
type Row = { t: string; total: number | null; top: string | null; [model: string]: string | number | null };
const id = (model: string) => `m:${model.replaceAll(".", "_")}`;
const isDay = (t: string) => t.length === 10;
const KEY = "tracker.chart"; // v4 SpecUiA2: URL params shape/values/chart win over this key
const SHAPE_HINT = { bars: "Stacked by model", line: "One line per model plus a total" } as const;
const SHAPE_NAME = { bars: "bars", line: "line" } as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function values(p: SeriesPoint, metric: Metric): [string, number][] {
  return Object.entries(p.models ?? {}).map(([k, v]) => {
    if (metric !== "pct") return [k, metric === "cost" ? v.cost : v.tokens];
    const t = familyOf(k), family = p.cost[t] ?? 0; // a family's % is split by cost, as the % itself is worked out
    return [k, family > 0 ? ((p.pct?.[t] ?? 0) * v.cost) / family : 0];
  });
}
export function displayRows(base: Row[], models: string[], cumulative: boolean, now: number, tz: string) {
  const ids = models.map(id);
  const values = cumulative ? cumulate(base as (Row & { total: number })[], ids) : base;
  return nullFuture(values, [...ids, "total"], now, tz);
}

function toRows(d: DashboardResponse, metric: Metric, models: string[]): Row[] {
  return d.series.map((p) => {
    const r: Row = { t: p.t, total: 0, top: null };
    for (const k of models) r[id(k)] = 0;
    for (const [k, v] of values(p, metric)) { r[id(k)] = v; r.total = (r.total ?? 0) + v; }
    for (const k of models) if (num(r, k) > 0) r.top = id(k);
    return r;
  });
}
const num = (r: Row, model: string) => Number(r[id(model)] ?? 0);

const localHour = (t: string, tz: string) => { const ms = Date.parse(t); return Math.floor((((ms + tzOffset(ms, tz)) % 86_400_000) + 86_400_000) % 86_400_000 / 3_600_000); };
function pickTicks(rows: Row[], maxTicks: number, tz: string): { ticks: string[]; step: number } {
  const n = rows.length;
  if (!n) return { ticks: [], step: 1 };
  if (isDay(rows[0].t)) { const k = Math.ceil(n / maxTicks); return { ticks: rows.filter((_, i) => i % k === 0).map((r) => r.t), step: 24 }; }
  const step = [1, 2, 3, 6, 12, 24].find((s) => Math.ceil(n / s) <= maxTicks) ?? 24;
  let ticks = rows.filter((r) => localHour(r.t, tz) % step === 0).map((r) => r.t);
  const k = Math.ceil(ticks.length / maxTicks);
  if (k > 1) ticks = ticks.filter((_, i) => i % k === 0);
  return { ticks, step };
}
function tickLabel(t: string, step: number, many: boolean, tz: string): string {
  if (isDay(t)) return many ? `${MONTHS[Number(t.slice(5, 7)) - 1]} ${Number(t.slice(8))}` : dayLabelLocal(`${t}T00:00:00Z`, "UTC");
  return localHour(t, tz) === 0 || step >= 24 ? dayLabelLocal(t, tz) : `${String(localHour(t, tz)).padStart(2, "0")}:00`;
}

function useResets(account: string | null, data: unknown): string[] {
  const [at, setAt] = useState<string[]>([]);
  useEffect(() => {
    if (!account) return;
    const ac = new AbortController();
    fetch(`/api/limit-windows?account=${account}`, { signal: ac.signal, cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
      .then((j: { resets?: { at: string }[] } | null) => setAt((j?.resets ?? []).map((x) => x.at))).catch(() => {});
    return () => ac.abort();
  }, [account, data]); // data changes after a reset is marked or removed
  return at;
}

function yAxisTitle(metric: Metric, w: PctWindow) {
  return metric === "cost" ? "Cost ($)" : metric === "pct" ? `% of the ${w === "five_hour" ? "5-hour" : "weekly"} limit` : "Tokens";
}

const bar = (props: { x?: number; y?: number; width?: number; height?: number; fill?: string; payload?: Row; dataKey?: string }) => {
  const { x = 0, y = 0, width = 0, height = 0, fill, payload, dataKey } = props;
  if (!(width > 0) || !(height > 0)) return <g />;
  const r = payload?.top === dataKey ? Math.min(4, width / 2, height) : 0, b = y + height;
  return <path d={`M${x},${b} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + width - r},${y} Q${x + width},${y} ${x + width},${y + r} L${x + width},${b} Z`} fill={fill} stroke="var(--card)" strokeWidth={width > 6 ? 2 : 0} />;
};

export function BucketLabel({ t, tz, onZoom }: { t: string; tz: string; onZoom?: (day: string) => void }) {
  if (!isDay(t)) return hourLabel(t, tz);
  const label = dayLabelLocal(`${t}T00:00:00Z`, "UTC");
  return onZoom ? (
    <button type="button" className="rounded-sm underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`${label}, ${t}, show hours`} onClick={() => onZoom(t)}>{label}</button>
  ) : label;
}

export function MainChart({ d }: { d: DashboardResponse }) {
  const { metric, by, setBy, zoomDay, tz, lastAt } = useDash();
  // Only rendered after the data arrives in the browser, so reading storage here cannot mismatch the server render.
  const [chart, setChart] = useState<Chart>(() => { try { return chartFromParams((k) => new URLSearchParams(location.search).get(k)) ?? parseStored(localStorage.getItem(KEY)) ?? DEFAULT_CHART; } catch { return DEFAULT_CHART; } });
  const [table, setTable] = useState(false);
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < 640);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 639px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const choose = (c: Chart) => {
    setChart(c);
    try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* storage blocked */ }
    const u = new URL(location.href); u.searchParams.delete("chart"); u.searchParams.set("shape", c.shape); u.searchParams.set("values", c.values);
    history.replaceState(null, "", u);
  };
  const resets = useResets((d as { multi?: unknown }).multi ? null : (d.account as unknown as { account?: string } | null)?.account ?? null, d);
  const cum = chart.values === "cumulative", hourly = d.range.by === "hour";
  const m = metric;
  const now = lastAt ?? 0; // the time of the last response is the chart's "now"

  const models = useMemo(() => sortModels(d.series.flatMap((p) => Object.keys(p.models ?? {}))), [d]);
  const base = useMemo(() => toRows(d, m, models), [d, m, models]);
  const present = models.filter((k) => base.some((r) => num(r, k) > 0));
  const rows = useMemo(() => displayRows(base, models, cum, now, tz), [base, models, cum, now, tz]);
  const marks = futureMarks(rows.map((r) => r.t), now, tz);
  const { ticks, step } = useMemo(() => pickTicks(rows, narrow ? 5 : 12, tz), [rows, narrow, tz]);
  const many = rows.length > 45, day = rows.length > 0 && isDay(rows[0].t);
  const showTotals = day && !cum && rows.length <= 14, zoomable = day && rows.length > 1;
  // Zooming sets that day as the range; the header shows "Back to ..." (range-bar.tsx).
  const zoom = (e: unknown) => { const row = rows.find((r) => r.t === (e as { activeLabel?: string } | null)?.activeLabel); if (zoomable && row && row.total !== null) zoomDay(row.t); };
  const resetRows = useMemo(() => {
    const set = new Set(rows.map((r) => r.t));
    return resets.map((a) => (day ? localDay(Date.parse(a), tz) : new Date(Math.floor(Date.parse(a) / 3_600_000) * 3_600_000).toISOString().replace(".000Z", "Z"))).filter((t) => set.has(t));
  }, [resets, rows, day, tz]);
  const pctFixed = m === "pct" && cum, axis = pctFixed ? pctAxis(Math.max(0, ...rows.map((r) => r.total ?? 0))) : null;
  const fmt = (v: number) => fmtMetric(m, v);
  const VALUE_NAME = { bucket: hourly ? "Per hour" : "Day by day", cumulative: "Running total" };
  const title = `${metricName(m, d.percent?.window)}${cum ? " · Running total" : " per " + d.range.by}`;
  const noCal = d.percent && d.percent.usdPer100 === null;
  const tickText = (t: string) => tickLabel(t, step, many, tz);
  const tick = showTotals
    ? (p: { x?: number | string; y?: number | string; payload?: { value?: unknown } }) => {
        const v = String(p.payload?.value ?? ""), row = rows.find((r) => r.t === v);
        return (
          <g transform={`translate(${p.x},${p.y})`}>
            <text y={4} dy="0.71em" textAnchor="middle" fontSize={12} fill="var(--muted-foreground)">{tickText(v)}</text>
            {row && row.total !== null ? <text data-testid="day-total" y={22} dy="0.71em" textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--foreground)">{fmt(row.total)}</text> : null}
          </g>
        );
      }
    : { fontSize: 12, fill: "var(--muted-foreground)" };
  const tip = ({ active, payload }: { active?: boolean; payload?: readonly { payload?: unknown }[] }) => {
    const r = payload?.[0]?.payload as Row | undefined;
    if (!active || !r || r.total === null) return null;
    return (
      <div className="grid min-w-32 gap-1 rounded-lg border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md">
        <div className="font-medium">{isDay(r.t) ? `${dayLabelLocal(`${r.t}T00:00:00Z`, "UTC")}, ${r.t}` : hourLabel(r.t, tz)}</div>
        {[...models].reverse().filter((k) => num(r, k) > 0).map((k) => (
          <div key={k} className="flex items-center gap-1.5"><i className="size-2 rounded-[2px]" style={{ background: modelColor(k) }} />{modelName(k)}<span className="ml-auto pl-3 tabular-nums">{fmt(num(r, k))}</span></div>
        ))}
        <div className="flex border-t pt-1 font-medium">{cum ? "Running total" : "Total"}<span className="ml-auto pl-3 tabular-nums">{fmt(r.total)}</span></div>
      </div>
    );
  };
  const syncId = useId();
  const common = { data: rows, syncId, margin: { top: 8, right: 4, bottom: 0, left: 0 }, onClick: zoom };
  const parts = (
    <>
      <CartesianGrid vertical={false} stroke="var(--grid)" />
      <XAxis dataKey="t" ticks={ticks} interval={0} tick={tick} tickFormatter={tickText} tickLine={false} axisLine={{ stroke: "var(--baseline)" }} height={showTotals ? 44 : 30} padding={chart.shape === "line" ? { left: 12, right: 12 } : undefined} />
      <YAxis width={64} tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "var(--muted-foreground)" }} tickFormatter={fmt} {...(axis ? { domain: [0, axis.top], ticks: axis.ticks } : {})}
        label={{ value: yAxisTitle(m, d.percent?.window ?? "five_hour"), angle: -90, position: "insideLeft", offset: 4, fontSize: 11, fill: "var(--muted-foreground)", style: { textAnchor: "middle" } }} />
      <Tooltip content={tip} cursor={chart.shape === "bars" ? { fill: "var(--muted)" } : { stroke: "var(--border)" }} isAnimationActive={false} />
      {marks ? <ReferenceArea x1={marks.firstFutureT} x2={marks.lastT} fill="var(--muted)" fillOpacity={0.5} stroke="none" label={{ value: marks.label, position: "insideTop", fontSize: 12, fill: "var(--muted-foreground)" }} /> : null}
      {marks ? <ReferenceLine x={marks.nowT} stroke="var(--foreground)" strokeDasharray="3 3" label={{ value: "now", position: "insideTopRight", dy: 14, fontSize: 11, fill: "var(--muted-foreground)" }} /> : null}
      {resetRows.map((t) => <ReferenceLine key={t} x={t} stroke="var(--crit, #dc2626)" strokeDasharray="4 3" label={{ value: "reset", position: "insideTopLeft", fontSize: 11, fill: "var(--muted-foreground)" }} />)}
    </>
  );
  return (
    <>
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label={`${metricName(m, d.percent?.window)} over time, ${SHAPE_NAME[chart.shape]}, ${VALUE_NAME[chart.values].toLowerCase()}`}>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="font-semibold text-base">{title}</h2>
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-label="Legend">
          {present.map((k) => <li key={k} className="flex items-center gap-1.5"><i aria-hidden className="size-2.5 rounded-[3px]" style={{ background: modelColor(k) }} />{modelName(k)}</li>)}
        </ul>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ToggleGroup type="single" aria-label="Values" value={chart.values} onValueChange={(v) => { const x = parseValues(v); if (x) choose({ ...chart, values: x }); }}>
            <ToggleItem value="bucket">{VALUE_NAME.bucket}</ToggleItem>
            <ToggleItem value="cumulative">Running total</ToggleItem>
          </ToggleGroup>
          <ToggleGroup type="single" aria-label="Group by" value={by} onValueChange={(v) => { if (v) setBy(v as ByChoice); }}>
            <ToggleItem value="auto">Auto</ToggleItem><ToggleItem value="hour">Hour</ToggleItem><ToggleItem value="day">Day</ToggleItem>
          </ToggleGroup>
          <Popover>
            <PopoverTrigger asChild>
              <button data-slot="popover-trigger" aria-label="Chart settings" type="button" className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-sm font-medium hover:bg-muted aria-expanded:bg-muted dark:border-input dark:bg-input/30"><Settings className="size-3.5" aria-hidden /></button>
            </PopoverTrigger>
            <PopoverContent className="w-64 gap-3 p-3">
              <label className="grid gap-1 text-xs text-muted-foreground">Shape
                <select value={chart.shape} onChange={(e) => { const x = parseShape(e.target.value); if (x) choose({ ...chart, shape: x }); }} className="h-8 rounded-md border bg-background px-2 text-sm text-foreground">
                  {SHAPES.map((s) => <option key={s} value={s}>{s === "bars" ? "Bars" : "Line"}</option>)}
                </select>
                <span>{SHAPE_HINT[chart.shape]}</span>
              </label>
              <label className="grid gap-1 text-xs text-muted-foreground">Values
                <select value={chart.values} onChange={(e) => { const x = parseValues(e.target.value); if (x) choose({ ...chart, values: x }); }} className="h-8 rounded-md border bg-background px-2 text-sm text-foreground">
                  <option value="bucket">{VALUE_NAME.bucket}</option><option value="cumulative">Running total over the range</option>
                </select>
              </label>
            </PopoverContent>
          </Popover>
          <Button variant="outline" size="sm" aria-pressed={table} onClick={() => setTable(!table)}><Table2 aria-hidden />{table ? "Show chart" : "Show as table"}</Button>
        </div>
      </div>
      {d.range.note ? <p className="mb-2 text-sm text-muted-foreground">{d.range.note}</p> : null}
      {noCal ? <p data-testid="no-calibration" className="mb-2 text-sm text-muted-foreground" title="No limit calibration yet for this account: the status line has not reported enough of the limit (3% or more) to turn dollars into %.">No limit calibration yet for this account: the status line has not reported enough of the limit (3% or more) to turn dollars into %.</p> : null}
      {zoomable && !table ? <p className="mb-2 text-xs text-muted-foreground">Click a day to zoom into its hours.</p> : null}
      {table ? (
        <div className="max-h-80 overflow-auto rounded-md border">
          <table className="w-full min-w-[32rem] text-sm tabular-nums">
            <thead className="sticky top-0 bg-card text-left text-muted-foreground">
              <tr><th className="px-3 py-2 font-normal">{day ? "Day" : "Hour"}</th>{present.map((k) => <th key={k} className="px-3 py-2 text-right font-normal">{modelName(k)}</th>)}<th className="px-3 py-2 text-right font-normal">Total</th></tr>
            </thead>
            <tbody>
              {[...rows].reverse().map((r) => (
                <tr key={r.t} className="border-t">
                  <td className="px-3 py-1.5"><BucketLabel t={r.t} tz={tz} onZoom={zoomable && r.total !== null ? zoomDay : undefined} /></td>
                  {present.map((k) => <td key={k} className="px-3 py-1.5 text-right">{num(r, k) > 0 ? fmt(num(r, k)) : "-"}</td>)}
                  <td className="px-3 py-1.5 text-right font-medium">{r.total === null ? "Upcoming" : fmt(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div data-slot="chart" className={`flex justify-center text-xs [&_.recharts-layer]:outline-hidden [&_.recharts-surface]:outline-hidden aspect-auto h-64 w-full sm:h-80`}>
          <ResponsiveContainer width="100%" height="100%">
            {chart.shape === "line" ? (
              <LineChart {...common}>
                {parts}
                {present.map((k) => <Line key={k} type="monotone" dataKey={id(k)} stroke={modelColor(k)} strokeWidth={2} dot={rows.length <= 3} isAnimationActive={false} />)}
                <Line type="monotone" dataKey="total" stroke="var(--foreground)" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
              </LineChart>
            ) : (
              <BarChart {...common} barCategoryGap={rows.length > 60 ? "8%" : "22%"}>
                {parts}
                {present.map((k) => <Bar key={k} dataKey={id(k)} stackId="a" fill={modelColor(k)} shape={bar as never} isAnimationActive={false} />)}
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </section>
    <LimitChart d={d} ticks={ticks} tickText={tickText} bars={chart.shape === "bars"} table={table} syncId={syncId} />
    </>
  );
}
