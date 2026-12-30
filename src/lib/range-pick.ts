// Two-click range picker state and its labels (v4 HelperBranches2). Pure.
import { boundEnd, boundStart, spanHours } from "./buckets";
import { tzOffset, addDays } from "./tz";

export type Pick = { start: string | null; end: string | null; next: "start" | "end" };
const H = 3_600_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A bound as a local day and hour; a `to` at local midnight shows as 24:00 of the day before. */
export function localParts(v: string, isTo: boolean, tz = "UTC"): { day: string; hour: number } {
  if (v.length <= 10) return { day: v, hour: isTo ? 24 : 0 };
  const t = Date.parse(`${v}:00:00Z`), local = new Date(t + tzOffset(t, tz));
  const day = local.toISOString().slice(0, 10), hour = local.getUTCHours();
  return isTo && hour === 0 ? { day: addDays(day, -1), hour: 24 } : { day, hour };
}
export function pickFrom(range: { from: string; to: string }, tz = "UTC") {
  const a = localParts(range.from, false, tz), b = localParts(range.to, true, tz);
  // shortcut: pickFrom returns the pick plus both hours, the frame does not name its shape; the picker screen settles it
  return { pick: { start: a.day, end: b.day, next: "start" } as Pick, startHour: a.hour, endHour: b.hour };
}

/** Local wall hour on a day as a UTC hour string; offset is taken twice so DST days land right. */
export function localHourToUtc(day: string, hour: number, tz = "UTC"): string {
  const t0 = Date.parse(`${day}T00:00:00Z`) + hour * H;
  const t1 = t0 - tzOffset(t0, tz);
  return new Date(t0 - tzOffset(t1, tz)).toISOString().slice(0, 13);
}

export function clickDay(pick: Pick, day: string): Pick {
  if (pick.next !== "end" || pick.start === null) return { start: day, end: null, next: "end" };
  return day < pick.start ? { start: day, end: pick.start, next: "start" } : { start: pick.start, end: day, next: "start" };
}

export function toRange(pick: Pick, startHour: number, endHour: number, tz = "UTC"): { from: string; to: string } | null {
  if (!pick.start || !pick.end) return null;
  const from = startHour === 0 ? pick.start : localHourToUtc(pick.start, startHour, tz);
  const to = endHour === 24 ? pick.end : localHourToUtc(pick.end, endHour, tz);
  return boundStart(from, tz) < boundEnd(to, tz) ? { from, to } : null;
}

export function zoneAbbr(tz: string, t: number): string {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(t).find((x) => x.type === "timeZoneName");
  return p?.value ?? tz;
}
export function boundLabel(v: string, isTo: boolean, tz = "UTC"): string {
  const { day, hour } = localParts(v, isTo, tz);
  return `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))} ${String(hour).padStart(2, "0")}:00`;
}
export const rangeZone = (range: { from: string; to: string }, tz = "UTC") => zoneAbbr(tz, boundEnd(range.to, tz) - 1);

export function summarize(range: { from: string; to: string }, tz = "UTC"): string {
  const a = zoneAbbr(tz, boundStart(range.from, tz)), b = rangeZone(range, tz);
  return `${boundLabel(range.from, false, tz)}${a === b ? "" : ` ${a}`} → ${boundLabel(range.to, true, tz)} ${b} · ${spanHours(range.from, range.to, tz)} h`;
}

/** Day bounds are already local calendar dates. Hour bounds are UTC and the end is exclusive. */
export function rangeCaption(r: { from: string; to: string; tz: string }): string {
  const { from, to, tz } = r;
  const a = zoneAbbr(tz, boundStart(from, tz)), b = rangeZone(r, tz);
  if (from.length > 10 || to.length > 10) {
    return `${boundLabel(from, false, tz)}${a === b ? "" : " " + a} – ${boundLabel(to, true, tz)} · ${b}`;
  }
  const day = (s: string) => `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8))}`;
  const start = from.slice(0, 4) === to.slice(0, 4) ? day(from) : `${day(from)}, ${from.slice(0, 4)}`;
  const end = from.slice(0, 7) === to.slice(0, 7) ? Number(to.slice(8)) : day(to);
  return `${start}${from === to ? "" : " – " + end}, ${to.slice(0, 4)} · ${a === b ? b : tz}`;
}
