// PR outcomes: status, weeks, session-to-PR matching and the quality numbers (v4 SpecAlg4, HelperBranches11). Pure; saveOutcomes and loadQuality are the data slice's.
import { boundEnd, boundStart } from "./buckets";
import { stripWorktree } from "./format";
import { type TaskSession, foldTasks, taskOf } from "./tasks";

export const PR_WINDOW_DAYS = 60;
export const WEEKS_SHOWN = 8;
export const PR_LIST_LIMIT = 40;
export const MAX_PRS = 3000;
export const MAX_FILES = 300;
export const REWORK_WINDOW_MS = 7 * 86_400_000;
export const COST_LOOKBACK_MS = 30 * 86_400_000;
export const HOURLY_RECENT_DAYS = 5;
const DAY = 86_400_000;

export type PrOutcome = {
  repo: string; number: number; title: string; branch: string | null; files: string[]; first_ci_pass: boolean | null; reverted: boolean; follow_up_fix: boolean;
  created_at: string | null; merged_at: string | null; closed_at: string | null; closes: number[]; review_comments: number | null; fixed_by?: number | null; reverted_by?: number | null;
};
export type PrStatus = "reverted" | "reworked" | "good" | "closed" | "open";

export function prStatus(p: Pick<PrOutcome, "merged_at" | "closed_at" | "reverted" | "follow_up_fix">): PrStatus {
  if (p.merged_at) return p.reverted ? "reverted" : p.follow_up_fix ? "reworked" : "good";
  return p.closed_at ? "closed" : "open";
}
export function hoursToMerge(p: Pick<PrOutcome, "created_at" | "merged_at">): number | null {
  if (!p.created_at || !p.merged_at) return null;
  const h = (Date.parse(p.merged_at) - Date.parse(p.created_at)) / 3_600_000;
  return h >= 0 ? h : null;
}
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
export const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

/** The UTC Monday of the week holding the timestamp. */
export function weekOf(ts: string | number): string {
  const d = new Date(ts);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10);
}
export function recentWeeks(now: number | Date, n = WEEKS_SHOWN): string[] {
  const t = +now;
  return Array.from({ length: n }, (_, i) => weekOf(t - (n - 1 - i) * 7 * DAY));
}

export const repoName = (r: string | null | undefined) => stripWorktree(r).split(/[\\/]/).pop()!.toLowerCase();
export const noBranch = (b: string | null | undefined) => !b || /^(HEAD|main|master|develop|dev)$/.test(b);

type Linkable = Pick<TaskSession, "branch" | "first_prompt" | "project"> & { issue?: string | null };
export function prOfSession(s: Linkable, prs: PrOutcome[]): PrOutcome | null {
  const task = taskOf(s);
  const repos = new Set([repoName(s.project), task ? repoName(task.repo) : ""]);
  if (!noBranch(s.branch)) {
    const hit = prs.find((p) => p.branch === s.branch && repos.has(repoName(p.repo)));
    if (hit) return hit;
  }
  if (!task) return null;
  const taskRepo = repoName(task.repo);
  if (task.kind === "pr") {
    const hit = prs.find((p) => p.number === task.number && repoName(p.repo) === taskRepo);
    if (hit) return hit;
  } else {
    for (let i = prs.length - 1; i >= 0; i--) if (prs[i].closes.includes(task.number) && repoName(prs[i].repo) === taskRepo) return prs[i];
  }
  return null;
}

export const prKey = (p: { repo: string; number: number }) => `${p.repo.toLowerCase()}#${p.number}`;
type Slice = Linkable & { cost: number; tokens?: number };
/** Cost and tokens per linked PR; slices that link to none are skipped. */
export function prWorkMap(slices: Slice[], prs: PrOutcome[]) {
  const out = new Map<string, { cost: number; tokens: number }>();
  for (const s of slices) {
    const p = prOfSession(s, prs);
    if (!p) continue;
    const w = out.get(prKey(p)) ?? { cost: 0, tokens: 0 };
    w.cost += s.cost; w.tokens += s.tokens ?? 0;
    out.set(prKey(p), w);
  }
  return out;
}
export const prCostMap = (slices: Slice[], prs: PrOutcome[]) => new Map([...prWorkMap(slices, prs)].map(([k, w]) => [k, w.cost]));

