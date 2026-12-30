// The Quality card's data: PRs, task sessions, corrections and PR cost slices read in a few bounded queries (v4 HelperBranches11 loadQuality).
import { acctCond } from "./account-sql";
import { accountLabel } from "./accounts-shared";
import { isClaudeAccount } from "./tools";
import { listAccounts } from "./accounts";
import { query } from "./db";
import { BadRequest } from "./errors";
import { coverageOf, type CoverageRow } from "./honest";
import {
  COST_LOOKBACK_MS, HOURLY_RECENT_DAYS, boundsMs, buildQuality, prCostMap, prKey, recentWeeks, weekOf, type CorrectionRow, type PrOutcome, type QualityPeriod,
} from "./pr-outcomes";
import { masks, ownSql, type Viewer } from "./scope";
import { sessionRows } from "./session-rows";
import type { TaskSession } from "./tasks";

const DAY = 86_400_000;
const ROOT = "split_part(regexp_replace(m.session_id, '^mr:', ''), '/', 1)";
const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
type Range = { from: string; to: string; tz?: string };

/** Hour buckets for spend newer than the cut ($cut), else the start of the local day in $tz; as UTC ISO text. */
export const bucketSql = (col: string, tz: string, cut: string) =>
  `(case when ${col} >= ${cut}::timestamptz then to_char(date_trunc('hour', ${col} at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:00:00.000"Z"')
     else to_char((date_trunc('day', ${col} at time zone ${tz}) at time zone ${tz}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"') end)`;

function checkTz(tz: string): string {
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { throw new BadRequest("invalid tz"); }
  return tz;
}

