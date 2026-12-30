// Tasks: which issue or PR a session worked on, and the waste around it (v4 HelperBranches11). The SQL loader is at the end.
import { rangeIso } from "./buckets";
import type { FilterState } from "./dashboard-types";
import { query } from "./db";
import { stripWorktree } from "./format";
import type { Range } from "./mechanical";
import { maskCol, maskPc, maskPerson, maskSessionId, type Viewer } from "./scope";
import { Args, buildWhere } from "./stats";
import { normalizeTz } from "./tz";

export type Ref = { repo: string | null; kind: "issue" | "pr"; number: number };
export type Task = { key: string; repo: string; kind: "issue" | "pr"; number: number };

export const TIER_RANK: Record<string, number> = { haiku: 1, sonnet: 2, opus: 3, fable: 4 };
export const STALLED_MIN_MINUTES = 30;
export const STALLED_MAX_CALLS = 5;
export const TOP_TASKS = 15;
const LIST_MAX = 8;
const PROMPT_KEY_MIN = 20;

export function refFromPrompt(prompt: string | null | undefined): Ref | null {
  if (!prompt) return null;
  const url = /github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)/i.exec(prompt);
  if (url) return { repo: url[1], kind: url[2].toLowerCase() === "pull" ? "pr" : "issue", number: Number(url[3]) };
  const repo = /(?<![\w./-])([\w.-]+\/[\w.-]+)#(\d+)/.exec(prompt);
  if (repo) return { repo: repo[1], kind: "issue", number: Number(repo[2]) };
  const word = /\b(issue|pr|pull request)\s*#(\d+)/i.exec(prompt);
  if (word) return { repo: null, kind: /^(pr|pull)/i.test(word[1]) ? "pr" : "issue", number: Number(word[2]) };
  return null;
}

export function refFromBranch(branch: string | null | undefined): Ref | null {
  if (!branch || /^(HEAD|main|master|develop|dev)$/i.test(branch)) return null;
  const pr = /(?:^|[/_-])(?:pr|pull)[/_-]?#?(\d+)(?!\d)/i.exec(branch);
  if (pr) return { repo: null, kind: "pr", number: Number(pr[1]) };
  const hit = /(?:^|[/_-])issues?[/_-]?#?(\d+)(?!\d)/i.exec(branch)
    ?? /(?:^|\/)#?(\d{1,6})(?:[-_/]|$)/.exec(branch)
    ?? /(?:^|\/)[a-z]{1,8}-(\d{1,6})(?:[-_/]|$)/i.exec(branch); // shortcut: "release-2026" reads as issue 2026, as the frame lists it
  return hit ? { repo: null, kind: "issue", number: Number(hit[1]) } : null;
}

export type TaskSession = {
  pc: string; session_id: string; person: string | null; project: string | null; branch: string | null; first_prompt: string | null;
  agent_kind: string | null; first_ts: string; last_ts: string; cost: number; calls: number; subagents: number; tiers: Record<string, number>; issue?: string | null;
};
type TaskInput = Pick<TaskSession, "branch" | "first_prompt" | "project"> & { issue?: string | null };

export function taskOf(s: TaskInput): Task | null {
  const fromIssue = s.issue ? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(s.issue) : null;
  const prompt = refFromPrompt(s.first_prompt);
  const ref: Ref | null = fromIssue ? { repo: fromIssue[1], kind: "issue", number: Number(fromIssue[2]) }
    : prompt?.repo ? prompt : refFromBranch(s.branch) ?? prompt;
  if (!ref) return null;
  const repo = ref.repo ?? prompt?.repo ?? (stripWorktree(s.project) || "(no project)");
  return { key: `${repo}#${ref.number}`, repo, kind: ref.kind, number: ref.number };
}

