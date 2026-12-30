// Dashboard filter state: validation, range windows, shifting and what is remembered (v4 HelperBranches2, SpecParams1-2). Pure.
import { normalizeAccountSpec } from "./accounts-shared";
import { boundEnd, boundStart, chooseBy, isBound, prevBounds, spanHours } from "./buckets";
import {
  DEFAULT_BY, DEFAULT_FILTERS, DEFAULT_METRIC, DEFAULT_PCT_WINDOW, DEFAULT_RANGE, FACETS,
  type ByChoice, type DashboardRequest, type Facet, type FacetOption, type Facets, type FilterState, type Metric, type PctWindow, type RangePreset, type RangeState,
} from "./dashboard-types";
import { hasFiveHourLimit } from "./limit-math";
import { MAX_RESETS } from "./reset-periods";
import { modelTier } from "./pricing";
import { asTier, TIERS } from "./tiers";
import { sourceLabel } from "./source";
import { addDays, daysDiff, localDay, normalizeTz } from "./tz";

export const RANGE_PRESETS = ["1", "7", "30", "90", "365", "week", "5h"] as const;
export const MAX_VALUES = 50;
export const MAX_VALUE_LENGTH = 200;
export const MAX_WEEK_SHIFT = 104;
export const MAX_5H_SHIFT = 500;
export const MAX_RANGE_DAYS = 400;

const H = 3_600_000, D = 86_400_000;
const hourIso = (t: number) => new Date(t).toISOString().slice(0, 13);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
type Hours = { from: string; to: string };
const SHIFT_MAX = { week: MAX_WEEK_SHIFT, "5h": MAX_5H_SHIFT } as const;
const isLive = (p: string): p is "week" | "5h" => p === "week" || p === "5h";

function cleanValues(x: unknown): string[] {
  if (!Array.isArray(x)) return [];
  const out: string[] = [];
  for (const v of x) {
    if (typeof v !== "string") continue;
    const s = v.trim();
    if (!s || s.length > MAX_VALUE_LENGTH || out.includes(s)) continue;
    out.push(s);
    if (out.length >= MAX_VALUES) break;
  }
  return out;
}
export function normalizeFilters(x: unknown): FilterState {
  const o = isObj(x) ? x : {};
  return Object.fromEntries(FACETS.map((f) => [f, cleanValues(o[f])])) as FilterState;
}

export function normalizeRange(x: unknown): RangeState {
  if (!isObj(x)) return { ...DEFAULT_RANGE } as RangeState;
  const p = x.preset;
  if (typeof p === "string" && (RANGE_PRESETS as readonly string[]).includes(p)) {
    const preset = p as RangePreset, out: { preset: RangePreset; shift?: number; period?: number } = { preset };
    if (isLive(preset) && Number.isInteger(x.shift) && x.shift !== 0 && Math.abs(x.shift as number) <= SHIFT_MAX[preset]) out.shift = x.shift as number;
    if (preset === "week" && Number.isInteger(x.period) && (x.period as number) >= 0 && (x.period as number) <= MAX_RESETS) out.period = x.period as number;
    return out;
  }
  if (isBound(x.from) && isBound(x.to)) {
    const start = boundStart(x.from), end = boundEnd(x.to);
    if (start < end && (end - start) / D - 1 <= MAX_RANGE_DAYS) return { from: x.from, to: x.to };
  }
  return { ...DEFAULT_RANGE } as RangeState;
}
const oneOf = <T extends string>(x: unknown, list: readonly T[], d: T): T => ((list as readonly unknown[]).includes(x) ? (x as T) : d);
export const normalizeBy = (x: unknown) => oneOf<ByChoice>(x, ["auto", "hour", "day"], DEFAULT_BY);
export const normalizeMetric = (x: unknown) => oneOf<Metric>(x, ["tokens", "cost", "pct"], DEFAULT_METRIC);
export const normalizePctWindow = (x: unknown) => oneOf<PctWindow>(x, ["five_hour", "seven_day"], DEFAULT_PCT_WINDOW);
/** An Ultra plan has no 5-hour limit, so the weekly window is used. */
export const effectivePctWindow = (window: PctWindow, plan: string | null | undefined): PctWindow => (hasFiveHourLimit(plan) ? window : "seven_day");

export function normalizeRequest(x: unknown): Omit<DashboardRequest, "ifVersion"> {
  const o = isObj(x) ? x : {};
  const compare = normalizeAccountSpec(o.compare);
  return {
    ...(compare?.includes(",") ? { compare } : {}),
    filters: normalizeFilters(o.filters), range: normalizeRange(o.range), by: normalizeBy(o.by), metric: normalizeMetric(o.metric),
    pctWindow: normalizePctWindow(o.pctWindow), account: normalizeAccountSpec(o.account), tz: normalizeTz(o.tz),
  };
}

