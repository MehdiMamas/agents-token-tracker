import { cumulate } from "@/lib/chart-type";
import type { LimitReading, Metric, SeriesPoint } from "@/lib/dashboard-types";
import { nullFuture } from "@/lib/future";
import { familyOf, sortModels } from "@/lib/model-names";
import { priceFor } from "@/lib/pricing";

// Keep dots and underscores distinct. Only our own prefixed keys go into the sums.
export const id = (key: string) => "m:" + key;
export type Row = { t: string; total: number | null; [key: string]: string | number | null };
export const amount = (row: Row, key: string) => Number(row[id(key)] ?? 0);

export function displayRows(base: Row[], models: string[], cumulative: boolean, now: number, tz: string) {
  const ids = models.map(id);
  const keys = base[0]?.unknown === undefined ? ids : [...ids, "unknown"];
  const values = cumulative ? cumulate(base as (Row & { total: number })[], keys) : base;
  return nullFuture(values, [...ids, "total"], now, tz);
}

export function usageSeries(series: SeriesPoint[], metric: Metric, cumulative: boolean, now: number, tz: string) {
  const models = sortModels(series.flatMap((p) => Object.keys(p.models ?? {})));
  const base = series.map((p) => {
    const r: Row = { t: p.t, total: 0, unknown: 0 };
    for (const key of models) {
      const v = p.models?.[key];
      let value = v?.[metric === "tokens" ? "tokens" : "cost"] ?? 0;
      if (metric !== "tokens" && v?.tokens && !priceFor(key)) r.unknown = 1;
      if (metric === "pct") {
        // Attribute only the estimate, using the same cost weights as the provider family.
        const tier = familyOf(key), family = p.cost[tier] ?? 0;
        value = family > 0 ? ((p.pct?.[tier] ?? 0) * value) / family : 0;
      }
      r[id(key)] = value;
      r.total = (r.total ?? 0) + value;
    }
    return r;
  });
  const rows = displayRows(base, models, cumulative, now, tz);
  // Even in running mode the peak and the sessions belong to a single interval.
  const peak = base.reduce<Row | null>((best, r, i) =>
    rows[i].total !== null && (r.total ?? 0) > (best?.total ?? 0) ? r : best, null);
  return { models, rows, peak };
}

export function ceiling(max: number, metric: Metric, running: boolean) {
  if (metric === "pct" && running) return Math.max(100, Math.ceil(max / 25) * 25);
  if (!max) return 4;
  const step = max / 4;
  const unit = 10 ** Math.floor(Math.log10(step));
  const scale = step / unit <= 2 ? unit / 4 : unit / 2;
  return 4 * Math.ceil(step / scale) * scale;
}

/** Codex reset times can drift slightly, and slide with every unused reading.
 * Never bridge a missing bucket, a drop in use or the previous reset. */
export function sameWindow(a?: LimitReading, b?: LimitReading): boolean {
  if (!a || !b || a.name !== b.name || b.used < a.used) return false;
  const end = Date.parse(a.resetsAt);
  if (Date.parse(b.capturedAt) >= end) return false;
  return (a.used === 0 && b.used === 0) || Math.abs(Date.parse(b.resetsAt) - end) <= 5 * 60_000;
}
