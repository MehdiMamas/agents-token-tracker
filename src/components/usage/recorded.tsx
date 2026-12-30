"use client";
import { useMemo, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import type { DashboardResponse, LimitReading } from "@/lib/dashboard-types";
import { isFutureBucket } from "@/lib/future";
import { windowInfo } from "@/lib/limit-math";
import { stamp } from "@/lib/spend-format";
import { limitText } from "./limits";
import { type Cursor, Plot, when } from "./plot";
import { sameWindow } from "./series";
import c from "./plot.module.css";
import s from "./usage.module.css";

const reading = (r: LimitReading, down: boolean) => limitText(r.used, down) + (down ? " · " + limitText(r.used, false) : "");
const value = (used: number, down: boolean) => down ? 100 - used : used;

export function recordedPath(rows: (LimitReading | undefined)[], down: boolean) {
  return rows.map((r, i) => {
    const prev = rows[i - 1];
    if (!r || !prev || !sameWindow(prev, r)) return "";
    return "M" + (i - .5) + " " + (100 - value(prev.used, down)) + "h1V" + (100 - value(r.used, down));
  }).join("");
}

type Props = Cursor & { d: DashboardResponse; table: boolean; open: (t: string) => void };

export function Recorded({ d, table, open, ...cursor }: Props) {
  const { tool } = useDash();
  const [picked, setPicked] = useState("seven_day");
  const { limitReadings, range: { tz, by } } = d;
  const labels = useMemo(() => d.series.map(({ t }) => when(t, tz)), [d.series, tz]);
  if (d.multi || limitReadings === undefined) return null;
  if (!limitReadings?.length) return (
    <small className={c.history}>{limitReadings === null
      ? "Choose up to seven days to see recorded limits."
      : "No limit readings recorded for this account in this range."}</small>
  );
  const down = tool.countsDown;
  const windows = [...new Set(limitReadings.map((r) => r.name))].sort((a, b) => windowInfo(a).seconds - windowInfo(b).seconds);
  const name = windows.includes(picked) ? picked : windows[0];
  const lookup = new Map(limitReadings.filter((r) => r.name === name).map((r) => [r.t, r]));
  const times = d.series.map((p) => p.t);
  const now = Date.parse(d.generatedAt);
  const rows = times.map((t) => isFutureBucket(t, now, tz) ? undefined : lookup.get(t));
  const missing = (i: number) => isFutureBucket(times[i], now, tz) ? "Upcoming" : "No reading";
  const tip = (i: number) => {
    const r = rows[i];
    return r ? <>
      <div>{reading(r, down)} · Peak {r.peak}% used</div>
      <div>Recorded {stamp(r.capturedAt, tz)}</div>
      <div>Reset {stamp(r.resetsAt, tz)}</div>
    </> : missing(i);
  };
  return (
    <div className={c.history} role="region" aria-label="Recorded limit usage">
      <div className={s.between}>
        <h3>Limit {down ? "left" : "used"} · {tool.name}</h3>
        <select aria-label="Recorded limit window" value={name} onChange={(e) => setPicked(e.target.value)}>
          {windows.map((w) => <option key={w} value={w}>{windowInfo(w).label}</option>)}
        </select>
      </div>
      <small>Account-wide · Last reading per {by} · {tz}</small>
      {table ? (
        <div className={c.table}>
          <table>
            <thead><tr><th>{by === "day" ? "Day" : "Hour"}</th><th>Last reading</th><th>Peak used</th><th>Recorded</th><th>Reported reset</th></tr></thead>
            <tbody>{times.map((t, i) => {
              const r = rows[i];
              return <tr key={t}><td>{labels[i]}</td>
                {r ? <><td>{reading(r, down)}</td><td>{r.peak}%</td><td>{stamp(r.capturedAt, tz)}</td><td>{stamp(r.resetsAt, tz)}</td></>
                  : <td colSpan={4}>{missing(i)}</td>}
              </tr>;
            })}</tbody>
          </table>
        </div>
      ) : (
        <>
          <Plot {...cursor} times={times} tz={tz} axis={(v) => v * 100 + "%"}
            label={(i) => labels[i] + ", " + (rows[i] ? reading(rows[i], down) : missing(i)) + ", see sessions"}
            unavailable={(i) => isFutureBucket(times[i], now, tz)} activate={(i) => open(times[i])} tip={tip}
            lines={<path d={recordedPath(rows, down)} stroke="var(--brand)" />}
            point={(i) => {
              const r = rows[i];
              return r && <>
                <i className={c.dot} style={{ bottom: value(r.used, down) + "%" }} />
                {r.peak > r.used && <i className={c.dot + " " + c.peakDot} style={{ bottom: value(r.peak, down) + "%" }} />}
              </>;
            }} />
          <small>● Last reading · ○ Higher peak usage · Gaps for missing readings or resets</small>
        </>
      )}
    </div>
  );
}
