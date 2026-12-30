// Limit windows, pace, plans, shared capacity and reset detection. Pure: no database, no clock (callers pass `now`).
import { sortModels } from "./model-names";
import { TIERS } from "./tiers";

/** Claude has the 5-hour and the weekly window. Codex names a window by its length: these two, or any other as "min_<minutes>". */
export type LimitWindowName = "five_hour" | "seven_day";
export type ResetSource = "scheduled" | "early" | "manual";
export type Alert = "none" | "reserve" | "runs_out";

export const WINDOWS: Record<LimitWindowName, { name: LimitWindowName; label: string; short: string; seconds: number }> = {
  five_hour: { name: "five_hour", label: "5-hour window", short: "5h", seconds: 18_000 },
  seven_day: { name: "seven_day", label: "Weekly window", short: "7d", seconds: 604_800 },
};
const OTHER_WINDOW = /^min_([1-9]\d{0,5})$/;
export const isWindowName = (name: string): name is LimitWindowName => name in WINDOWS || OTHER_WINDOW.test(name);
/** The stored name of a window that is this many minutes long; null for a length that makes no sense. */
export function windowNameOf(minutes: number): string | null {
  if (minutes === 300) return "five_hour";
  if (minutes === 10_080) return "seven_day";
  return isWindowName(`min_${minutes}`) ? `min_${minutes}` : null;
}
export function windowInfo(name: string): { name: LimitWindowName; label: string; short: string; seconds: number } {
  const known = WINDOWS[name as LimitWindowName];
  if (known) return known;
  const min = Number(OTHER_WINDOW.exec(name)?.[1] ?? 0);
  const [n, unit] = min % 1440 === 0 ? [min / 1440, "day"] : min % 60 === 0 ? [min / 60, "hour"] : [min, "minute"];
  return { name: name as LimitWindowName, label: `${n}-${unit} window`, short: `${n}${unit[0]}`, seconds: min * 60 };
}
const lenMs = (name: string) => windowInfo(name).seconds * 1000;

const MIN = 60_000, H = 3_600_000, D = 86_400_000;
export const RESERVE_PCT = 10;
export const RESET_JITTER_MS = H;
export const RESET_DROP_PTS = 15;
export const RESET_DROP_TO_PCT = 5;
export const FAR_FUTURE_MS = 8 * D;
export const RESET_MERGE_MS = 10 * MIN;
export const RESET_MANUAL_MERGE_MS = H;
export const SCHEDULED_SLACK_MS = 5 * MIN;
export const CONFIRM_FLOOR_PCT = 30;
export const CONFIRM_RISE_PTS = 10;
export const CONFIRM_WINDOW_MS = 12 * H;
export const CONFIRM_MIN_GAP_MS = MIN;
export const BANK_MAX = 9;
export const CAP_MIN_PCT = 10;
export const CAP_MIN_WINDOWS = 3;
export const CAP_WINDOWS_MAX = 8;
export const LIVE_START_SLACK_MS = H;

export type Snapshot = { account: string; person: string; pc: string; window_name: string; used_pct: number; resets_at: string; captured_at: string };
export type SpendRow = { person: string; pc: string; tier: string; cost: number; ci?: boolean };
export type Share = { key: string; cost: number; pct: number };
export type PersonShare = { person: string; cost: number; pct: number; models: Share[]; pcs: Share[] };
export type AccountWindow = {
  name: LimitWindowName; status: "none" | "expired" | "live" | "ended";
  pct: number | null; start: string | null; resetsAt: string | null;
  elapsed: number | null; atResetPct: number | null; alert: Alert; runsOutAt: string | null;
  people: PersonShare[]; totalCost: number; ciCost: number; ciPct: number;
  capturedAt: string | null; checkedAt?: string; fromPc: string | null; fromPerson: string | null; // the reading the window shows
};

const ms = (iso: string) => Date.parse(iso);

export function freshestSnapshot(snaps: Snapshot[], window: string): Snapshot | null {
  let best: Snapshot | null = null;
  for (const s of snaps) if (s.window_name === window && (!best || ms(s.captured_at) > ms(best.captured_at))) best = s;
  return best;
}