export function weekWindow(resetsAt: string | null | undefined, now: Date, shift = 0, tz = "UTC"): Hours {
  const t = Date.parse(resetsAt ?? "");
  if (!Number.isFinite(t)) {
    const today = localDay(+now, tz);
    return { from: addDays(today, -6 + 7 * shift), to: addDays(today, 7 * shift) };
  }
  let end = t;
  while (end <= +now) end += 7 * D;
  end = Math.round(end / H) * H + shift * 7 * D;
  return { from: hourIso(end - 7 * D), to: hourIso(end) };
}
export function fiveHourWindow(resetsAt: string | null | undefined, now: Date, shift = 0): Hours {
  const t = Date.parse(resetsAt ?? "");
  let end: number;
  if (!Number.isFinite(t)) end = Math.ceil(+now / H) * H;
  else {
    end = t;
    while (end <= +now) end += 5 * H;
    end = Math.round(end / H) * H;
  }
  end += shift * 5 * H;
  return { from: hourIso(end - 5 * H), to: hourIso(end) };
}

/** `periods` is the week plus its parts (from splitWeek). Without a picked period the range is the whole week, so the label and the figures always cover the same days. */
export type WeekPeriods = { week: Hours; parts: Hours[] };
export function resolveRange(r: RangeState, now: Date, weekEnd: string | null | undefined, tz = "UTC", periods?: WeekPeriods | null): Hours {
  if (!("preset" in r)) return { from: r.from, to: r.to };
  if (r.preset === "week") {
    const w = weekWindow(weekEnd, now, r.shift ?? 0, tz);
    if (periods && periods.week.from === w.from && periods.week.to === w.to && r.period !== undefined) return periods.parts[r.period] ?? w;
    return w;
  }
  if (r.preset === "5h") return fiveHourWindow(weekEnd, now, r.shift ?? 0);
  const today = localDay(+now, tz);
  return { from: addDays(today, -(Number(r.preset) - 1)), to: today };
}

export function periodName(r: RangeState, tz = "UTC"): string {
  if ("preset" in r) {
    if (r.preset === "week") return r.period !== undefined ? "reset period" : "week window";
    if (r.preset === "5h") return "5-hour window";
    return r.preset === "1" ? "day" : `${r.preset} days`;
  }
  if (r.from.length <= 10 && r.to.length <= 10) { const n = daysDiff(r.from, r.to) + 1; return n === 1 ? "day" : `${n} days`; }
  const n = spanHours(r.from, r.to, tz);
  return n === 1 ? "hour" : `${n} hours`;
}

export function shiftRange(r: RangeState, dir: 1 | -1, now: Date, weekEnd: string | null | undefined, tz = "UTC"): RangeState {
  if ("preset" in r && isLive(r.preset)) {
    const max = SHIFT_MAX[r.preset];
    const shift = Math.max(-max, Math.min(max, (r.shift ?? 0) + dir));
    return shift === 0 ? { preset: r.preset } : { preset: r.preset, shift };
  }
  const { from, to } = resolveRange(r, now, weekEnd, tz);
  if (from.length <= 10 && to.length <= 10) {
    const n = daysDiff(from, to) + 1;
    return { from: addDays(from, dir * n), to: addDays(to, dir * n) };
  }
  const start = boundStart(from, tz), end = boundEnd(to, tz), len = end - start;
  return { from: hourIso(start + dir * len), to: hourIso(end + dir * len) };
}
export const previousPeriod = prevBounds;
export function resolveBy(requested: ByChoice | undefined, from: string, to: string, tz = "UTC") {
  return chooseBy(requested === "auto" ? undefined : requested, from, to, tz);
}

// ---- selections (inputs are never mutated)
const copyFilters = (f: FilterState): FilterState => Object.fromEntries(FACETS.map((k) => [k, [...f[k]]])) as FilterState;
export const clearFilters = (): FilterState => copyFilters(DEFAULT_FILTERS);
export const hasFilters = (f: FilterState) => FACETS.some((k) => f[k].length > 0);
export function removeValue(f: FilterState, facet: Facet, value: string): FilterState {
  const out = copyFilters(f);
  out[facet] = out[facet].filter((v) => v !== value);
  return out;
}
export function toggleValue(f: FilterState, facet: Facet, value: string): FilterState {
  if (f[facet].includes(value)) return removeValue(f, facet, value);
  const out = copyFilters(f);
  if (out[facet].length < MAX_VALUES) out[facet].push(value);
  return out;
}