const rootOf = (id: string) => id.split("/")[0].replace(/^mr:/, "");
const ms = (t: string) => Date.parse(t);
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const rank = (tiers: Record<string, number>) => Math.max(0, ...Object.keys(tiers).map((t) => TIER_RANK[t] ?? 0));
const promptKey = (p: string | null) => { const k = (p ?? "").trim().replace(/\s+/g, " ").toLowerCase(); return k.length >= PROMPT_KEY_MIN ? k : null; };

type Root = { pc: string; id: string; slices: TaskSession[]; first: string; last: string; cost: number; calls: number; subagents: number; tiers: Record<string, number>; flags: string[] };

function rootsOf(sessions: TaskSession[]): Root[] {
  const map = new Map<string, Root>();
  for (const s of sessions) {
    const id = rootOf(s.session_id), k = `${s.pc}\u0000${id}`;
    let r = map.get(k);
    if (!r) map.set(k, (r = { pc: s.pc, id, slices: [], first: s.first_ts, last: s.last_ts, cost: 0, calls: 0, subagents: 0, tiers: {}, flags: [] }));
    r.slices.push(s);
    if (s.first_ts < r.first) r.first = s.first_ts;
    if (s.last_ts > r.last) r.last = s.last_ts;
    r.cost += s.cost; r.calls += s.calls; r.subagents += s.subagents;
    for (const [t, c] of Object.entries(s.tiers)) r.tiers[t] = (r.tiers[t] ?? 0) + c;
  }
  return [...map.values()];
}

export function foldTasks(sessions: TaskSession[], limit = TOP_TASKS) {
  const byTask = new Map<string, { task: Task; sessions: TaskSession[] }>();
  let unattributed_usd = 0;
  const unattributed = new Set<string>();
  for (const s of sessions) {
    const task = taskOf(s);
    if (!task) { unattributed_usd += s.cost; unattributed.add(`${s.pc}\u0000${rootOf(s.session_id)}`); continue; }
    (byTask.get(task.key) ?? byTask.set(task.key, { task, sessions: [] }).get(task.key)!).sessions.push(s);
  }
  const all = [...byTask.values()].map(({ task, sessions: ss }) => {
    const roots = rootsOf(ss);
    const workers = roots.filter((r) => r.slices[0].agent_kind === "worker");
    let retries = 0, duplicates = 0, escalations = 0, stalled = 0, wasted = 0;
    const groups = new Map<string, Root[]>();
    for (const w of workers) {
      const k = promptKey(w.slices.find((s) => s.first_prompt)?.first_prompt ?? null);
      if (k) (groups.get(k) ?? groups.set(k, []).get(k)!).push(w);
      if ((ms(w.last) - ms(w.first)) / 60_000 >= STALLED_MIN_MINUTES && w.calls <= STALLED_MAX_CALLS) { stalled++; w.flags.push("stalled"); }
    }
    for (const g of groups.values()) {
      g.sort((a, b) => ms(a.first) - ms(b.first));
      for (let i = 1; i < g.length; i++) {
        const cur = g[i], prev = g[i - 1];
        wasted += cur.cost;
        if (ms(cur.first) < ms(prev.last)) { duplicates++; cur.flags.unshift("duplicate"); continue; }
        retries++; cur.flags.unshift("retry");
        if (rank(cur.tiers) > rank(prev.tiers)) { escalations++; cur.flags.splice(1, 0, "escalation"); }
      }
    }
    const tiers: Record<string, number> = {};
    for (const r of roots) for (const [t, c] of Object.entries(r.tiers)) tiers[t] = r6((tiers[t] ?? 0) + c);
    const list = [...roots].sort((a, b) => b.cost - a.cost).slice(0, LIST_MAX).map((r) => ({
      pc: r.pc, session_id: r.id, person: r.slices[0].person, branch: r.slices[0].branch, agent_kind: r.slices[0].agent_kind,
      cost_usd: r6(r.cost), calls: r.calls, first_ts: r.first, last_ts: r.last, flags: r.flags,
    }));
    return {
      ...task, cost_usd: r6(roots.reduce((a, r) => a + r.cost, 0)), calls: roots.reduce((a, r) => a + r.calls, 0), subagents: roots.reduce((a, r) => a + r.subagents, 0),
      sessions: roots.length, workers: workers.length, retries, duplicates, escalations, stalled, wasted_usd: r6(wasted),
      persons: [...new Set(ss.map((s) => s.person).filter((p): p is string => !!p))],
      first_ts: roots.reduce((a, r) => (r.first < a ? r.first : a), roots[0].first), last_ts: roots.reduce((a, r) => (r.last > a ? r.last : a), roots[0].last),
      tiers, sessions_list: list,
    };
  }).sort((a, b) => b.cost_usd - a.cost_usd);
  const flagSum = (k: "retries" | "duplicates" | "escalations" | "stalled") => all.reduce((a, t) => a + t[k], 0);
  return {
    tasks: all.slice(0, Math.max(0, limit)),
    flags: { retries: flagSum("retries"), duplicates: flagSum("duplicates"), escalations: flagSum("escalations"), stalled: flagSum("stalled") },
    totals: { tasks: all.length, cost_usd: r6(all.reduce((a, t) => a + t.cost_usd, 0)), unattributed_usd: r6(unattributed_usd), unattributed_sessions: unattributed.size },
  };
}

