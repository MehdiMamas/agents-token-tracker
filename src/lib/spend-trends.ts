// Eight weeks of spend quality: cost per token, cache hits, Opus share, context size, waste, limit per PR (v4 SpecAlg5). Pure; loadSpendTrends (SQL) is the data slice's.
import { query } from "./db";
import { acctCond } from "./account-sql";
import { isClaudeAccount } from "./tools";
import { type PrOutcome, delta, prOfSession, ratio, recentWeeks, weekOf } from "./pr-outcomes";
import { ownSql, type Viewer } from "./scope";
import { sessionRows } from "./session-rows";
import { type TaskSession, foldTasks } from "./tasks";

// shortcut: keys, labels and hints are my own wording (frames name only cache_hit and opus_share direction), golden settles the text.
export const TREND_METRICS = {
  usd_per_mtok: { label: "Cost per million tokens", hint: "Lower is cheaper per token.", lowerIsBetter: true, unit: "usd" },
  cache_hit: { label: "Cache hit", hint: "Share of prompt tokens read from cache.", lowerIsBetter: false, unit: "pct" },
  opus_share: { label: "Opus share", hint: "Share of cost that would be Opus-priced.", lowerIsBetter: true, unit: "pct" },
  avg_context: { label: "Average context", hint: "Prompt tokens per call.", lowerIsBetter: true, unit: "tokens" },
  limit_per_pr: { label: "Limit per merged PR", hint: "Weekly limit percent used per merged PR.", lowerIsBetter: true, unit: "pct" },
  waste: { label: "Waste", hint: "Cost of work that did not reach a PR, retries and stalls.", lowerIsBetter: true, unit: "usd" },
} as const;

export type UsageRow = { week: string; calls: number; input: number; output: number; cache_read: number; cache_write: number; cost: number; opus_cost: number };
type CostSession = Pick<TaskSession, "branch" | "first_prompt" | "project"> & { cost: number } & Partial<TaskSession>;

/** The week holding the middle of the limit window that resets at resetsAt. */
export const limitWeekOf = (resetsAt: string | number) => weekOf(Date.parse(String(resetsAt)) - 3.5 * 86_400_000);

export function wasteOf(sessions: CostSession[], prs: PrOutcome[]): number {
  let waste = 0;
  const linked: TaskSession[] = [];
  for (const s of sessions) {
    if (prOfSession(s, prs)) linked.push(s as TaskSession);
    else waste += s.cost;
  }
  // shortcut: stalled sessions come from the 8 listed per task, so a task with more roots may under-count; golden settles it.
  for (const t of foldTasks(linked, Infinity).tasks) {
    waste += t.wasted_usd;
    for (const s of t.sessions_list) if (s.flags.includes("stalled") && !s.flags.includes("retry") && !s.flags.includes("duplicate")) waste += s.cost_usd;
  }
  return waste;
}