export function countdown(t: number): string {
  if (t <= 0) return "now";
  if (t < MIN) return "<1m";
  const m = Math.floor(t / MIN);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
export function ago(t: number): string {
  const x = Math.max(0, t);
  if (x < MIN) return "just now";
  if (x < H) return `${Math.floor(x / MIN)} min ago`;
  const h = Math.floor(x / H);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
}

export const paceAlert = (atResetPct: number | null, reserve = RESERVE_PCT): Alert =>
  atResetPct === null ? "none" : atResetPct >= 100 ? "runs_out" : atResetPct >= 100 - reserve ? "reserve" : "none";

export function allocate(total: number, costs: number[]): number[] {
  const sum = costs.reduce((a, b) => a + b, 0);
  return costs.map((c) => (sum > 0 ? (total * c) / sum : 0));
}
/** Largest-remainder rounding: the parts add up to the rounded sum. */
export function roundShares(parts: number[]): number[] {
  const floors = parts.map(Math.floor);
  let missing = Math.round(parts.reduce((a, b) => a + b, 0)) - floors.reduce((a, b) => a + b, 0);
  const order = parts.map((p, i) => ({ i, f: p - Math.floor(p) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (const { i } of order) if (missing-- > 0) floors[i]++;
  return floors;
}

export function projection(startMs: number, resetsMs: number, pct: number, nowMs: number) {
  const elapsed = Math.min(1, Math.max(0, (nowMs - startMs) / Math.max(1, resetsMs - startMs)));
  return { elapsed, atResetPct: elapsed >= 0.1 && pct > 0 ? pct / elapsed : null };
}
export const runsOutAt = (startMs: number, elapsedMs: number, pct: number) => new Date(startMs + (elapsedMs * 100) / pct).toISOString();

export const TIER_ORDER = TIERS;
const iso = (t: number) => new Date(t).toISOString();

function sumBy<T>(rows: T[], key: (r: T) => string, cost: (r: T) => number) {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + cost(r));
  return [...m];
}
function shares(entries: [string, number][], pct: number): Share[] {
  const p = allocate(pct, entries.map((e) => e[1]));
  return entries.map(([key, cost], i) => ({ key, cost, pct: p[i] }));
}
/** People by cost, each with models (family order) and PCs (by cost); every level's pct adds up to the one above. */
function split(pct: number, rows: SpendRow[]): PersonShare[] {
  const people = sumBy(rows, (r) => r.person, (r) => r.cost).sort((a, b) => b[1] - a[1]);
  const pp = allocate(pct, people.map((e) => e[1]));
  const order = sortModels(rows.map((r) => r.tier));
  return people.map(([person, cost], i) => {
    const mine = rows.filter((r) => r.person === person);
    return {
      person, cost, pct: pp[i],
      models: shares(sumBy(mine, (r) => r.tier, (r) => r.cost).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])), pp[i]),
      pcs: shares(sumBy(mine, (r) => r.pc, (r) => r.cost).sort((a, b) => b[1] - a[1]), pp[i]),
    };
  });
}

function fill(name: LimitWindowName, snap: Snapshot, rows: SpendRow[], startMs: number) {
  const spend = rows.filter((r) => r.cost > 0);
  const totalCost = spend.reduce((a, r) => a + r.cost, 0);
  const ciCost = spend.filter((r) => r.ci).reduce((a, r) => a + r.cost, 0);
  const pct = snap.used_pct;
  return { spend, totalCost, ciCost, ciPct: totalCost > 0 ? (pct * ciCost) / totalCost : 0, pct, resetsMs: ms(snap.resets_at), startMs, name };
}

