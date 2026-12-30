"use client";
// Spend card 1: one line of the chosen measure per hour or day, a dot on every point (v4 ScreenSpend, "Tokens per hour").
import { useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fmtMetric, metricName } from "@/components/dashboard/shared";
import { useDash } from "@/components/dashboard/state";
import { dayLabelLocal, hourLabel } from "@/lib/buckets";
import type { DashboardResponse, Metric } from "@/lib/dashboard-types";

const pick = (d: DashboardResponse, m: Metric) => ({
  total: m === "cost" ? d.totals.cost : m === "pct" ? d.percent?.total ?? null : d.totals.tokens,
  prev: m === "cost" ? d.prevTotals.cost : m === "tokens" ? d.prevTotals.tokens : null, // shortcut: no previous total for % of limit, golden settles it
  value: (p: DashboardResponse["series"][number]) => (m === "cost" ? p.totalCost : m === "pct" ? p.totalPct ?? 0 : p.totalTokens),
});

export function TokenChart({ d }: { d: DashboardResponse }) {
  const { metric, tz } = useDash();
  const [narrow] = useState(() => typeof window !== "undefined" && window.innerWidth < 640);
  const hourly = d.range.by === "hour", p = pick(d, metric), fmt = (v: number) => fmtMetric(metric, v);
  const rows = d.series.map((s) => ({ t: s.t, v: p.value(s) }));
  const change = p.total !== null && p.prev && p.prev > 0 ? Math.round(((p.total - p.prev) / p.prev) * 100) : null;
  const days = hourly && rows.length > 48; // hours alone would not say which day
  const tick = (t: string) => (days ? dayLabelLocal(t, tz) : hourly ? new Intl.DateTimeFormat("en-US", { hour: "numeric", timeZone: tz }).format(new Date(t)) : dayLabelLocal(`${t}T00:00:00Z`, "UTC"));
  const title = `${metricName(metric, d.percent?.window)} per ${d.range.by}`;
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label={title} data-testid="cost-per-day">
      <div className="mb-3">
        <h2 className="font-semibold text-base">{title}</h2>
        <p className="text-xs text-muted-foreground">
          Total {p.total === null ? "-" : fmt(p.total)}{change === null ? null : ` · ${change > 0 ? "↑" : change < 0 ? "↓" : "="} ${Math.abs(change)}% vs previous period`}
        </p>
      </div>
      <div className="flex justify-center text-xs [&_.recharts-layer]:outline-hidden [&_.recharts-surface]:outline-hidden aspect-auto h-52 w-full sm:h-64" style={{ "--color-v": "var(--tier-sonnet)" } as React.CSSProperties}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="t" tickLine={false} axisLine={{ stroke: "var(--baseline)" }} padding={{ left: 16, right: 16 }} interval={Math.max(Math.ceil(rows.length / (narrow ? 4 : 6)) - 1, 0)} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} tickFormatter={tick} height={28} />
            <YAxis width={48} tickLine={false} axisLine={false} tick={{ fontSize: 12 }} tickFormatter={fmt} />
            <Tooltip isAnimationActive={false} cursor={{ stroke: "var(--border)" }}
              content={({ active, payload }) => (active && payload?.[0] ? (
                <div className="grid gap-1 rounded-lg border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md">
                  <div className="font-medium">{hourly ? hourLabel(String(payload[0].payload.t), tz) : String(payload[0].payload.t)}</div>
                  <div className="tabular-nums">{fmt(Number(payload[0].value))}</div>
                </div>
              ) : null)} />
            <Line type="monotone" dataKey="v" stroke="var(--color-v)" strokeWidth={2.5} isAnimationActive={false} dot={{ r: 3.5, fill: "var(--color-v)", stroke: "var(--color-v)", strokeWidth: 0 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
