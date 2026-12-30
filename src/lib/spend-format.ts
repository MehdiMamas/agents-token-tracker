// Small formatters the Spend cards share (v4 ScreenSpend): "Nov 23 12:27", "24m" / "39h 05m", "Nov 26, 9:13 PM".
const part = (ps: Intl.DateTimeFormatPart[], t: string) => ps.find((p) => p.type === t)?.value ?? "";
export function stamp(iso: string, tz: string): string {
  const ps = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).formatToParts(new Date(iso));
  return `${part(ps, "month")} ${part(ps, "day")} ${part(ps, "hour")}:${part(ps, "minute")}`;
}
export const stampLong = (iso: string, tz: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz }).format(new Date(iso));
export function duration(from: string | null, to: string | null): string {
  if (!from || !to) return "-";
  const ms = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1000 && ms > 0) return "<1s";
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