export function tierOfModel(id: string): string {
  return asTier(modelTier(id));
}
export function groupModelsByTier<T extends { value: string; tier?: string }>(options: T[]): { tier: string; options: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const o of options) {
    const t = o.tier ?? tierOfModel(o.value);
    (groups.get(t) ?? groups.set(t, []).get(t)!).push(o);
  }
  const order = [...TIERS as readonly string[], ...[...groups.keys()].filter((t) => !(TIERS as readonly string[]).includes(t))];
  return order.filter((t) => groups.has(t)).map((tier) => ({ tier, options: groups.get(tier)! }));
}
export function tierState(ids: string[], selected: string[]): "none" | "some" | "all" {
  const n = ids.filter((i) => selected.includes(i)).length;
  return n === 0 ? "none" : n === ids.length ? "all" : "some";
}
export function toggleTier(selected: string[], ids: string[]): string[] {
  if (!ids.length) return [...selected];
  if (ids.every((i) => selected.includes(i))) return selected.filter((s) => !ids.includes(s));
  return [...selected, ...ids.filter((i) => !selected.includes(i))].slice(0, MAX_VALUES);
}
export function pills(f: FilterState, facets?: Partial<Facets> | null): { facet: Facet; value: string; label: string }[] {
  return FACETS.flatMap((facet) => f[facet].map((value) => ({
    facet, value,
    label: facet === "pc" ? sourceLabel(value).label : (facets?.[facet] as FacetOption[] | undefined)?.find((o) => o.value === value)?.label ?? value,
  })));
}

// ---- what the browser remembers
export type Persisted = {
  filters: FilterState; range: RangeState; by: ByChoice; metric: Metric; pctWindow: PctWindow; paused: boolean; openSession: { pc: string; id: string } | null;
};
const KEY = "ctt.dashboard.v1", PERSON_KEY = "ctt.person.v1";
type Store = Pick<Storage, "getItem" | "setItem">;
const store = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

export const defaultPersisted = (): Persisted => ({ filters: clearFilters(), range: { ...DEFAULT_RANGE } as RangeState, by: DEFAULT_BY, metric: DEFAULT_METRIC, pctWindow: DEFAULT_PCT_WINDOW, paused: false, openSession: null });
const cleanId = (x: unknown) => (typeof x === "string" && x.length > 0 && x.length <= MAX_VALUE_LENGTH ? x : null);
export function normalizePersisted(x: unknown): Persisted {
  const o = isObj(x) ? x : {}, s = isObj(o.openSession) ? o.openSession : {};
  const pc = cleanId(s.pc), id = cleanId(s.id);
  // A past week is not remembered: the page always opens on the current window (shift is kept in memory for the session by the provider).
  const range = normalizeRange(o.range);
  if ("shift" in range) delete range.shift;
  if ("period" in range) delete range.period; // it counts resets of the week on show, so it is kept in memory with the shift
  return { filters: clearFilters(), range, by: normalizeBy(o.by), metric: normalizeMetric(o.metric), pctWindow: normalizePctWindow(o.pctWindow), paused: o.paused === true, openSession: pc && id ? { pc, id } : null };
}
export function loadPersisted(s: Store | null = store()): Persisted {
  try {
    const raw = s?.getItem(KEY);
    return raw ? normalizePersisted(JSON.parse(raw)) : defaultPersisted();
  } catch { return defaultPersisted(); }
}
export function savePersisted(p: Persisted, s: Store | null = store()): void {
  try { s?.setItem(KEY, JSON.stringify({ ...p, filters: clearFilters() })); } catch { /* storage full or blocked: nothing to do */ }
}
function readPersonMap(s: Store | null): Record<string, unknown> {
  try { const m = JSON.parse(s?.getItem(PERSON_KEY) ?? ""); return isObj(m) ? m : {}; } catch { return {}; }
}
export const loadPerson = (account: string | null, s: Store | null = store()): string[] => (account ? cleanValues(readPersonMap(s)[account]) : []);
export function savePerson(account: string | null, values: string[], s: Store | null = store()): void {
  if (!account) return;
  try {
    const map = readPersonMap(s), clean = cleanValues(values);
    if (clean.length) map[account] = clean; else delete map[account];
    s?.setItem(PERSON_KEY, JSON.stringify(map));
  } catch { /* storage blocked: nothing to do */ }
}

// ---- URL
export const filtersQuery = (f?: FilterState | null) => (f && hasFilters(f) ? `&filters=${encodeURIComponent(JSON.stringify(f))}` : "");
export function filtersFromParams(p: { get(k: string): string | null }): FilterState {
  try { const raw = p.get("filters"); return raw ? normalizeFilters(JSON.parse(raw)) : clearFilters(); } catch { return clearFilters(); }
}
const FACET_WORD: Record<Facet, string> = { person: "person", pc: "PC", project: "project", category: "category", model: "model", kind: "session type" };
export function filterNote(f: FilterState | undefined, unsupported: Facet[]): string | null {
  const names = f ? unsupported.filter((k) => f[k].length > 0).map((k) => FACET_WORD[k]) : [];
  return names.length ? `Not filtered by ${names.join(", ")}.` : null;
}
