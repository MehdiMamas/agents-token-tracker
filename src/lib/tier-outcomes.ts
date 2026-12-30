import { acctCond } from "./account-sql";
import { query } from "./db";
import { ownSql, type Viewer } from "./scope";
// Per-tier outcome rows folded into two comparable periods (v4 SpecAlg). The SQL loaders are at the end.
export type TierName = "haiku" | "sonnet" | "opus";
export const TIER_ORDER: TierName[] = ["haiku", "sonnet", "opus"];

export function tierOfModel(model: string | null | undefined): TierName | null {
  const m = (model ?? "").toLowerCase();
  return TIER_ORDER.find((t) => m.includes(t)) ?? null;
}

export type OutcomeRow = {
  part: "tier" | "rule"; key: string | null; jobs: number | string; escalated?: number | string; to_opus?: number | string;
  costed?: number | string; cost?: number | string | null; succeeded?: number | string; with_outcome?: number | string; avg_tools?: number | string | null;
};
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

/** this_week = [now-7d, now), last_week = [now-14d, now-7d). */
export function outcomeWindows(now: number | Date) {
  const t = +now, w = 7 * 86_400_000;
  return { this_week: { from: new Date(t - w).toISOString(), to: new Date(t).toISOString() }, last_week: { from: new Date(t - 2 * w).toISOString(), to: new Date(t - w).toISOString() } };
}

export function buildPeriod(from: string, to: string, rows: OutcomeRow[]) {
  const tiers = TIER_ORDER.map((tier) => {
    const r = rows.find((x) => x.part === "tier" && x.key === tier);
    const jobs = num(r?.jobs), escalated = num(r?.escalated), costed = num(r?.costed);
    return {
      tier, jobs, escalated, escalation_rate: pct(escalated, jobs), opus_share: pct(num(r?.to_opus), escalated), costed_jobs: costed,
      cost_usd: r?.cost != null && costed > 0 ? Math.round(Number(r.cost) * 100) / 100 : null,
      success_rate: pct(num(r?.succeeded), num(r?.with_outcome)),
      avg_tool_calls: r?.avg_tools == null ? null : Math.round(Number(r.avg_tools) * 10) / 10,
      rework_rate: null, first_try_ci: null,
    };
  });
  const top_rules = rows.filter((r) => r.part === "rule" && r.key).map((r) => ({ rule: String(r.key), count: num(r.jobs) }))
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule)).slice(0, 5);
  return { from, to, tiers, top_rules };
}

// ---- loaders (v4 HelperBranches10): one statement per window; jobs, outcome lines and escalations are matched in SQL
const TIER_SQL = (c: string) => `case when lower(${c}) like '%haiku%' then 'haiku' when lower(${c}) like '%sonnet%' then 'sonnet' when lower(${c}) like '%opus%' then 'opus' end`;

export function outcomesSql(acct: string, scope: string): string {
  return `with ev as (select r.* from router_events r where r.ts >= $1::timestamptz and r.ts < $2::timestamptz and ${acct}${scope}),
  jobs as (
    select distinct on (pc, jk) pc, job_id, child_agent_id, child_session, session_id, turn, ${TIER_SQL("model")} tier
    from (select ev.*, coalesce(job_id, pc || '|' || session_id || '|' || turn) jk from ev where kind in ('worker', 'agent')) j order by pc, jk, ts desc),
  outs as (
    select distinct on (pc, ok) pc, job_id, child_agent_id, coalesce(end_state, state) st, tool_calls
    from (select ev.*, coalesce(child_agent_id, job_id) ok from ev where kind = 'outcome' and coalesce(child_agent_id, job_id) is not null) o order by pc, ok, ts desc),
  j as (
    select jobs.tier, o.st, o.tool_calls, e.n esc_n, e.to_opus, c.cost, c.link
    from jobs
    left join lateral (select o.st, o.tool_calls from outs o where o.pc = jobs.pc and (o.job_id = jobs.job_id or (jobs.child_agent_id is not null and o.child_agent_id = jobs.child_agent_id)) limit 1) o on true
    left join lateral (select count(*) n, coalesce(bool_or(x.esc_to ilike '%opus%'), false) to_opus from ev x
                       where x.kind = 'escalation' and x.pc = jobs.pc and ((x.job_id is not null and x.job_id = jobs.job_id) or (x.session_id = jobs.session_id and (x.turn = 0 or x.turn = jobs.turn)))) e on true
    left join lateral (select l.link, sum(m.cost_usd) cost from (select case when jobs.child_agent_id is not null then jobs.session_id || '/' || jobs.child_agent_id else jobs.child_session end link) l
                       join messages m on m.pc = jobs.pc and m.session_id = l.link and m.ts >= $1::timestamptz and m.ts < $2::timestamptz + interval '1 day' where l.link is not null group by l.link) c on true
    where jobs.tier is not null)
  select 'tier' part, tier "key", count(*)::int jobs, count(*) filter (where esc_n > 0)::int escalated, count(*) filter (where esc_n > 0 and to_opus)::int to_opus,
    count(*) filter (where link is not null)::int costed, sum(cost)::float8 cost, count(*) filter (where st is not null)::int with_outcome,
    count(*) filter (where st in ('done', 'finished'))::int succeeded, avg(tool_calls)::float8 avg_tools from j group by tier
  union all
  (select 'rule', esc_rule, count(*)::int, null, null, null, null, null, null, null from ev where kind = 'escalation' and esc_rule is not null group by esc_rule order by 3 desc, 2 limit 5)`;
}

export async function loadPeriod(account: string | null | undefined, scope: Viewer | null, from: string, to: string) {
  const acct = acctCond(account, "r.account", 3);
  return buildPeriod(from, to, await query<OutcomeRow>(outcomesSql(acct.sql, ownSql(scope, "r")), [from, to, ...acct.args]));
}

export async function loadTierOutcomes(account: string | null | undefined, scope: Viewer | null, now: number | Date = Date.now()) {
  const w = outcomeWindows(now);
  const [this_week, last_week] = await Promise.all([loadPeriod(account, scope, w.this_week.from, w.this_week.to), loadPeriod(account, scope, w.last_week.from, w.last_week.to)]);
  return { this_week, last_week };
}
