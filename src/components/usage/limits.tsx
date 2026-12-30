"use client";
import { useEffect, useState } from "react";
import { ResetsBlock } from "@/components/dashboard/resets-block";
import { useDash } from "@/components/dashboard/state";
import { accountLabel } from "@/lib/accounts-shared";
import type { DashboardResponse, DashboardWindow, RangeState } from "@/lib/dashboard-types";
import { boundEnd } from "@/lib/buckets";
import { ago, shownWindows } from "@/lib/limit-math";
import { stamp } from "@/lib/spend-format";
import { isClaudeAccount } from "@/lib/tools";
import s from "./usage.module.css";

export const limitText = (used: number, down: boolean) =>
  Number((down ? 100 - used : used).toFixed(2)) + (down ? "% left" : "% used");

/** A previous week has no current reading. Show a gap if it was never captured. */
export function selectedLimits(d: DashboardResponse, range: RangeState) {
  const preset = "preset" in range ? range.preset : null;
  const selected = preset === "week" ? "seven_day" : preset === "5h" ? "five_hour" : null;
  const ended = boundEnd(d.range.to, d.range.tz) <= Date.parse(d.generatedAt);
  const windows = new Map(d.limits.map((w) => [w.name, w]));
  if (selected) {
    const past = d.limitPast[selected];
    if (past) windows.set(selected, past);
    else if (ended) {
      windows.set(selected, { name: selected, label: selected === "seven_day" ? "Weekly window" : "5-hour window",
        status: "ended", pct: null, resetsAt: null, start: null, capturedAt: null });
    }
  }
  const plan = isClaudeAccount(d.account?.account) ? d.account : null;
  return shownWindows([...windows.values()], plan, selected === "five_hour" && ended);
}

/** A live reading may have been reported hours ago. Never label a past week as current. */
export function reportedAt(w: DashboardWindow, now: number, tz: string): string | null {
  if (!w.capturedAt || w.pct == null || w.status === "none") return null;
  if (w.status !== "live") return stamp(w.capturedAt, tz);
  const at = w.checkedAt ?? w.capturedAt;
  const age = now - Date.parse(at);
  if (age < 0) return stamp(at, tz);
  return w.checkedAt || age >= 5 * 60_000 ? ago(age) : null;
}

function Window({ w, down, now, tz, mixed }: { w: DashboardWindow; down: boolean; now: number; tz: string; mixed: boolean }) {
  const past = w.status === "ended";
  const expired = w.status === "expired" || (!past && w.resetsAt && Date.parse(w.resetsAt) <= now);
  const used = expired || w.status === "none" ? null : w.pct;
  const checked = w.status === "live" ? w.checkedAt : undefined;
  const reported = reportedAt(w, now, tz);
  const fill = used == null ? 0 : down ? 100 - used : used;
  return (
    <div className={s.window} data-testid="limit-window">
      <div className={s.between}>
        <span>{past ? "Past " : mixed ? "Now · " : ""}{past && w.name === "seven_day" ? "week" : w.label.replace(" window", "")}</span>
        <strong data-testid="limit-total">{used == null ? "No reading" : limitText(used, down)}</strong>
      </div>
      <div className={s.meter} aria-hidden><i style={{ width: Math.min(100, Math.max(0, fill)) + "%" }} /></div>
      <small title={w.capturedAt ? "Recorded " + stamp(w.capturedAt, tz) : undefined}>
        {w.resetsAt ? <>{past || expired ? "Reset " : "Resets "}<time dateTime={w.resetsAt}>{stamp(w.resetsAt, tz)}</time></> :
          past ? "No recorded reset" : "Waiting for a reading"}
      </small>
      {reported && <small>{checked ? "Checked" : "Reported"} <time dateTime={checked ?? w.capturedAt!}>{reported}</time></small>}
    </div>
  );
}

export function AccountLimits({ d }: { d: DashboardResponse }) {
  const { tool, range, tz, viewOnly } = useDash();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  if (!d.account || d.multi) return null;
  const wins = selectedLimits(d, range);
  const mixed = wins.some((w) => w.status === "ended");
  const weekly = wins.find((w) => w.name === "seven_day" && w.status === "live" && w.resetsAt && Date.parse(w.resetsAt) > now);
  const down = tool.countsDown;
  return (
    <section className={s.card + " " + s.limits} aria-label="Account limits">
      <div className={s.summary}>
        <div>
          <h2>Account limits</h2>
          <small>{tool.name} · {tz}</small>
        </div>
        {wins.map((w) => <Window key={w.name} w={w} now={now} down={down} tz={tz} mixed={mixed} />)}
        {!wins.length && <small>No limits reported yet.</small>}
        <button type="button" className={s.link} data-testid="past-weeks-link" aria-expanded={open}
          onClick={() => setOpen(!open)}>Past weeks and resets {open ? "↑" : "↓"}</button>
      </div>
      {open && (
        <div className={s.past}>
          {!viewOnly && weekly && (
            <ResetsBlock account={d.account.account} label={accountLabel(d.account)} since={weekly.start} now={now} tz={tz} bankable={!down} />
          )}
          <h3 className="mt-2">Past weekly windows</h3>
          <ul data-testid="limit-history">
            {d.limitHistory.weeks.map((w) => (
              <li key={w.start + w.resetsAt} className={s.between}>
                <span>
                  {stamp(w.start, tz)} – {stamp(w.resetsAt, tz)}{w.early && " · early reset"}
                  <small>Last reported {stamp(w.capturedAt, tz)} · Peak {w.peak}% used</small>
                </span>
                <strong>{limitText(w.usedPct, down)}</strong>
              </li>
            ))}
          </ul>
          {!d.limitHistory.weeks.length && <small>No past weeks reported yet.</small>}
        </div>
      )}
    </section>
  );
}
