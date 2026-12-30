"use client";
import { SlidersHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { MeasureBar } from "@/components/shell/range-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { dayLabelLocal, hourLabel } from "@/lib/buckets";
import { type Chart, chartFromParams, DEFAULT_CHART, parseStored } from "@/lib/chart-type";
import type { ByChoice, DashboardResponse } from "@/lib/dashboard-types";
import { compact, int } from "@/lib/format";
import { modelColor, modelName } from "@/lib/model-names";
import { fmtPct } from "@/lib/percent";
import { priceFor } from "@/lib/pricing";
import { sectionLink } from "./links";
import { Plot, when } from "./plot";
import { Recorded } from "./recorded";
import { amount, ceiling, type Row, usageSeries } from "./series";
import { estimate } from "./summary";
import c from "./plot.module.css";
import s from "./usage.module.css";

const KEY = "tracker.chart";
function initialChart() {
  try {
    const params = new URLSearchParams(location.search);
    return chartFromParams((k) => params.get(k)) ?? parseStored(localStorage.getItem(KEY)) ?? DEFAULT_CHART;
  } catch { return DEFAULT_CHART; }
}

export function BucketLabel({ t, tz, onZoom }: { t: string; tz: string; onZoom?: (day: string) => void }) {
  if (t.length !== 10) return hourLabel(t, tz);
  const label = dayLabelLocal(`${t}T00:00:00Z`, "UTC");
  return onZoom ? (
    <button type="button" className="rounded-sm underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`${label}, ${t}, show hours`} onClick={() => onZoom(t)}>{label}</button>
  ) : label;
}

const control = "h-10 rounded-lg border bg-card px-2 text-sm text-foreground";
function Settings({ chart, choose, table, setTable }: {
  chart: Chart; choose: (value: Chart) => void; table: boolean; setTable: (value: boolean) => void;
}) {
  const { by, setBy } = useDash();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={c.settings} aria-label="Chart settings" title="Hour, day, running total and table">
          <SlidersHorizontal size={16} />
        </button>
      </PopoverTrigger>
      <PopoverContent className="grid w-60 gap-3 p-4 text-sm">
        <label className="grid gap-1">Group by
          <select aria-label="Group by" className={control} value={by} onChange={(e) => setBy(e.target.value as ByChoice)}>
            <option value="auto">Auto</option><option value="hour">Hour</option><option value="day">Day</option>
          </select>
        </label>
        <label className="grid gap-1">Values
          <select aria-label="Values" className={control} value={chart.values} onChange={(e) => choose({ ...chart, values: e.target.value as Chart["values"] })}>
            <option value="bucket">Per interval</option><option value="cumulative">Running total</option>
          </select>
        </label>
        <label className="grid gap-1">Chart type
          <select aria-label="Chart type" className={control} value={table ? "table" : chart.shape} onChange={(e) => {
            setTable(e.target.value === "table");
            if (e.target.value !== "table") choose({ ...chart, shape: e.target.value as Chart["shape"] });
          }}>
            <option value="bars">Bars</option><option value="line">Lines</option><option value="table">Table</option>
          </select>
        </label>
        <MeasureBar />
        <p className="text-xs text-muted-foreground">Recorded limits appear for ranges up to seven days. The table includes exact counts and hourly zoom.</p>
      </PopoverContent>
    </Popover>
  );
}

