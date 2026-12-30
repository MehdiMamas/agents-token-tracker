// Root-session rows per time bucket, shared by the spend trends and the quality scorecard (v4 SpecAlg5, SpecAlg6).
import { query } from "./db";
import { foldSql, type TaskSession } from "./tasks";

const ROOT = "split_part(regexp_replace(m.session_id, '^mr:', ''), '/', 1)";
export const SESSION_ROW_CAP = 20_000;
const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * One query: spend per bucket, root session, branch and tier for messages aliased m that match `where`; the root session's prompt, issue and kind
 * come from `sessions`. `bucket` is a SQL text expression over m. Returns the folded sessions of each bucket.
 */
export async function sessionRows(where: string, args: unknown[], bucket: string): Promise<Map<string, TaskSession[]>> {
  const rows = await query<Record<string, unknown>>(
    // aggregate the messages first (narrow rows), then join the one sessions row per root: the join no longer multiplies the hash input
    `with h as (
       select ${bucket} bucket, m.pc, m.session_id sid, m.branch, coalesce(m.model_tier, 'other') tier, max(m.person) person, max(m.project) project,
         min(m.ts) first_ts, max(m.ts) last_ts, sum(m.cost_usd) cost, count(*) filter (where m.message_id not like '%:advisor:%') calls
       from messages m where ${where} group by 1, 2, 3, 4, 5),
     g as (
       select bucket, pc, ${ROOT.replace(/m\.session_id/g, 'sid')} root, max(person) person, max(project) project, branch, min(first_ts) first_ts, max(last_ts) last_ts, tier, sum(cost)::float8 tier_cost,
         sum(calls)::int calls, count(*) filter (where sid like '%/%')::int subagents
       from h group by bucket, pc, 3, branch, tier limit ${SESSION_ROW_CAP})
     select g.bucket, g.pc, g.root session_id, g.person, g.project, g.branch, s.first_prompt, s.issue, s.agent_kind,
       ${iso("g.first_ts")} first_ts, ${iso("g.last_ts")} last_ts, g.tier, g.tier_cost, g.calls, g.subagents
     from g left join sessions s on s.pc = g.pc and s.session_id = g.root`, args);
  const byBucket = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) (byBucket.get(String(r.bucket)) ?? byBucket.set(String(r.bucket), []).get(String(r.bucket))!).push(r);
  return new Map([...byBucket].map(([b, rs]) => [b, foldSql(rs as unknown as Parameters<typeof foldSql>[0])]));
}