export function buildAccountWindow(name: LimitWindowName, snap: Snapshot | null, rows: SpendRow[], now: Date, startIso?: string): AccountWindow {
  const from = { capturedAt: snap?.captured_at ?? null, fromPc: snap?.pc ?? null, fromPerson: snap?.person ?? null };
  const empty = { ...from, pct: null, start: null, resetsAt: null, elapsed: null, atResetPct: null, alert: "none" as Alert, runsOutAt: null, people: [], totalCost: 0, ciCost: 0, ciPct: 0 };
  if (!snap) return { name, status: "none", ...empty };
  const resetsMs = ms(snap.resets_at);
  const natural = resetsMs - lenMs(name);
  const startMs = startIso ? Math.min(resetsMs, Math.max(natural, ms(startIso))) : natural;
  if (resetsMs <= now.getTime()) return { name, status: "expired", ...empty, start: iso(startMs), resetsAt: iso(resetsMs) };
  const f = fill(name, snap, rows, startMs);
  const { elapsed, atResetPct } = projection(startMs, resetsMs, f.pct, now.getTime());
  return {
    ...from, name, status: "live", pct: f.pct, start: iso(startMs), resetsAt: iso(resetsMs), elapsed, atResetPct,
    alert: paceAlert(atResetPct),
    runsOutAt: atResetPct !== null && atResetPct >= 100 && f.pct < 100 ? runsOutAt(startMs, elapsed * (resetsMs - startMs), f.pct) : null,
    people: split(f.pct, f.spend), totalCost: f.totalCost, ciCost: f.ciCost, ciPct: f.ciPct,
  };
}

export function buildPastWindow(name: LimitWindowName, snap: Snapshot, rows: SpendRow[], startIso?: string): AccountWindow {
  const resetsMs = ms(snap.resets_at);
  const startMs = resetsMs - lenMs(name);
  const f = fill(name, snap, rows, startMs);
  return {
    capturedAt: snap.captured_at, fromPc: snap.pc, fromPerson: snap.person,
    name, status: "ended", pct: f.pct, start: startIso ?? iso(startMs), resetsAt: iso(resetsMs), elapsed: null, atResetPct: null,
    alert: "none", runsOutAt: null, people: split(f.pct, f.spend), totalCost: f.totalCost, ciCost: f.ciCost, ciPct: f.ciPct,
  };
}

// ---- window instances (past windows grouped from raw reports)
export type WindowReport = { resets_at: string; captured_at: string; used_pct: number; pc: string; peak: number; start?: string | null };
export type WindowInstance = { window: LimitWindowName; start: string; resetsAt: string; usedPct: number; capturedAt: string; pc: string; peak: number; early?: boolean };
const minute = (iso_: string) => Math.round(ms(iso_) / MIN) * MIN;

