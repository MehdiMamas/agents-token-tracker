import { CODEX_NOT_RECORDED } from "./accounts-shared";
import type { DashboardResponse, FilterState } from "./dashboard-types";
import { query } from "./db";
import { hasFilters } from "./filters";
import { modelKey } from "./model-names";
import { priceFor } from "./pricing";
import type { Viewer } from "./scope";
import { loadAccountDays } from "./tool-logs";
import { CODEX, toolOf } from "./tools";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
type Sample = { at: number; model: string; tokens: number; cost: number };

// One grouped read for all gaps. The (account, ts) index also gives the closest
// priced day beyond each edge. More distant days could never win a fallback.
async function samples(account: string, first: string, last: string): Promise<Sample[]> {
  const priced = "account = $1 and cost_usd > 0 and model is not null";
  const rows = await query<{ day: string; model: string; tokens: number; cost: number }>(
    `with neighbors as (
       (select date_trunc('day', ts, 'UTC') as start_at from messages
        where ${priced} and ts < $2::timestamptz order by ts desc limit 1)
       union all
       (select date_trunc('day', ts, 'UTC') as start_at from messages
        where ${priced} and ts >= $3::timestamptz order by ts limit 1)
     ), spans as (
       select $2::timestamptz as lo, $3::timestamptz as hi
       union all select start_at, start_at + interval '24 hours' from neighbors
     )
     select to_char(ts at time zone 'UTC', 'YYYY-MM-DD') as day, model,
       sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens)::float8 as tokens,
       sum(cost_usd)::float8 as cost
     from spans join messages on ts >= lo and ts < hi
     where ${priced} group by 1, 2`,
    [account, new Date(Date.parse(first) - WEEK).toISOString(), new Date(Date.parse(last) + WEEK + DAY).toISOString()]);
  return rows.filter((r) => r.tokens > 0 && priceFor(r.model))
    .map((r) => ({ at: Date.parse(r.day), model: modelKey(r.model), tokens: r.tokens, cost: r.cost }));
}

function estimate(day: string, outside: number, rows: Sample[]) {
  if (!rows.length) return null;
  const at = Date.parse(day);
  // When nothing is close, include every priced answer on the nearest day (both days on a tie).
  const radius = rows.reduce((min, r) => Math.min(min, Math.abs(r.at - at)), Infinity);
  const models = new Map<string, number>();
  let tokens = 0, cost = 0;
  for (const r of rows) {
    if (Math.abs(r.at - at) > Math.max(WEEK, radius)) continue;
    tokens += r.tokens;
    cost += r.cost;
    models.set(r.model, (models.get(r.model) ?? 0) + r.tokens);
  }
  const [first, second] = [...models].sort((a, b) => b[1] - a[1]);
  const likelyModel = second?.[1] === first[1] ? null : first[0];
  return { usd: outside * (cost / tokens), likelyModel, weak: radius > WEEK };
}

/** Only the resolved dashboard account gets these estimates. Plans and exports keep their original inputs. */
export async function dashboardAccountDays(
  account: string, from: string, to: string, now: Date, viewer: Viewer | null, filters: FilterState,
): Promise<DashboardResponse["accountDays"]> {
  if (viewer && !viewer.accounts.includes(account)) return;
  const report = await loadAccountDays(account, from, to, now);
  if (toolOf(account) !== CODEX || account === CODEX_NOT_RECORDED || hasFilters(filters)) return report;
  const gaps = report.days.filter((d) => d.tokens > d.logged);
  if (!gaps.length) return report;
  const rows = await samples(account, gaps[0].day, gaps[gaps.length - 1].day);
  return { ...report, days: report.days.map((d) => d.tokens <= d.logged ? d :
    { ...d, estimate: estimate(d.day, d.tokens - d.logged, rows) }) };
}
