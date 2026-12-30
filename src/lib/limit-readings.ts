import { rangeIso, spanHours } from "./buckets";
import type { DashboardResponse, LimitReading } from "./dashboard-types";
import { query } from "./db";
import type { Viewer } from "./scope";
import { daysDiff } from "./tz";

type Range = DashboardResponse["range"];

/** Calendar weeks may have 167 or 169 hours. Provider windows have explicit hour bounds. */
export function fitsLimitChart({ from, to, tz }: Range) {
  return from.length === 10 && to.length === 10
    ? daysDiff(from, to) < 7
    : spanHours(from, to, tz) <= 168;
}

/** One authorized account's quota is independent of the message filters.
 * Keep the last actual observation and the peak, even if a reset separates them.
 * No identifying columns or current reading carried back into an earlier bucket. */
export async function loadLimitReadings(account: string, range: Range, viewer: Viewer | null, now: Date) {
  if (viewer && !viewer.accounts.includes(account)) return [];
  if (!fitsLimitChart(range)) return null;
  const [start, end] = rangeIso(range.from, range.to, range.tz);
  const hour = range.by === "hour";
  const format = hour ? 'YYYY-MM-DD"T"HH24:00:00"Z"' : "YYYY-MM-DD";
  return query<LimitReading>(
    `with readings as (
       select to_char(captured_at at time zone $5::text, '${format}') t,
              window_name, used_pct, captured_at, resets_at
       from limit_snapshots where account = $1 and captured_at >= $2::timestamptz
         and captured_at < $3::timestamptz and captured_at <= $4::timestamptz
     )
     select distinct on (window_name, t) t, window_name as name, used_pct as used,
       max(used_pct) over (partition by window_name, t) as peak,
       to_char(captured_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "capturedAt",
       to_char(resets_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "resetsAt"
     from readings order by window_name, t, captured_at desc, used_pct desc, resets_at desc`,
    [account, start, end, now.toISOString(), hour ? "UTC" : range.tz],
  );
}