export async function loadQuality(account: string | null | undefined, v: Viewer | null, now: Date, range?: Range | null, cutNow: Date = now) {
  const tz = checkTz(range?.tz ?? "UTC");
  const weekStart = Date.parse(`${recentWeeks(now)[0]}T00:00:00Z`);
  let a = 0, b = 0, prevStart = Infinity;
  if (range) { [a, b] = boundsMs(range); prevStart = a - (b - a); }
  const lo = Math.min(weekStart, prevStart), hi = Math.max(now.getTime(), range ? b : 0);
  const prSince = new Date(lo).toISOString();
  const cut = new Date(cutNow.getTime() - HOURLY_RECENT_DAYS * DAY).toISOString();
  const acct = acctCond(account, "m.account", 4);
  // wire (golden): an own-mode viewer's rows are their own person's only, in every query
  const base = [prSince, new Date(hi).toISOString(), cut, ...acct.args];
  const args = masks(v) ? [...base, v.id] : base;
  const mine = masks(v) ? ` and m.person = $${args.length}` : "";
  const scoped = `m.ts >= $1::timestamptz and m.ts < $2::timestamptz and ${acct.sql}${ownSql(v)}${mine}`;
  const bucket = bucketSql("m.ts", `'${tz.replace(/'/g, "")}'`, "$3");
  const sBucket = bucketSql("s.first_ts", `'${tz.replace(/'/g, "")}'`, "$3");
  const other = !isClaudeAccount(account);
  const kind = other ? `m.account = '${account}'` : acctCond("all", "m.account", 0).sql;
  const [allPrs, sessions, corr, slices, [cov], accts] = await Promise.all([
    query<PrOutcome & { updated_at: string }>(
      `select repo, number, title, branch, ${iso("created_at")} created_at, ${iso("merged_at")} merged_at, ${iso("closed_at")} closed_at, files, first_ci_pass, reverted,
         follow_up_fix, review_comments, fixed_by, reverted_by, closes, ${iso("updated_at")} updated_at
       from pr_outcomes where coalesce(merged_at, closed_at, created_at) >= $1::timestamptz order by coalesce(merged_at, closed_at, created_at) desc limit 3000`, [prSince]),
    sessionRows(scoped, args, bucket),
    query<{ bucket: string; sessions: number; corrections: number }>(
      `select ${sBucket} bucket, count(*)::int sessions, coalesce(sum(s.corrections),0)::int corrections from sessions s
       where s.first_ts >= $1::timestamptz and s.first_ts < $2::timestamptz and not s.is_subagent
         and exists (select 1 from messages m where m.pc = s.pc and ${ROOT} = s.session_id and ${acct.sql}${ownSql(v)}${mine})
       group by 1`, args),
    // PR cost slices span every account of the same kind (Claude's, or the picked Codex one) the viewer may see and start 30 days earlier, so a PR's earlier spend counts.
    sessionRows(`${kind} and m.ts >= $1::timestamptz - interval '${COST_LOOKBACK_MS / DAY} days'${ownSql(v)}${masks(v) ? " and m.person = $3" : ""}`, masks(v) ? [prSince, cut, v.id] : [prSince, cut], bucketSql("m.ts", `'${tz.replace(/'/g, "")}'`, "$2")),
    query<{ run_id: string; planned: string[]; ok: string[]; failed: { repo: string; reason?: string }[]; finished: boolean; updated_at: string }>(
      `select run_id, planned, ok, failed, finished, ${iso("scanned_at")} updated_at from pr_scan_coverage where id = 1`).catch(() => []),
    listAccounts(v),
  ]);
  const within = (bucketIso: string, x: number, y: number) => { const t = Date.parse(bucketIso); return t >= x && t < y; };
  const byWeek = new Map<string, TaskSession[]>();
  const cur: TaskSession[] = [], prev: TaskSession[] = [];
  for (const [k, list] of sessions) {
    const w = weekOf(k);
    byWeek.set(w, [...(byWeek.get(w) ?? []), ...list]);
    if (range && within(k, a, b)) cur.push(...list);
    if (range && within(k, prevStart, a)) prev.push(...list);
  }
  // shortcut: a day bucket sits in the week of its UTC instant, so a local Monday east of UTC lands in the earlier week; golden settles it.
  const weekRows = new Map<string, CorrectionRow>();
  const sum = (x: number, y: number): CorrectionRow => corr.filter((r) => within(r.bucket, x, y)).reduce((t, r) => ({ corrections: t.corrections + r.corrections, sessions: t.sessions + r.sessions }), { corrections: 0, sessions: 0 });
  for (const r of corr) { const w = weekOf(r.bucket); const c = weekRows.get(w) ?? { week: w, corrections: 0, sessions: 0 }; c.corrections += r.corrections; c.sessions += r.sessions; weekRows.set(w, c); }
  const period: QualityPeriod | null = range ? { range, cur: { sessions: cur, corrections: sum(a, b) }, prev: { sessions: prev, corrections: sum(prevStart, a) } } : null;
  const costSlices = [...slices.values()].flat();
  // The PR scan does not know which tool made a PR: a Codex account only answers for the PRs its own spend is linked to.
  const linked = other ? prCostMap(costSlices, allPrs) : null;
  const prs = linked ? allPrs.filter((p) => (linked.get(prKey(p)) ?? 0) > 0) : allPrs;
  const scannedAt = allPrs.reduce<string | null>((m, p) => (m === null || p.updated_at > m ? p.updated_at : m), null);
  const payload = buildQuality(prs, byWeek, now, scannedAt, [...weekRows.values()], period, costSlices);
  // wire (golden): planned is a count, ok the repo list, and the viewer's account labels ride along
  const c = cov ? coverageOf(cov as CoverageRow) : null;
  const coverage = c && { scanned_at: c.updated_at, finished: c.finished, planned: c.planned, ok: (cov as CoverageRow).ok, failed: c.failed, cut: c.cut, accounts: accts.map(accountLabel), partial: c.partial };
  const { weeks, deltas, prs: rows, reworked, scanned_at, corrections, totals, compare_label, follow_up, cur: now0, prev: before } = payload;
  return { weeks, deltas, prs: rows, reworked, scanned_at, coverage, corrections, totals, compare_label, follow_up, cur: now0, prev: before };
}