export function flagText(t: { retries: number; duplicates: number; escalations: number; stalled: number }): string {
  const part = (n: number, one: string, many: string) => (n > 0 ? `${n} ${n === 1 ? one : many}` : "");
  return [part(t.retries, "retry", "retries"), part(t.duplicates, "duplicate worker", "duplicate workers"), part(t.escalations, "escalation", "escalations"), part(t.stalled, "stalled worker", "stalled workers")]
    .filter(Boolean).join(" · ");
}

type SqlRow = Omit<TaskSession, "tiers" | "cost" | "calls"> & { calls: number | string; tier: string | null; tier_cost: number | string | null };
/** Rows from the per-tier query folded to one session per pc, session id and branch. */
export function foldSql(rows: SqlRow[]): TaskSession[] {
  const map = new Map<string, TaskSession>();
  for (const r of rows) {
    const k = JSON.stringify([r.pc, r.session_id, r.branch]);
    let s = map.get(k);
    if (!s) map.set(k, (s = { ...r, cost: 0, calls: 0, subagents: 0, tiers: {} }));
    const c = Number(r.tier_cost ?? 0);
    s.cost += c; s.calls += Number(r.calls); s.subagents = Math.max(s.subagents, Number(r.subagents));
    if (r.first_ts < s.first_ts) s.first_ts = r.first_ts;
    if (r.last_ts > s.last_ts) s.last_ts = r.last_ts;
    if (r.tier) s.tiers[r.tier] = (s.tiers[r.tier] ?? 0) + c;
    if (!s.first_prompt && r.first_prompt) s.first_prompt = r.first_prompt;
  }
  return [...map.values()].map((s) => { const { tier: _t, tier_cost: _c, ...rest } = s as TaskSession & { tier?: unknown; tier_cost?: unknown }; return rest as TaskSession; });
}