export function UsageChart({ d }: { d: DashboardResponse }) {
  const { metric, account, tz, zoomDay } = useDash();
  const router = useRouter();
  const [chart, setChart] = useState<Chart>(initialChart);
  const [table, setTable] = useState(false);
  const [index, select] = useState<number | null>(null);
  const choose = (v: Chart) => {
    setChart(v);
    try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage disabled */ }
    const u = new URL(location.href);
    u.searchParams.delete("chart");
    u.searchParams.set("shape", v.shape);
    u.searchParams.set("values", v.values);
    history.replaceState(null, "", u);
  };
  const running = chart.values === "cumulative";
  const hourly = d.range.by === "hour";
  const { rows, models, peak } = useMemo(() =>
    usageSeries(d.series, metric, running, Date.parse(d.generatedAt), tz), [d, metric, running, tz]);
  const labels = useMemo(() => rows.map((r) => when(r.t, tz)), [rows, tz]);
  const top = ceiling(Math.max(0, ...rows.map((r) => r.total ?? 0)), metric, running);
  const unit = metric === "tokens" ? "tokens" : metric === "cost" ? "API estimate" :
    "estimated % of " + (d.percent?.window === "five_hour" ? "5-hour" : "weekly") + " limit";
  const title = (hourly ? "Hourly " : "Daily ") + unit;
  const noRate = metric === "pct" && d.percent?.usdPer100 == null;
  const unpriced = metric === "cost" && d.totals.tokens > 0 && !d.totals.cost && rows.some((r) => r.unknown);
  const fmt = (v: number, exact = false) =>
    metric === "cost" ? estimate(v, 0, false) : metric === "pct" ? fmtPct(v) : exact ? int(v) : compact(v);
  const total = (row: Row, exact = false) => row.total === null ? "Upcoming" : row.unknown && !row.total ? "no price" : fmt(row.total, exact);
  const open = (t: string) => router.push(sectionLink("/history", account, t));
  const line = (key?: string) => rows.map((r, i) => r.total === null ? "" :
    (i ? "L" : "M") + (i + .5) + " " + (100 - 100 * (key ? amount(r, key) : r.total) / top)).join("");
  const titleHint = table ? "Exact values" : chart.shape === "line" ? "Select a point for sessions" : "Select a bar for sessions";
  return (
    <section className={s.card + " " + s.pad} aria-label="Usage over time">
      <div className={s.between + " " + c.title}>
        <h2>{title}{running && " · Running total"}</h2>
        <div className={s.row}>
          <small>{titleHint}</small>
          <Settings chart={chart} choose={choose} table={table} setTable={setTable} />
        </div>
      </div>
      {d.range.note && <small>{d.range.note}</small>}
      {!unpriced && metric !== "tokens" && rows.some((r) => r.unknown) && <small>Excludes tokens with no price.</small>}
      {unpriced ? <p className={s.pad}>No price for this usage. Switch to tokens to review the intervals.</p>
        : noRate ? <p className={s.pad} data-testid="no-calibration">No limit calibration yet for this account.</p> : table ? (
        <div className={c.table}>
          <table>
            <thead><tr><th>{hourly ? "Hour" : "Day"}</th>{models.map((k) => <th key={k}>{modelName(k)}</th>)}<th>Total</th><th>Sessions</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.t}>
                <td><BucketLabel t={r.t} tz={tz} onZoom={r.total === null ? undefined : zoomDay} /></td>
                {models.map((k) => <td key={k}>{r.total === null ? "—" : metric !== "tokens" && !priceFor(k) ? "no price" : fmt(amount(r, k), true)}</td>)}
                <td>{total(r, true)}</td>
                <td>{r.total !== null && <button type="button" className={s.link} onClick={() => open(r.t)}>View →</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <>
          <Plot times={rows.map((r) => r.t)} tz={tz} index={index} select={select} axis={(v) => fmt(top * v)}
            label={(i) => labels[i] + ", " + total(rows[i], true) + " " + unit + ", see sessions"}
            unavailable={(i) => rows[i].total === null} activate={(i) => open(rows[i].t)}
            point={(i) => chart.shape === "bars" ? models.map((k) => {
              const n = amount(rows[i], k);
              return n > 0 && <i key={k} style={{ height: n * 100 / top + "%", background: modelColor(k) }} />;
            }) : rows.length === 1 && <i className={c.dot} style={{ bottom: (rows[i].total ?? 0) * 100 / top + "%" }} />}
            lines={chart.shape === "line" && <>
              {models.map((k) => <path key={k} d={line(k)} stroke={modelColor(k)} />)}
              <path d={line()} stroke="var(--foreground)" strokeDasharray="4 3" />
            </>}
            tip={(i) => <>
              <div>{running ? "Running total" : "Total"} · {total(rows[i], true)}</div>
              {models.map((k) => amount(rows[i], k) > 0 && (
                <div key={k} className={s.between}><span><i style={{ background: modelColor(k) }} />{modelName(k)}</span><b>{fmt(amount(rows[i], k), true)}</b></div>
              ))}
            </>} />
          {peak ? (
            <button type="button" className={c.peak} onClick={() => open(peak.t)}>
              Peak on {when(peak.t, tz)} · {total(peak)} {unit} · View sessions →
            </button>
          ) : <small>{rows.some((r) => r.unknown) ? "No price for this usage." : "No usage in this range."}</small>}
          {chart.shape === "line" && <small>Dashed line shows the total.</small>}
        </>
      )}
      {d.limitReadings !== null && <Recorded d={d} index={index} select={select} table={table} open={open} />}
    </section>
  );
}
