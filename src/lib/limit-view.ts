// Wording and numbers the Account limits panel and the scorecard show; pure so tests can pin them.
const fmt = (tz: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o });
const clean = (s: string) => s.replace(",", "");

/** "Sat 10:00 AM" */
export const whenShort = (iso: string, tz: string) => clean(fmt(tz, { weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso)));
/** "Sat Nov 14" */
export const dayLong = (iso: string, tz: string) => clean(fmt(tz, { weekday: "short", month: "short", day: "numeric" }).format(new Date(iso)));
/** "09:46" today, "Nov 25 20:22" on another day (the account picker's last-seen). */
export function lastSeen(iso: string, now: Date, tz: string): string {
  const t = new Date(iso), day = (d: Date) => fmt(tz, { year: "numeric", month: "numeric", day: "numeric" }).format(d);
  const hm = fmt(tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);
  return day(t) === day(now) ? hm : `${fmt(tz, { month: "short", day: "numeric" }).format(t)} ${hm}`;
}

/** A person's or model's share of the limit: "~38.0%", "<0.1%" when tiny but not zero. */
export const shareText = (pct: number) => (pct > 0 && pct < 0.1 ? "<0.1%" : `~${pct.toFixed(1)}%`);

export const elapsedPct = (startIso: string, endIso: string, now: number) => {
  const a = Date.parse(startIso), b = Date.parse(endIso);
  return b > a ? Math.max(0, Math.min(100, ((now - a) / (b - a)) * 100)) : 0;
};

/** The chip and the subtitle say where the pace is heading. */
export function paceChip(atResetPct: number | null, runsOutAt: string | null, tz: string, left = false): string | null {
  if (atResetPct === null) return null;
  if (left) return atResetPct >= 100 ? (runsOutAt ? `Runs out around ${whenShort(runsOutAt, tz)}` : null) : `~${Math.round(100 - atResetPct)}% left at the reset`;
  if (atResetPct >= 100) return runsOutAt ? `Hits 100% around ${whenShort(runsOutAt, tz)}` : null;
  return `~${Math.round(atResetPct)}% at the reset`;
}

export const ALERT_TEXT = {
  reserve: "At this pace the last 10% reserved for important work gets used. Alert only: nothing is changed for you.",
  runs_out: "At this pace the allowance runs out before the reset. Alert only: nothing is changed for you.",
} as const;

// ---- scorecard
export type DeltaKey = "cost_per_good" | "first_try_ci" | "rework" | "corrections";
export type Delta = { cur: number | null; prev: number | null; change: number | null; tone: "better" | "worse" | "same" | null };
const sign = (n: number) => (n > 0 ? "+" : n < 0 ? "-" : "");
/** The line under a scorecard number: "-13 pts vs last week", "same as last week". */
export function deltaText(key: DeltaKey, d: Delta, label: string, usd: (n: number) => string): string {
  if (d.change === null || d.tone === null) return `no ${label} to compare`;
  if (d.tone === "same") return `same as ${label}`;
  const c = d.change;
  const body = key === "cost_per_good" ? `${sign(c)}${usd(Math.abs(c))}` : key === "corrections" ? `${sign(c)}${Math.abs(c).toFixed(2)}` : `${sign(c)}${Math.round(Math.abs(c) * 100)} pts`;
  return `${body} vs ${label}`;
}
