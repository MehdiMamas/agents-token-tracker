// Marks for buckets that have not happened yet, so a chart can show a gap instead of zeros (v4 HelperBranches1).
import { zonedMidnight, addDays } from "./tz";

const H = 3_600_000;
/** A 10-character bucket is a day, anything else an ISO hour instant. */
export const bucketStart = (t: string, tz = "UTC") => (t.length === 10 ? zonedMidnight(t, tz) : Date.parse(t));
export const bucketLength = (t: string, tz = "UTC") => (t.length === 10 ? zonedMidnight(addDays(t, 1), tz) - zonedMidnight(t, tz) : H);
export const isFutureBucket = (t: string, now: number, tz = "UTC") => bucketStart(t, tz) > now;

export function timeLeftLabel(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24;
  if (d >= 1) return `${d} d ${h} h left`;
  if (mins >= 60) return `${Math.floor(mins / 60)} h ${mins % 60} m left`;
  return `${mins} m left`;
}

export function futureMarks(ts: string[], now: number, tz = "UTC") {
  const first = ts.findIndex((t) => isFutureBucket(t, now, tz));
  if (first <= 0) return null;
  const last = ts[ts.length - 1];
  return { nowT: ts[first - 1], firstFutureT: ts[first], lastT: last, label: timeLeftLabel(bucketStart(last, tz) + bucketLength(last, tz) - now) };
}

/** Future rows get null (a chart gap, not 0) for the given keys; other rows are returned as the same object. */
export function nullFuture<T extends { t: string }>(rows: T[], keys: (keyof T)[], now: number, tz = "UTC"): T[] {
  return rows.map((r) => (isFutureBucket(r.t, now, tz) ? ({ ...r, ...Object.fromEntries(keys.map((k) => [k, null])) } as T) : r));
}