export function buildTrends(usage: UsageRow[], sessionsByWeek: Map<string, CostSession[]>, prs: PrOutcome[], limitByWeek: Map<string, number>, now: number | Date) {
  const mergedBy = new Map<string, number>();
  for (const p of prs) if (p.merged_at) mergedBy.set(weekOf(p.merged_at), (mergedBy.get(weekOf(p.merged_at)) ?? 0) + 1);
  const weeks = recentWeeks(now).map((week) => {
    const u = usage.find((x) => x.week === week);
    const cost = u?.cost ?? 0, calls = u?.calls ?? 0;
    const read = (u?.input ?? 0) + (u?.cache_read ?? 0) + (u?.cache_write ?? 0), tokens = read + (u?.output ?? 0);
    const merged = mergedBy.get(week) ?? 0, limit = limitByWeek.get(week) ?? null;
    const waste_usd = cost > 0 ? wasteOf(sessionsByWeek.get(week) ?? [], prs) : 0;
    return {
      week, cost_usd: cost, tokens, usd_per_mtok: tokens > 0 ? (cost / tokens) * 1e6 : null, calls, cache_hit: ratio(u?.cache_read ?? 0, read), opus_share: ratio(u?.opus_cost ?? 0, cost),
      waste_usd, waste_share: ratio(waste_usd, cost), avg_context: ratio(read, calls), merged, limit_pct: limit, limit_per_pr: limit !== null && merged > 0 ? limit / merged : null,
    };
  });
  const [prev, cur] = weeks.slice(-2);
  const d = (k: "cache_hit" | "opus_share" | "avg_context" | "limit_per_pr") => delta(cur[k], prev[k], k === "cache_hit" ? TREND_METRICS.cache_hit.lowerIsBetter : k === "opus_share" ? TREND_METRICS.opus_share.lowerIsBetter : true);
  return {
    weeks,
    deltas: { cache_hit: d("cache_hit"), opus_share: d("opus_share"), waste: delta(cur.cost_usd > 0 ? cur.waste_usd : null, prev.cost_usd > 0 ? prev.waste_usd : null, true), avg_context: d("avg_context"), limit_per_pr: d("limit_per_pr") },
    active_weeks: weeks.filter((w) => w.cost_usd > 0).length,
  };
}

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const day = (col: string) => `to_char(date_trunc('week', ${col} at time zone 'UTC'), 'YYYY-MM-DD')`;

/** Eight weeks of usage, task sessions, PRs and weekly limit use for one account spec, in four parallel queries. */
export async function loadSpendTrends(account: string | null | undefined, v: Viewer | null, now: Date) {
  const since = `${recentWeeks(now)[0]}T00:00:00Z`;
  const acct = acctCond(account, "m.account", 2);
  const where = `m.ts >= $1::timestamptz and ${acct.sql}${ownSql(v)}`;
  const args = [since, ...acct.args];
  const lim = acctCond(account, "account", 2); // shortcut: limit readings follow the account spec but not the viewer's scope, golden settles it
  const [usage, sessions, prs, limits] = await Promise.all([
    query<UsageRow>(
      `select ${day("m.ts")} week, count(*)::float8 calls, coalesce(sum(m.input_tokens),0)::float8 input, coalesce(sum(m.output_tokens),0)::float8 output,
         coalesce(sum(m.cache_read_tokens),0)::float8 cache_read, coalesce(sum(m.cache_write_tokens),0)::float8 cache_write,
         coalesce(sum(m.cost_usd),0)::float8 cost, coalesce(sum(m.cost_usd) filter (where m.model_tier = 'opus'),0)::float8 opus_cost
       from messages m where ${where} group by 1`, args),
    sessionRows(`${where} and m.pc not like 'ci:%'`, args, day("m.ts")), // CI runs are not sessions that could miss a PR
    query<PrOutcome>(
      `select repo, number, title, branch, ${iso("created_at")} created_at, ${iso("merged_at")} merged_at, ${iso("closed_at")} closed_at, files, first_ci_pass, reverted, follow_up_fix, review_comments, fixed_by, reverted_by, closes
       from pr_outcomes where coalesce(merged_at, closed_at, created_at) >= $1::timestamptz order by coalesce(merged_at, closed_at, created_at) desc limit 2000`, [since]),
    query<{ account: string | null; resets_at: string; used_pct: number }>(
      `select distinct on (account, resets_at) account, ${iso("resets_at")} resets_at, used_pct::float8 used_pct from limit_snapshots
       where window_name = 'seven_day' and resets_at >= $1::timestamptz and ${lim.sql} order by account, resets_at, captured_at desc`, [since, ...lim.args]),
  ]);
  const limitByWeek = new Map<string, number>();
  for (const l of limits) { const w = limitWeekOf(l.resets_at); limitByWeek.set(w, (limitByWeek.get(w) ?? 0) + l.used_pct); }
  // A Codex account only answers for the PRs its own sessions are linked to.
  const linked = !isClaudeAccount(account) ? new Set([...sessions.values()].flat().map((s) => prOfSession(s, prs))) : null;
  return buildTrends(usage, sessions, linked ? prs.filter((p) => linked.has(p)) : prs, limitByWeek, now);
}