export function bucketMetrics(week: string, prs: PrOutcome[], inBucket: (mergedAt: string) => boolean, sessions: TaskSession[], prCost: Map<string, number>, now: number | Date) {
  const seen = new Set<string>();
  const merged = prs.filter((p) => p.merged_at && inBucket(p.merged_at) && !seen.has(prKey(p)) && seen.add(prKey(p)));
  const t = +now;
  let good = 0, reverted = 0, reworked = 0, pending = 0, ciKnown = 0, ciPass = 0, cost = 0;
  for (const p of merged) {
    const st = prStatus(p);
    if (st === "good") good++;
    if (p.reverted) reverted++;
    else if (p.follow_up_fix) reworked++;
    else if (t - Date.parse(p.merged_at!) < REWORK_WINDOW_MS) pending++;
    if (p.first_ci_pass !== null) { ciKnown++; if (p.first_ci_pass) ciPass++; }
    cost += prCost.get(prKey(p)) ?? 0;
  }
  const tasks = foldTasks(sessions, 0).totals.tasks;
  const escalations = foldTasks(sessions, Infinity).tasks.reduce((a, x) => a + x.escalations, 0);
  const review = merged.map((p) => p.review_comments).filter((n): n is number => typeof n === "number");
  return {
    week, merged: merged.length, good, reworked, reverted, rework_pending: pending, ci_known: ciKnown, ci_pass: ciPass, pr_cost_usd: cost,
    median_hours_to_merge: median(merged.map(hoursToMerge).filter((h): h is number => h !== null)), median_review_comments: median(review), tasks, escalations,
    first_try_ci: ratio(ciPass, ciKnown), rework_rate: ratio(reverted + reworked, merged.length), escalation_rate: ratio(escalations, tasks),
    cost_per_merged: ratio(cost, merged.length), cost_per_good: ratio(cost, good),
  };
}

export function weeklyMetrics(prs: PrOutcome[], sessionsByWeek: Map<string, TaskSession[]>, slices: Slice[], now: number | Date) {
  const prCost = prCostMap(slices, prs);
  const weeks = recentWeeks(now).map((w) => bucketMetrics(w, prs, (m) => weekOf(m) === w, sessionsByWeek.get(w) ?? [], prCost, now));
  return { weeks, prCost };
}

const UI_FILE = /\.(tsx|css)$|(^|\/)src\/components\/|(^|\/)src\/app\/(.*\/)?(page|layout|loading|error|not-found|template)\.(jsx?|ts)$/;
export const isUiPr = (files: string[]) => files.some((f) => UI_FILE.test(f));

export function followUpSplit(prs: PrOutcome[], now: number | Date) {
  const g = { ui: { settled: 0, fixed: 0, pending: 0 }, other: { settled: 0, fixed: 0, pending: 0 } };
  const seen = new Set<string>();
  for (const p of prs) {
    if (!p.merged_at || !p.files.length || seen.has(prKey(p))) continue;
    seen.add(prKey(p));
    const x = g[isUiPr(p.files) ? "ui" : "other"];
    if (!p.follow_up_fix && !p.reverted && +now - Date.parse(p.merged_at) < REWORK_WINDOW_MS) x.pending++;
    else { x.settled++; if (p.follow_up_fix) x.fixed++; }
  }
  return { ui: { ...g.ui, rate: ratio(g.ui.fixed, g.ui.settled) }, other: { ...g.other, rate: ratio(g.other.fixed, g.other.settled) } };
}

type Range = { from: string; to: string; tz?: string };

export const boundsMs = (r: Range): [number, number] => [boundStart(r.from, r.tz), boundEnd(r.to, r.tz)];
export function previousLabel(r: Range): string {
  const days = (boundEnd(r.to, r.tz) - boundStart(r.from, r.tz)) / DAY;
  return days < 2 ? `previous ${Math.round(days * 24)}h` : `previous ${Math.round(days)}d`;
}
/** Merged in [a, b); unmerged closed ones (by closed_at) only with withClosed; open ones by created_at. */
export function prsBetween(prs: PrOutcome[], a: number, b: number, withClosed = false): PrOutcome[] {
  return prs.filter((p) => {
    const ts = p.merged_at ?? (p.closed_at ? (withClosed ? p.closed_at : null) : p.created_at);
    if (!ts) return false;
    const t = Date.parse(ts);
    return t >= a && t < b;
  });
}
export const prsInRange = (prs: PrOutcome[], r: Range) => prsBetween(prs, ...boundsMs(r), true);

