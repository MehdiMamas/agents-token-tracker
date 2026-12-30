// Range bounds and time buckets (v4 SpecParams1, HelperBranches1). Pure.
import { addDays, daysDiff, localDay, zonedMidnight } from "./tz";

export const MAX_HOURLY_DAYS = 14;
const H = 3_600_000;
const BOUND = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}))?$/;
const hourIso = (t: number) => new Date(t).toISOString().slice(0, 13);
const parts = (v: string) => BOUND.exec(v)!;

export function isBound(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = BOUND.exec(v);
  if (!m || (m[2] !== undefined && Number(m[2]) > 23)) return false;
  const date = new Date(`${m[1]}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === m[1];
}
export function boundStart(from: string, tz = "UTC"): number {
  const [, day, hh] = parts(from);
  return hh !== undefined ? Date.parse(`${day}T${hh}:00:00Z`) : zonedMidnight(day, tz);
}
export function boundEnd(to: string, tz = "UTC"): number {
  const [, day, hh] = parts(to);
  return hh !== undefined ? Date.parse(`${day}T${hh}:00:00Z`) : zonedMidnight(addDays(day, 1), tz);
}
export const rangeIso = (from: string, to: string, tz = "UTC"): [string, string] => [new Date(boundStart(from, tz)).toISOString(), new Date(boundEnd(to, tz)).toISOString()];
/** Intersect a calendar day or UTC hour with the selected range. The first
 * and last bars of a provider week can cover just part of a local day. */
export function sessionBounds(from: string, to: string, tz: string, bucket?: unknown): [string, string] | null {
  if (bucket === undefined) return rangeIso(from, to, tz);
  if (!isSessionBucket(bucket)) return null;
  const hour = bucket.length > 10;
  const key = hour ? bucket.slice(0, 13) : bucket;
  const start = boundStart(key, tz);
  const a = Math.max(boundStart(from, tz), start);
  const b = Math.min(boundEnd(to, tz), hour ? start + H : boundEnd(key, tz));
  return a < b ? [new Date(a).toISOString(), new Date(b).toISOString()] : null;
}

export function isSessionBucket(bucket: unknown): bucket is string {
  if (typeof bucket !== "string") return false;
  if (bucket.length === 10) return isBound(bucket);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/.test(bucket) && isBound(bucket.slice(0, 13));
}

/** Same start, end + 1 h: a reset can land up to 30 min after the rounded range end. */
export const fiveHourHistoryIso = (from: string, to: string, tz = "UTC"): [string, string] => [new Date(boundStart(from, tz)).toISOString(), new Date(boundEnd(to, tz) + H).toISOString()];
export const spanHours = (from: string, to: string, tz = "UTC") => Math.round((boundEnd(to, tz) - boundStart(from, tz)) / H);
export const hasHours = (from: string, to: string) => from.length > 10 || to.length > 10;

export function prevBounds(from: string, to: string, tz = "UTC"): { from: string; to: string } {
  if (!hasHours(from, to)) {
    const n = daysDiff(from, to) + 1;
    return { from: addDays(from, -n), to: addDays(from, -1) };
  }
  const start = boundStart(from, tz), len = boundEnd(to, tz) - start;
  return { from: hourIso(start - len), to: hourIso(start) };
}

/** The previous range cut to the same elapsed share as the current one, so a running range compares like for like. */
export function elapsedPrev(from: string, to: string, now: number | Date, tz = "UTC"): { from: string; to: string } {
  const t = +now, prev = prevBounds(from, to, tz);
  if (!hasHours(from, to)) {
    const n = daysDiff(from, to) + 1;
    const elapsed = Math.min(n, Math.max(1, daysDiff(from, localDay(t, tz)) + 1));
    return { from: prev.from, to: addDays(prev.from, elapsed - 1) };
  }
  const start = boundStart(from), len = boundEnd(to) - start;
  const elapsed = Math.min(len, Math.max(H, Math.ceil((t - start) / H) * H));
  return { from: prev.from, to: hourIso(boundStart(prev.from) + elapsed) };
}

export function chooseBy(requested: string | undefined, from: string, to: string, tz = "UTC"): { by: "hour" | "day"; note: string | null } {
  const span = spanHours(from, to, tz);
  const wantsHour = requested === "hour" || (requested !== "day" && span <= 48);
  if (!wantsHour) return { by: "day", note: null };
  if (span > MAX_HOURLY_DAYS * 24) return { by: "day", note: `Hourly view covers up to ${MAX_HOURLY_DAYS} days; showing days.` };
  return { by: "hour", note: null };
}

/** Whole UTC dates for the provider's daily counts, including dates missing from its report.
 * Include at least half of the day's elapsed time, or today in a range running up to now. */
export function accountDates(from: string, to: string, now: number): string[] {
  const day = 24 * H, a = Date.parse(from), b = Math.min(Date.parse(to), now);
  const dates: string[] = [];
  if (a >= b) return dates;
  for (let start = Math.floor(a / day) * day; start < b; start += day) {
    const end = Math.min(start + day, now);
    const today = start + day > now && b === now;
    if (today || Math.min(end, b) - Math.max(start, a) >= (end - start) / 2) {
      dates.push(new Date(start).toISOString().slice(0, 10));
    }
  }
  return dates;
}

export function hoursBetween(from: string, to: string, tz = "UTC"): string[] {
  const out: string[] = [];
  for (let t = boundStart(from, tz), end = boundEnd(to, tz); t < end; t += H) out.push(`${hourIso(t)}:00:00Z`);
  return out;
}

type When = string | number | Date;
const fmt = (o: Intl.DateTimeFormatOptions, t: When, tz?: string) => new Intl.DateTimeFormat("en-US", { ...o, timeZone: tz }).format(new Date(t));
export const dayLabelLocal = (t: When, tz?: string) => `${fmt({ weekday: "short" }, t, tz)} ${fmt({ day: "numeric" }, t, tz)}`;
export const hourLabel = (t: When, tz?: string) => `${dayLabelLocal(t, tz)}, ${fmt({ hour: "numeric", hour12: true }, t, tz)}`;
export const clockLabel = (t: When, tz?: string) => fmt({ hour: "numeric", minute: "2-digit", hour12: true }, t, tz);

export type Bucket = { t: string; cost: number; tokens: number };
export function fillBuckets(start: number, now: number, stepMs: number, rows: { i: number; cost: number; tokens: number }[]): Bucket[] {
  const n = Math.max(0, Math.floor((now - start) / stepMs) + 1);
  const out: Bucket[] = Array.from({ length: n }, (_, i) => ({ t: new Date(start + i * stepMs).toISOString(), cost: 0, tokens: 0 }));
  for (const r of rows) {
    const b = out[r.i];
    if (b) { b.cost += r.cost; b.tokens += r.tokens; }
  }
  return out;
}