const ROOT = "split_part(regexp_replace(m.session_id, '^mr:', ''), '/', 1)";
const iso = (c: string) => `to_char(${c} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Spend per pc, root session, tier and branch in one query; the prompt rides on one row per branch slice so it is counted once. */
export async function loadTasks(range: Range, account: string | null | undefined, scope: Viewer | null, filters?: Partial<FilterState>, limit = TOP_TASKS) {
  const a = new Args(), tz = normalizeTz(range.tz), [from, to] = rangeIso(range.from, range.to, tz);
  // shortcut: an own-mode viewer's project filter matches only their own projects (others' fold to "(no project)"), golden settles edge values
  const mine = scope?.mode === "own" && filters?.project?.length ? ` and m.person = ${a.add(scope.id)}` : "";
  const where = `${await buildWhere({ from, to, account, filters, viewer: scope }, a)}${mine} and m.pc not like 'ci:%'`; // CI spend has its own card
  const rows = await query<Parameters<typeof foldSql>[0][number]>(
    // fold the message rows by their own branch first (hashed), then join the session row to the folded rows: joining 100k+ message rows to sessions sorts and spills
    `with p as (
       select m.pc, ${ROOT} root, coalesce(m.model_tier, 'other') tier, m.branch, max(m.person) person, max(m.project) project, min(m.ts) first_ts, max(m.ts) last_ts, sum(m.cost_usd)::float8 tier_cost,
         count(*) filter (where m.message_id not like '%:advisor:%')::int calls
       from messages m where ${where} group by 1,2,3,4),
     g as (
       select p.pc, p.root, p.tier, coalesce(p.branch, s.branch) branch, max(p.person) person, max(p.project) project,
         max(s.first_prompt) prompt, max(s.issue) issue, max(s.agent_kind) agent_kind, min(p.first_ts) first_ts, max(p.last_ts) last_ts, sum(p.tier_cost) tier_cost, sum(p.calls)::int calls
       from p left join sessions s on s.pc = p.pc and s.session_id = p.root group by p.pc, 2, 3, 4),
     -- the distinct subagent count is its own hashed select: inside g it would sort every row and spill
     sa as (select pc, root, tier, branch, count(*)::int n from (
         select distinct m.pc, ${ROOT} root, coalesce(m.model_tier, 'other') tier, coalesce(m.branch, s.branch) branch, m.session_id
         from messages m left join sessions s on s.pc = m.pc and s.session_id = ${ROOT} where ${where} and m.session_id like '%/%') x group by 1,2,3,4),
     r as (select g.*, coalesce(sa.n, 0) subagents, row_number() over (partition by g.pc, g.root, g.branch order by g.tier) n
       from g left join sa on sa.pc = g.pc and sa.root = g.root and sa.tier = g.tier and sa.branch is not distinct from g.branch)
     select ${maskPc(scope, "r.pc", "r.person")} pc, ${maskSessionId(scope, "r.root", "r.pc", "r.person")} session_id, ${maskPerson(scope, "r.person")} person,
       r.project, ${maskCol(scope, "r.branch", "r.person")} branch, case when r.n = 1 then left(${maskCol(scope, "r.prompt", "r.person")}, 400) end first_prompt, ${maskCol(scope, "r.issue", "r.person")} issue, r.agent_kind,
       ${iso("r.first_ts")} first_ts, ${iso("r.last_ts")} last_ts, r.calls, r.subagents, r.tier, r.tier_cost
     from r order by r.pc, r.root, r.branch, r.tier`, a.list);
  return wireTasks(range, tz, foldTasks(foldSql(rows), limit));
}

const noMs = (t: string) => t.replace(/\.\d{3}Z$/, "Z");
/** The card's wire shape: the range it answered, whole-list flag totals, seconds-precision times and slim session rows. */
function wireTasks(range: Range, tz: string, f: ReturnType<typeof foldTasks>) {
  return {
    from: range.from, to: range.to, tz,
    tasks: f.tasks.map((t) => ({
      key: t.key, repo: t.repo, kind: t.kind, number: t.number, cost_usd: t.cost_usd, sessions: t.sessions, workers: t.workers, subagents: t.subagents, calls: t.calls,
      first_ts: noMs(t.first_ts), last_ts: noMs(t.last_ts), persons: t.persons, tiers: t.tiers, retries: t.retries, duplicates: t.duplicates, escalations: t.escalations,
      stalled: t.stalled, wasted_usd: t.wasted_usd,
      sessions_list: t.sessions_list.map((x) => ({ pc: x.pc, session_id: x.session_id, agent_kind: x.agent_kind, cost_usd: x.cost_usd, flags: x.flags })),
    })),
    totals: { ...f.totals, ...f.flags },
  };
}