export function delta(cur: number | null, prev: number | null, lowerIsBetter: boolean) {
  if (cur === null || prev === null) return { cur, prev, change: null, tone: null };
  const change = cur - prev;
  return { cur, prev, change, tone: change === 0 ? "same" : (change < 0) === lowerIsBetter ? "better" : "worse" } as const;
}

export type CorrectionRow = { week?: string; corrections: number; sessions: number };
export type QualityPeriod = { range: Range; cur: { sessions: TaskSession[]; corrections: CorrectionRow }; prev: { sessions: TaskSession[]; corrections: CorrectionRow } };
const perSession = (r: CorrectionRow | undefined) => (r && r.sessions > 0 ? r.corrections / r.sessions : null);

// wire (golden): key names and order are the old app's; period mode lists only merged and open PRs, never closed ones.
/** The Quality scorecard: this week or period against the one before, PR rows, reworked PRs and the follow-up split. */
export function buildQuality(
  prs: PrOutcome[], sessionsByWeek: Map<string, TaskSession[]>, now: number | Date, scannedAt: string | null, correctionRows: CorrectionRow[],
  period: QualityPeriod | null, costSlices: Slice[],
) {
  const prCost = prCostMap(costSlices, prs);
  let cur: ReturnType<typeof bucketMetrics>, prev: ReturnType<typeof bucketMetrics>, shown: PrOutcome[], label: string, split: PrOutcome[], corr: [CorrectionRow | undefined, CorrectionRow | undefined];
  const weeks = recentWeeks(now).map((w) => bucketMetrics(w, prs, (m) => weekOf(m) === w, sessionsByWeek.get(w) ?? [], prCost, now));
  if (period) {
    const [a, b] = boundsMs(period.range), span = b - a;
    cur = bucketMetrics("period", prs, (m) => Date.parse(m) >= a && Date.parse(m) < b, period.cur.sessions, prCost, now);
    prev = bucketMetrics("previous", prs, (m) => Date.parse(m) >= a - span && Date.parse(m) < a, period.prev.sessions, prCost, now);
    shown = prsBetween(prs, a, b);
    label = previousLabel(period.range);
    split = prsBetween(prs, a, b);
    corr = [period.cur.corrections, period.prev.corrections];
  } else {
    [prev, cur] = weeks.slice(-2);
    const w = cur.week;
    shown = prs;
    label = "last week";
    split = prs.filter((p) => p.merged_at && weekOf(p.merged_at) === w);
    const rows = recentWeeks(now).slice(-2).map((x) => correctionRows.find((r) => r.week === x));
    corr = [rows[1], rows[0]];
  }
  const rank = (p: PrOutcome) => Date.parse(p.merged_at ?? p.closed_at ?? p.created_at ?? "") || 0;
  const row = (p: PrOutcome) => ({
    repo: p.repo, number: p.number, title: p.title, branch: p.branch, created_at: p.created_at, merged_at: p.merged_at, closed_at: p.closed_at, files: [] as string[],
    first_ci_pass: p.first_ci_pass, reverted: p.reverted, follow_up_fix: p.follow_up_fix, fixed_by: p.fixed_by ?? null, reverted_by: p.reverted_by ?? null, closes: p.closes,
    review_comments: p.review_comments, status: prStatus(p), hours_to_merge: hoursToMerge(p), cost_usd: prCost.get(prKey(p)) ?? 0,
  });
  const rows = [...shown].sort((x, y) => rank(y) - rank(x));
  const merged = shown.filter((p) => p.merged_at);
  return {
    weeks,
    deltas: {
      cost_per_good: delta(cur.cost_per_good, prev.cost_per_good, true), first_try_ci: delta(cur.first_try_ci, prev.first_try_ci, false),
      rework: delta(cur.rework_rate, prev.rework_rate, true), escalation: delta(cur.escalation_rate, prev.escalation_rate, true),
    },
    prs: rows.slice(0, PR_LIST_LIMIT).map(row),
    reworked: rows.filter((p) => p.merged_at && (p.reverted || p.follow_up_fix)).map(row),
    scanned_at: scannedAt,
    corrections: delta(perSession(corr[0]), perSession(corr[1]), true),
    totals: { prs: shown.length, merged: merged.length, costed: merged.filter((p) => (prCost.get(prKey(p)) ?? 0) > 0).length },
    compare_label: label,
    follow_up: followUpSplit(split, now),
    cur, prev,
  };
}