export function groupWindowInstances(rows: WindowReport[], window: LimitWindowName, now: Date): WindowInstance[] {
  const groups = new Map<string, WindowReport[]>();
  for (const r of rows) {
    const key = `${minute(r.resets_at)}|${r.start ? minute(r.start) : ""}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
  }
  const out: WindowInstance[] = [];
  for (const g of groups.values()) {
    const resetsMs = minute(g[0].resets_at);
    if (resetsMs > now.getTime()) continue;
    const last = g.reduce((a, b) => (ms(b.captured_at) > ms(a.captured_at) ? b : a));
    out.push({
      window, start: g[0].start ?? iso(resetsMs - lenMs(window)), resetsAt: iso(resetsMs), usedPct: last.used_pct,
      capturedAt: last.captured_at, pc: last.pc, peak: Math.max(...g.map((r) => r.peak)),
    });
  }
  return out.sort((a, b) => ms(b.resetsAt) - ms(a.resetsAt) || ms(b.start) - ms(a.start));
}
/** Codex weeks: every window runs from its first use to its reset time, or to the reset that came first (`early`). Unused windows (0%) are left out. Newest first. */
export function codexWeeks(rows: WindowReport[], resets: string[], sinceIso: string, now: Date): WindowInstance[] {
  const groups: WindowReport[][] = [];
  for (const r of [...rows].sort((a, b) => ms(a.resets_at) - ms(b.resets_at))) {
    const g = groups[groups.length - 1];
    if (g && ms(r.resets_at) - ms(g[g.length - 1].resets_at) <= 10 * MIN) g.push(r); else groups.push([r]);
  }
  const at = resets.map(ms).sort((a, b) => a - b), out: WindowInstance[] = [];
  for (const g of groups) {
    const last = g.reduce((a, b) => (ms(b.captured_at) > ms(a.captured_at) ? b : a)), peak = Math.max(...g.map((r) => r.peak));
    const due = minute(last.resets_at), cut = at.find((t) => t > ms(last.captured_at)) ?? Infinity, end = Math.min(due, cut);
    if (!(peak > 0) || end > now.getTime() || end < ms(sinceIso)) continue;
    out.push({ window: "seven_day", start: iso(due - lenMs("seven_day")), resetsAt: iso(end), usedPct: last.used_pct, capturedAt: last.captured_at, pc: last.pc, peak, early: due - end > RESET_JITTER_MS });
  }
  return out.sort((a, b) => ms(b.resetsAt) - ms(a.resetsAt));
}
export const endedEarlySeen = (i: WindowInstance) => ms(i.resetsAt) - ms(i.capturedAt) > 0.1 * lenMs(i.window);

// ---- plans
export type Plan = { label: string; multiplier: number };
export function parsePlan(text: string | null | undefined): Plan | null {
  if (!text) return null;
  if (/ultra|max\D{0,3}20|20\s*x/i.test(text)) return { label: "Ultra", multiplier: 20 };
  if (/max\D{0,3}5\b|5\s*x/i.test(text)) return { label: "Max 5x", multiplier: 5 };
  if (/\bpro\b/i.test(text)) return { label: "Pro", multiplier: 1 };
  return null;
}
export const hasFiveHourLimit = (plan: string | null | undefined) => plan !== "Ultra";
export const anyFiveHourLimit = (plans: (string | null | undefined)[]) => plans.some(hasFiveHourLimit);
export type PlanSource = { plan?: string | null; organization?: string | null } | null | undefined;
/** The plan label of an account: its plan text, else its organization text (old app's `planOf`). */
export const planLabelOf = (a: PlanSource) => (parsePlan(a?.plan) ?? parsePlan(a?.organization))?.label;
/** Old `showPctWindow`: false when no selected account has a 5-hour limit (Ultra), so the % view is weekly only. */
export const showPctWindow = (account: PlanSource, multi: PlanSource[] | null | undefined) => (multi ? anyFiveHourLimit(multi.map(planLabelOf)) : hasFiveHourLimit(planLabelOf(account)));
/** Old limits strip: the 5-hour block is hidden for an Ultra account, unless a past 5-hour window is on show. */
export const shownWindows = <T extends { name: string }>(wins: T[], account: PlanSource, pastFiveHour: boolean) => wins.filter((w) => w.name !== "five_hour" || hasFiveHourLimit(planLabelOf(account)) || pastFiveHour);
export const windowsFor = (plans: (string | null | undefined)[]) => (anyFiveHourLimit(plans) ? [WINDOWS.five_hour, WINDOWS.seven_day] : [WINDOWS.seven_day]);

// ---- capacity
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
export const capSample = (spend: number, used: number) => (used < CAP_MIN_PCT || !(spend > 0) ? null : (spend / used) * 100);
export const dollarsPerPct = (spend: number, used: number) => { const c = capSample(spend, used); return c === null ? null : c / 100; };
export function dollarsPerPctNote(w: Pick<AccountWindow, "name" | "status" | "pct" | "totalCost">): string | null {
  if (w.name !== "seven_day" || w.status !== "live" || w.pct === null) return null;
  const d = dollarsPerPct(w.totalCost, w.pct);
  return d === null || Math.round(d) < 1 ? null : ` ≈ $${Math.round(d)} per 1% at API prices.`;
}

export type CapInput = { account: string; label: string; plan: Plan | null; samples: number[]; current: Pick<AccountWindow, "status" | "pct" | "totalCost"> };
export type CapAccount = { account: string; label: string; capUsd: number | null; basis: "measured" | "plan" | "unknown"; spendUsd: number; pct: number | null };
export type Combined = { name: LimitWindowName; accounts: CapAccount[]; reference: CapAccount | null; capUsd: number | null; spendUsd: number; pct: number | null; reason: string | null };

export function combineWindow(name: LimitWindowName, inputs: CapInput[]): Combined {
  const list = name === "five_hour" ? inputs.filter((i) => i.plan?.label !== "Ultra") : inputs;
  const own = list.map((i) => ({ i, cap: i.samples.length >= CAP_MIN_WINDOWS ? median(i.samples.slice(0, CAP_WINDOWS_MAX)) : null }));
  let unit: number | null = null, best = -1;
  for (const o of own) if (o.cap !== null && o.i.plan && o.i.samples.length > best) { best = o.i.samples.length; unit = o.cap / o.i.plan.multiplier; }
  const accounts: CapAccount[] = own.map(({ i, cap }) => {
    const live = i.current.status === "live";
    const base = { account: i.account, label: i.label, spendUsd: live ? i.current.totalCost : 0, pct: live ? i.current.pct : null };
    if (cap !== null) return { ...base, capUsd: cap, basis: "measured" };
    if (unit !== null && i.plan) return { ...base, capUsd: unit * i.plan.multiplier, basis: "plan" };
    return { ...base, capUsd: null, basis: "unknown" };
  });
  const spendUsd = accounts.reduce((a, x) => a + x.spendUsd, 0);
  let reference: CapAccount | null = null;
  for (const a of accounts) if (a.capUsd !== null && (!reference || a.capUsd > reference.capUsd!)) reference = a;
  const out = { name, accounts, reference, capUsd: reference?.capUsd ?? null, spendUsd };
  if (!reference) return { ...out, pct: null, reason: "capacity unknown: too few past windows and no plan to compare with" };
  const blocked = accounts.filter((a) => a.capUsd === null && a.spendUsd > 0);
  if (blocked.length) return { ...out, pct: null, reason: `capacity unknown for ${blocked.map((a) => a.label).join(", ")}` };
  return { ...out, pct: (spendUsd / reference.capUsd!) * 100, reason: null };
}

// ---- reset detection
export type ResetEvent = { at: string; source: ResetSource; marked?: boolean };
export type Detected = { at: string; source: ResetSource };
/** idle: the window before it was unused (0%). Codex gives an unused window a reset time of "now + 7 days" that moves with every reading, so such a move alone proves no reset. */
export type WalkedReset = Detected & { old_resets_at: string; new_resets_at: string; pc: string; idle?: true };

export function detectReset(prev: Snapshot | null, next: Snapshot): Detected | null {
  if (!prev) return null;
  const shift = ms(next.resets_at) - ms(prev.resets_at);
  if (shift < -RESET_JITTER_MS) return null;
  if (shift > RESET_JITTER_MS) {
    if (ms(prev.resets_at) <= ms(next.captured_at) + SCHEDULED_SLACK_MS) return { at: iso(ms(prev.resets_at)), source: "scheduled" };
    return { at: iso(Math.min(ms(next.captured_at), Math.max(ms(prev.captured_at), ms(next.resets_at) - lenMs("seven_day")))), source: "early" };
  }
  return ms(next.captured_at) > ms(prev.captured_at) && next.used_pct <= RESET_DROP_TO_PCT && next.used_pct <= prev.used_pct - RESET_DROP_PTS
    ? { at: iso(ms(next.captured_at)), source: "early" } : null;
}
export const isStaleReading = (prev: Snapshot, next: Snapshot) => ms(next.resets_at) < ms(prev.resets_at) - RESET_JITTER_MS;
const farFuture = (s: Snapshot) => ms(s.resets_at) - ms(s.captured_at) > FAR_FUTURE_MS;
const byCaptured = (a: Snapshot, b: Snapshot) => ms(a.captured_at) - ms(b.captured_at);

export function walkResets(prev: Snapshot | null, rows: Snapshot[]): WalkedReset[] {
  const out: WalkedReset[] = [];
  for (const next of rows.filter((r) => r.window_name === "seven_day").sort(byCaptured)) {
    if (farFuture(next) || (prev && isStaleReading(prev, next))) continue;
    const d = detectReset(prev, next);
    if (d && prev) out.push({ ...d, old_resets_at: prev.resets_at, new_resets_at: next.resets_at, pc: next.pc, ...(prev.used_pct === 0 ? { idle: true as const } : {}) });
    prev = next;
  }
  return out;
}

export function walkConfirmedDrops(rows: Snapshot[], prev: Snapshot | null = null): WalkedReset[] {
  const sorted = [...(prev ? [prev] : []), ...rows.filter((r) => r.window_name === "seven_day")].sort(byCaptured);
  const c: Snapshot[] = [];
  const seen = new Set<string>();
  for (const r of sorted) {
    const key = `${Math.floor(ms(r.captured_at) / MIN)}|${r.resets_at}`;
    if (farFuture(r) || seen.has(key) || (c.length && isStaleReading(c[c.length - 1], r))) continue;
    seen.add(key);
    c.push(r);
  }
  const out: WalkedReset[] = [];
  for (let i = 2; i < c.length; i++) {
    const n = c[i], p = c[i - 1], q = c[i - 2], t = ms(n.captured_at);
    // shortcut: "same resets_at" for later readings means within the 1 h jitter, golden settles it
    const same = (x: Snapshot) => Math.abs(ms(x.resets_at) - ms(n.resets_at)) <= RESET_JITTER_MS;
    if (!same(p) || t - ms(q.captured_at) > CONFIRM_WINDOW_MS || t - ms(p.captured_at) > CONFIRM_WINDOW_MS) continue;
    const high = Math.min(p.used_pct, q.used_pct);
    if (n.used_pct > CONFIRM_FLOOR_PCT || high - n.used_pct < RESET_DROP_PTS) continue;
    const later = c.slice(i + 1).filter((x) => ms(x.captured_at) - t <= CONFIRM_WINDOW_MS && same(x));
    if (later.some((x) => x.used_pct > n.used_pct + CONFIRM_RISE_PTS)) continue;
    if (later.some((x) => ms(x.captured_at) - t >= CONFIRM_MIN_GAP_MS && x.used_pct <= high - RESET_DROP_PTS))
      out.push({ at: iso(t), source: "early", old_resets_at: p.resets_at, new_resets_at: n.resets_at, pc: n.pc });
  }
  return out;
}

export type FoldChange = "inserted" | "upgraded" | "merged" | "kept";
export function foldReset(events: ResetEvent[], ev: ResetEvent): { events: ResetEvent[]; change: FoldChange } {
  const t = ms(ev.at);
  const gap = (e: ResetEvent) => Math.abs(ms(e.at) - t);
  const closest = (list: ResetEvent[]) => list.reduce<ResetEvent | null>((a, e) => (!a || gap(e) < gap(a) ? e : a), null);
  const swap = (from: ResetEvent, to: ResetEvent, change: FoldChange) => ({ events: events.map((e) => (e === from ? to : e)), change });

  if (ev.source === "manual") {
    const m = closest(events.filter((e) => e.source === "early" && !e.marked && gap(e) <= RESET_MANUAL_MERGE_MS));
    if (m) return swap(m, { ...m, marked: true }, "merged");
  }
  const near = closest(events.filter((e) =>
    (gap(e) <= RESET_MERGE_MS && !(ev.source === "manual" && e.source === "early" && e.marked)) ||
    (ev.source === "early" && e.source === "early" && e.marked && gap(e) <= RESET_MANUAL_MERGE_MS)));
  if (ev.source === "early" && near?.source !== "early") {
    const m = events.find((e) => e.source === "manual" && ms(e.at) - t >= -RESET_MANUAL_MERGE_MS && ms(e.at) - t <= RESET_MERGE_MS);
    if (m) return swap(m, { ...m, source: "early", marked: true }, "merged");
  }
  if (!near) return { events: [...events, ev].sort((a, b) => ms(a.at) - ms(b.at)), change: "inserted" };
  if (ev.source === "early" && near.source === "scheduled") return swap(near, { ...near, source: "early" }, "upgraded");
  return { events, change: "kept" };
}
export const bankAfter = (banked: number, ev: ResetEvent, change: FoldChange) =>
  ev.source !== "scheduled" && (change === "inserted" || change === "upgraded") ? Math.max(0, banked - 1) : banked;

// ---- outlook
export type Outlook = { pctLeft: number; elapsed: number; atResetPct: number | null; runsOutAt: string | null; lastsUntil: string | null; timeLeftMs: number; tooEarly: boolean };
export function outlook(win: { pct: number; start: string; resetsAt: string }, banked: number, now: Date): Outlook {
  const s = ms(win.start), r = ms(win.resetsAt), n = now.getTime();
  const { elapsed, atResetPct } = projection(s, r, win.pct, n);
  const out = atResetPct !== null && atResetPct >= 100 && win.pct < 100 ? runsOutAt(s, elapsed * (r - s), win.pct) : null;
  const perWindow = win.pct > 0 ? Math.min(lenMs("seven_day"), (100 * (n - s)) / win.pct) : lenMs("seven_day");
  return {
    pctLeft: Math.max(0, 100 - win.pct), elapsed, atResetPct, runsOutAt: out,
    lastsUntil: out && banked > 0 && win.pct > 0 ? iso(ms(out) + banked * perWindow) : null,
    timeLeftMs: Math.max(0, r - n), tooEarly: atResetPct === null && win.pct < 100 && elapsed < 0.1,
  };
}
export function outlookSentence(o: Outlook, banked: number, when: (iso: string) => string, resetsAt: string): string {
  if (o.pctLeft <= 0) return `The limit is used up until the reset (${when(resetsAt)}).${banked > 0 ? " A reset in the bank starts a new window now." : ""}`;
  if (o.tooEarly) return "Too early in the window to project a pace (needs 10% of it gone).";
  if (o.runsOutAt) {
    const hit = `At this pace you hit 100% on ${when(o.runsOutAt)}`;
    return o.lastsUntil ? `${hit}; with ${banked} reset${banked === 1 ? "" : "s"} in the bank you last until ${when(o.lastsUntil)}.` : `${hit}.`;
  }
  if (o.atResetPct !== null) return `At this pace you end at about ${Math.round(o.atResetPct)}% at the reset (${when(resetsAt)}).`;
  return "No pace yet: nothing used so far.";
}

// ---- reset-to-reset windows
export type Bound = { start: string; end: string; kind: ResetSource; live: boolean };
export function windowBounds(events: ResetEvent[], liveResetsAt: string | null, firstSnapshotAt: string | null, now: Date, n = 8, startsOnUse = false): Bound[] {
  const nowMs = now.getTime();
  const starts = events.filter((e) => ms(e.at) <= nowMs).map((e) => ({ t: ms(e.at), kind: e.source }));
  const live = liveResetsAt !== null && ms(liveResetsAt) > nowMs;
  if (live) {
    const t = ms(liveResetsAt!) - lenMs("seven_day");
    // A Codex window starts at the first use after a reset, so a start soon after a known reset is not one more reset.
    const known = starts.some((s) => Math.abs(s.t - t) <= LIVE_START_SLACK_MS || (startsOnUse && s.t < t && t - s.t < lenMs("seven_day")));
    if (!known) starts.push({ t, kind: "scheduled" });
  } else if (!starts.length && firstSnapshotAt) starts.push({ t: ms(firstSnapshotAt), kind: "scheduled" });
  starts.sort((a, b) => a.t - b.t);
  const out = starts.map((s, i): Bound => {
    const last = i === starts.length - 1;
    const end = last ? Math.max(s.t, Math.min(liveResetsAt ? ms(liveResetsAt) : nowMs, nowMs)) : starts[i + 1].t;
    return { start: iso(s.t), end: iso(end), kind: s.kind, live: last && live };
  });
  return out.reverse().slice(0, n);
}

export type Aggregate = { byTier: Record<string, number>; peak: number | null; last: number | null; merged: number };
export function finishWindow(b: Bound, agg: Aggregate) {
  const tiers: Record<string, number> = Object.fromEntries(TIER_ORDER.map((t) => [t, 0]));
  for (const [k, v] of Object.entries(agg.byTier)) tiers[k in tiers ? k : "other"] += v;
  const total = Object.values(tiers).reduce((a, x) => a + x, 0);
  return {
    ...b, total, tiers, peakPct: agg.peak, lastPct: agg.last,
    perPct: agg.peak && agg.peak > 0 ? total / agg.peak : null,
    merged: agg.merged,
    perPr: agg.merged > 0 ? total / agg.merged : null,
    pctPerPr: agg.merged > 0 && agg.peak !== null ? agg.peak / agg.merged : null,
  };
}
