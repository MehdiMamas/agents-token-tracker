"use client";
import { useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useDash } from "@/components/dashboard/state";
import { dayLabelLocal, hourLabel } from "@/lib/buckets";
import type { DashboardResponse, LimitReading } from "@/lib/dashboard-types";
import { isFutureBucket } from "@/lib/future";
import { windowInfo } from "@/lib/limit-math";

type Props = {
  d: DashboardResponse;
  ticks?: string[];
  tickText?: (t: string) => string;
  bars?: boolean;
  table?: boolean;
  syncId?: string;
};

const pct = (v: number) => `${Number(v.toFixed(2))}%`;
const observed = (r: LimitReading, down: boolean) => `${pct(r.used)} used${down ? ` · ${pct(100 - r.used)} left` : ""}`;
const label = (t: string, tz: string) => t.length === 10 ? dayLabelLocal(t + "T00:00:00Z", "UTC") : hourLabel(t, tz);

/** Codex reset times can drift slightly, and slide with every unused reading.
 * Never bridge a missing bucket, a drop in use or the previous reset. */
export function sameWindow(a?: LimitReading, b?: LimitReading): boolean {
  if (!a || !b || a.name !== b.name || b.used < a.used) return false;
  const end = Date.parse(a.resetsAt);
  if (Date.parse(b.capturedAt) >= end) return false;
  return (a.used === 0 && b.used === 0) || Math.abs(Date.parse(b.resetsAt) - end) <= 5 * 60_000;
}

function steps(rows: { r?: LimitReading }[], points: readonly { x: number | null; y: number | null }[]) {
  return points.map((p, i) => {
    const a = rows[i - 1]?.r, b = rows[i]?.r, prev = points[i - 1];
    if (!sameWindow(a, b)) return "";
    if (prev.x == null || prev.y == null || p.x == null || p.y == null) return "";
    return `M${prev.x},${prev.y}H${p.x}V${p.y}`;
  }).join("");
}
export function LimitChart({ d, ticks, tickText, bars, table, syncId }: Props) {
  const { tool, loading, error } = useDash();
  const [picked, setPicked] = useState("seven_day");
  const { limitReadings, range: { tz, by } } = d;
  if (loading || error || limitReadings === undefined || d.multi) return null;
  if (!limitReadings?.length) return (
    <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
      {limitReadings === null ? "Choose up to seven days to see recorded limits." : "No limit readings recorded for this account in this range."}
    </p>
  );
  const windows = [...new Set(limitReadings.map((r) => r.name))].sort((a, b) => windowInfo(a).seconds - windowInfo(b).seconds);
  const name = windows.includes(picked) ? picked : windows[0];
  const readings = new Map(limitReadings.filter((r) => r.name === name).map((r) => [r.t, r]));
  const now = Date.parse(d.generatedAt);
  const rows = d.series.map(({ t }) => {
    const r = readings.get(t);
    return { t, r, used: r?.used ?? null, peak: r && r.peak > r.used ? r.peak : null,
      missing: isFutureBucket(t, now, tz) ? "Upcoming" : "No reading" };
  });
  const stamp = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const time = (s: string) => stamp.format(new Date(s));
  const tip = ({ active, label: t }: { active?: boolean; label?: string | number }) => {
    const row = rows.find((x) => x.t === t);
    if (!active || !row) return null;
    const { r } = row;
    return (
      <div className="grid gap-1 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
        <strong>{label(row.t, tz)}</strong>
        {r ? <>
          <span>{observed(r, tool.countsDown)} · Peak {pct(r.peak)}</span>
          <span>Recorded {time(r.capturedAt)}</span>
          <span>Reported reset {time(r.resetsAt)}</span>
        </> : row.missing}
      </div>
    );
  };
  return (
    <section aria-label="Recorded limit usage" className="min-w-0 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Limit used · {tool.name}</h2>
        <select aria-label="Recorded limit window" className="rounded-md border bg-background px-2 py-1.5 text-sm"
          value={name} onChange={(e) => setPicked(e.target.value)}>
          {windows.map((w) => <option key={w} value={w}>{windowInfo(w).label}</option>)}
        </select>
      </div>
      <p className="my-2 text-xs text-muted-foreground">
        Account-wide · Last reading per {by} · Missing dots mean no reading · {tz}
      </p>
      {table ? (
        <div className="max-h-72 overflow-auto rounded-md border">
          <table className="w-full whitespace-nowrap text-left text-sm tabular-nums [&_td]:p-2 [&_th]:p-2">
            <thead className="sticky top-0 bg-card">
              <tr><th>{by === "day" ? "Day" : "Hour"}</th><th>Last reading</th><th>Peak</th><th>Recorded</th><th>Reported reset</th></tr>
            </thead>
            <tbody>{[...rows].reverse().map(({ t, r, missing }) => (
              <tr className="border-t" key={t}>
                <td>{t.length === 10 ? t : time(t)}</td>
                {r ? <><td>{observed(r, tool.countsDown)}</td><td>{pct(r.peak)}</td><td>{time(r.capturedAt)}</td><td>{time(r.resetsAt)}</td></> : <td colSpan={4}>{missing}</td>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="h-48 w-full text-xs">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} syncId={syncId} margin={{ top: 10, right: 4, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="t" scale={bars ? "band" : "point"} padding={bars ? undefined : { left: 12, right: 12 }}
                  ticks={ticks} interval={ticks ? 0 : "preserveStartEnd"} tickFormatter={tickText ?? ((t) => label(t, tz))}
                  tick={{ fill: "var(--muted-foreground)" }} tickLine={false} axisLine={{ stroke: "var(--baseline)" }} />
                <YAxis width={64} domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={pct} tick={{ fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} />
                <Tooltip content={tip} filterNull={false} isAnimationActive={false} />
                <Line dataKey="used" stroke="var(--tier-sonnet)"
                  shape={({ points }) => <path d={steps(rows, points ?? [])} fill="none" stroke="var(--tier-sonnet)" strokeWidth={2} />}
                  dot={{ r: 3, fill: "var(--tier-sonnet)" }} isAnimationActive={false} />
                <Line dataKey="peak" stroke="var(--warn)" strokeWidth={0} dot={{ r: 3, fill: "var(--card)", strokeWidth: 2 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-xs text-muted-foreground"><span className="text-tier-sonnet">●</span> Last reading · <span className="text-[var(--warn)]">○</span> Higher peak within the {by} · Reported by the provider</p>
        </>
      )}
    </section>
  );
}
