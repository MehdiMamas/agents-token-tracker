// Breakdown rows: fold the long tail into one "Other (N)" row (v4 SpecAlg7). The SQL that feeds it lives in the stats loaders below.
import { modelKey, sortModels } from "./model-names";
import { TIERS } from "./tiers";
import { SESSION_PAGE_SIZE, type SessionPage, type TokenCounts } from "./session-list";
import { acctCond } from "./account-sql";
import { accountIds } from "./accounts-shared";
import { TOOLS, toolOf } from "./tools";
import { query } from "./db";
import { NO_PROJECT, type Facet, type FilterState } from "./dashboard-types";
import { CACHE_WRITE_5M_SQL, opusCostSql } from "./pricing";
import { isJunkProject, isTooling } from "./projects";
import { maskCol, maskPc, maskPerson, maskSessionId, ownSql, slugOrThrow, type Viewer } from "./scope";
import { CHAT_ID } from "./chat";
import { ttlCache } from "./ttl-cache";

export type Row = { key: string; cost: number; tokens: number; messages: number; sessions: number; toolingCost?: number; noProjectCost?: number };

export function foldRows(rows: Row[], limit = 12, isProject = false): Row[] {
  if (rows.length <= limit) return rows;
  const keep = rows.slice(0, Math.max(0, limit - 1)), rest = rows.slice(Math.max(0, limit - 1));
  const sum = (f: (r: Row) => number) => rest.reduce((a, r) => a + f(r), 0);
  const other: Row = { key: `Other (${rest.length})`, cost: sum((r) => r.cost), tokens: sum((r) => r.tokens), messages: sum((r) => r.messages), sessions: sum((r) => r.sessions) };
  if (isProject) {
    other.toolingCost = sum((r) => (isTooling(r.key) ? r.cost : 0));
    other.noProjectCost = sum((r) => (r.key === NO_PROJECT ? r.cost : 0));
  }
  return [...keep, other];
}

// ---- loaders: every number is aggregated in SQL under one filter (v4 HelperBranches12, SpecDb*, SpecApi3-4)
export type StatsScope = {
  from: string; to: string; // ISO instants, from inclusive, to exclusive
  account?: string | null; filters?: Partial<FilterState>; viewer?: Viewer | null;
  me?: string | null; // the signed-in person; only they see first prompts
};
export type Metric = "cost" | "tokens";
export type TierSplit = Record<string, { cost: number; tokens: number }>;
export type StatRow = Row & { byTier: TierSplit };

const ROOT = "split_part(regexp_replace(m.session_id, '^mr:', ''), '/', 1)";
const TOKENS = "(m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens)";
const MSG = "m.message_id not like '%:advisor:%'"; // advisor calls cost and count tokens but are not messages
const SPLIT_TIER = `(case when m.model_tier = 'opus' and coalesce(m.agent_kind, case when m.session_id like '%/%' then 'subagent' else 'main' end) <> 'main' then 'opus-helper' else coalesce(m.model_tier, 'other') end)`;
const SPLIT_ORDER: string[] = TIERS.flatMap((t) => (t === "opus" ? [t, "opus-helper"] : [t]));
const FACET_COL: Record<Facet, string> = { person: "m.person", pc: "m.pc", project: "m.project", category: "m.category", model: "m.model", kind: "m.agent_kind" };
export const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;

const ctxCache = ttlCache<string[]>(600_000);
/** Stored projects that count as "(no project)". */
export function junkProjects(): Promise<string[]> {
  return ctxCache("junk", async () => {
    const [projects, persons] = await Promise.all([
      query<{ project: string }>("select distinct project from messages where project is not null"),
      query<{ person: string }>("select distinct person from pcs"),
    ]);
    const names = persons.map((p) => p.person);
    return projects.map((p) => p.project).filter((p) => isJunkProject(p, names));
  });
}

export class Args {
  list: unknown[] = [];
  add = (v: unknown) => `$${this.list.push(v)}`;
}

/** The WHERE for messages aliased m; `skip` leaves one facet out (used for sibling counts). */
export async function buildWhere(f: StatsScope, a: Args, skip?: Facet): Promise<string> {
  const parts = [`m.ts >= ${a.add(f.from)}::timestamptz`, `m.ts < ${a.add(f.to)}::timestamptz`];
  const acct = acctCond(f.account, "m.account", a.list.length + 1);
  a.list.push(...acct.args);
  parts.push(acct.sql);
  for (const facet of Object.keys(FACET_COL) as Facet[]) {
    const values = f.filters?.[facet] ?? [];
    if (!values.length || facet === skip) continue;
    const col = facet === "person" ? maskPerson(f.viewer ?? null) : facet === "pc" ? maskPc(f.viewer ?? null) : FACET_COL[facet]; // an own-mode viewer picks among the masked values
    if (facet !== "project") { parts.push(`${col} = any(${a.add(values)}::text[])`); continue; }
    const real = values.filter((v) => v !== NO_PROJECT);
    const ors = real.length ? [`m.project = any(${a.add(real)}::text[])`] : [];
    if (real.length < values.length) ors.push("m.project is null", `m.project = any(${a.add(await junkProjects())}::text[])`);
    parts.push(`(${ors.join(" or ")})`);
  }
  return `${parts.join(" and ")}${ownSql(f.viewer ?? null)}`; // an own-mode viewer sees every person on their accounts, masked (v4 HelperBranches7)
}

/** The project value; junk, missing and other people's (for an own-mode viewer) fold into "(no project)". */
export const projectSql = (v: Viewer | null, junk: string) => `(case when m.project is null or m.project = any(${junk}::text[]) then '${NO_PROJECT}' else ${maskCol(v, "m.project", "m.person", `'${NO_PROJECT}'`)} end)`;
const num = (v: unknown) => Number(v ?? 0);

export type StatTotals = Record<"cost" | "tokens" | "input" | "output" | "cache_read" | "cache_write" | "cache_write_5m" | "cache_write_1h" | "opus_cost" | "thinking" | "messages" | "sessions" | "active_minutes" | "web_search" | "web_fetch", number>;

export async function loadTotals(f: StatsScope): Promise<StatTotals> {
  const a = new Args();
  const where = await buildWhere(f, a);
  const [r] = await query<Record<string, unknown>>(
    `select coalesce(sum(m.cost_usd),0)::float8 cost, coalesce(sum(${TOKENS}),0)::float8 tokens,
       coalesce(sum(m.input_tokens),0)::float8 input, coalesce(sum(m.output_tokens),0)::float8 output,
       coalesce(sum(m.cache_read_tokens),0)::float8 cache_read, coalesce(sum(m.cache_write_tokens),0)::float8 cache_write,
       coalesce(sum(${CACHE_WRITE_5M_SQL}),0)::float8 cache_write_5m, coalesce(sum(m.cache_write_1h_tokens),0)::float8 cache_write_1h,
       coalesce(${opusCostSql()},0)::float8 opus_cost, coalesce(sum(m.thinking_tokens),0)::float8 thinking,
       count(*) filter (where ${MSG})::float8 messages,
       (select count(*) from (select distinct m.pc, ${ROOT} from messages m where ${where}) x)::float8 sessions,
       (select count(*) from (select distinct date_trunc('minute', m.ts at time zone 'UTC') from messages m where ${where}) x)::float8 active_minutes,
       coalesce(sum(m.web_search_requests),0)::float8 web_search, coalesce(sum(m.web_fetch_requests),0)::float8 web_fetch
     from messages m where ${where}`, a.list);
  const out = {} as StatTotals;
  for (const k of Object.keys(r ?? {}) as (keyof StatTotals)[]) out[k] = num(r[k]);
  return out;
}

export const DIMENSIONS = ["person", "pc", "project", "category", "model", "kind", "account"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** Rows per value of each dimension, with their split by tier; the long tail folds into "Other (n)". */
export async function loadBreakdowns(f: StatsScope, metric: Metric = "cost", limit = 12): Promise<Record<Dimension, StatRow[]>> {
  const a = new Args();
  const where = await buildWhere(f, a);
  const junk = a.add(await junkProjects());
  const v = f.viewer ?? null;
  const cols = ["person", "pc", "project", "category", "model", "kind", "account", "tier"];
  const sets = DIMENSIONS.flatMap((d) => [`(${d})`, `(${d}, tier)`]).join(", ");
  const rows = await query<Record<string, unknown>>(
    `with s as (
       select ${maskPerson(v)} person, ${maskPc(v)} pc,
         ${projectSql(v, junk)} project,
         m.category, m.model, m.agent_kind kind, coalesce(m.account, 'unknown') account, ${SPLIT_TIER} tier,
         m.pc rawpc, ${ROOT} root, sum(m.cost_usd::numeric) cost, sum(${TOKENS}) tokens, count(*) filter (where ${MSG}) messages
       from messages m where ${where} group by 1,2,3,4,5,6,7,8,9,10)
     select grouping(${cols.join(",")}) g, ${cols.join(",")}, sum(cost)::float8 cost, sum(tokens)::float8 tokens,
       sum(messages)::float8 messages, count(distinct (rawpc, root))::int sessions
     from s group by grouping sets (${sets})`, a.list);
  const out = {} as Record<Dimension, StatRow[]>;
  const top = new Map<Dimension, Map<string, StatRow>>();
  const tiers = new Map<Dimension, Map<string, TierSplit>>();
  for (const d of DIMENSIONS) { top.set(d, new Map()); tiers.set(d, new Map()); }
  for (const r of rows) {
    const g = num(r.g);
    const open = cols.filter((_, i) => ((g >> (cols.length - 1 - i)) & 1) === 0);
    const d = open[0] as Dimension, withTier = open.length === 2;
    const key = r[d] == null ? "(none)" : String(r[d]);
    if (!withTier) {
      top.get(d)!.set(key, { key, cost: num(r.cost), tokens: num(r.tokens), messages: num(r.messages), sessions: num(r.sessions), byTier: {} });
    } else {
      const m = tiers.get(d)!, t = m.get(key) ?? {};
      t[String(r.tier)] = { cost: num(r.cost), tokens: num(r.tokens) };
      m.set(key, t);
    }
  }
  for (const d of DIMENSIONS) {
    const sorted = [...top.get(d)!.values()].sort((x, y) => y[metric] - x[metric] || y.messages - x.messages || x.key.localeCompare(y.key));
    const own = new Set(sorted.map((r) => r.key));
    out[d] = foldRows(sorted, limit, d === "project").map((r) => {
      const tail = new Set(sorted.slice(Math.max(0, limit - 1)).map((x) => x.key)); // a fold row takes the tiers of the values it swallowed
      const parts = own.has(r.key) ? [tiers.get(d)!.get(r.key) ?? {}] : [...tiers.get(d)!].filter(([k]) => tail.has(k)).map(([, t]) => t);
      const byTier: TierSplit = {};
      for (const t of SPLIT_ORDER) for (const p of parts) if (p[t]) { const b = byTier[t] ??= { cost: 0, tokens: 0 }; b.cost += p[t].cost; b.tokens += p[t].tokens; }
      return { ...r, byTier } as StatRow;
    });
  }
  return out;
}

// ---- sessions
type Part = { project: string | null; tier: string; cost: number; tokens: number; models: (string | null)[] };

/** The project with the most cost among real ones; the others are only counted. */
export function pickSessionProject(rows: { key: string | null; cost: number }[], persons: string[]) {
  const by = new Map<string, number>();
  for (const r of rows) if (r.key !== null && !isJunkProject(r.key, persons)) by.set(r.key, (by.get(r.key) ?? 0) + r.cost);
  const ranked = [...by].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
  return ranked.length ? { project: ranked[0][0], otherProjects: ranked.length - 1 } : { project: NO_PROJECT, otherProjects: 0 };
}
export function foldProjects(rows: { key: string | null; cost: number }[], persons: string[]) {
  const by = new Map<string, number>();
  for (const r of rows) {
    const k = r.key === null || isJunkProject(r.key, persons) ? NO_PROJECT : r.key;
    by.set(k, (by.get(k) ?? 0) + r.cost);
  }
  return [...by].map(([key, cost]) => ({ key, cost })).sort((x, y) => y.cost - x.cost);
}
export function tierShares(rows: { tier: string | null; cost: number; tokens: number }[]): TierSplit {
  const out: TierSplit = {};
  for (const t of SPLIT_ORDER) {
    const mine = rows.filter((r) => (SPLIT_ORDER.includes(r.tier ?? "") ? r.tier : "other") === t);
    if (mine.length) out[t] = { cost: mine.reduce((x, r) => x + r.cost, 0), tokens: mine.reduce((x, r) => x + r.tokens, 0) };
  }
  return out;
}

// Same four normalized parts at both entry points. Reasoning is a subset of output.
const SESSION_COUNTS = `jsonb_build_object(
  'input', sum(m.input_tokens), 'cache_read', sum(m.cache_read_tokens),
  'cache_write', sum(m.cache_write_tokens), 'output', sum(m.output_tokens), 'thinking', sum(m.thinking_tokens))`;

export type ListedSession = {
  counts: TokenCounts | null; own: boolean;
  id: string; pc: string; person: string; project: string; otherProjects: number; started: string | null; last: string | null;
  cost: number; tokens: number; messages: number; subagents: number; kind: string | null; category: string | null; first_prompt: string | null; byTier: TierSplit; models: string[];
};
const iso = (c: string) => `to_char(${c} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const PROMPT_LEN = 120;

/** The biggest ("top") or newest ("latest") top-level sessions; subagent transcripts roll into their root. One scan, limit in SQL. */
export async function loadSessions(f: StatsScope, order: "top" | "latest", metric: Metric = "cost", limit = 15): Promise<ListedSession[]> {
  const a = new Args();
  const where = await buildWhere(f, a);
  const v = f.viewer ?? null;
  const n = a.add(Math.min(Math.max(1, Math.floor(limit)), 100));
  const rank = order === "top" ? `${metric} desc, last desc` : "last desc";
  const rows = await query<Record<string, unknown>>(
    // top is one hashed scan; parts and subagent counts scan only the winners' rows (a distinct count inside the scan would sort every row and spill, and a CTE read twice is stored whole)
    `with top as (select m.pc, ${ROOT} root, max(m.person) person, sum(m.cost_usd) cost, sum(${TOKENS}) tokens, max(m.ts) as last, min(m.ts) as first, count(*) filter (where ${MSG}) messages,
             ${SESSION_COUNTS} counts
             from messages m where ${where} group by 1,2 order by ${rank} limit ${n}),
     pt0 as (select m.pc, ${ROOT} root, ${maskCol(v, "m.project")} project, ${SPLIT_TIER} tier, sum(m.cost_usd) cost, sum(${TOKENS}) tokens, array_agg(distinct m.session_id) sids, array_agg(distinct ${maskCol(v, "m.model")}) models
             from messages m join top t on t.pc = m.pc and t.root = ${ROOT} where ${where} group by 1,2,3,4),
     pt as (select pc, root, project, tier, cost, tokens, models from pt0),
     sub as (select pc, root, count(distinct sid) n from pt0, unnest(sids) sid where sid <> root and sid not like 'mr:%' group by 1,2)
     select ${maskSessionId(v, "t.root", "t.pc", "t.person")} id, ${maskPc(v, "t.pc", "t.person")} pc, ${maskPerson(v, "t.person")} person, t.person raw_person,
       t.counts, t.cost::float8 cost, t.tokens::float8 tokens, t.messages::int messages, coalesce(sb.n, 0)::int subagents, ${iso("t.last")} last,
       ${iso("coalesce(s.first_ts, t.first)")} started, s.agent_kind kind, s.category category, coalesce(s.title, s.first_prompt) prompt,
       (select coalesce(jsonb_agg(jsonb_build_object('project', p.project, 'tier', p.tier, 'cost', p.cost, 'tokens', p.tokens, 'models', p.models)), '[]'::jsonb) from pt p where p.pc = t.pc and p.root = t.root) parts
     from top t left join sessions s on s.pc = t.pc and s.session_id = t.root left join sub sb on sb.pc = t.pc and sb.root = t.root
     order by ${order === "top" ? `t.${metric} desc, t.last desc` : "t.last desc"}`, a.list);
  const persons = (await query<{ person: string }>("select distinct person from pcs")).map((p) => p.person);
  return rows.map((r) => {
    const parts = r.parts as Part[];
    const { project, otherProjects } = pickSessionProject(parts.map((p) => ({ key: p.project, cost: Number(p.cost) })), persons);
    const mine = f.me != null && r.raw_person === f.me;
    const masked = v?.mode === "own" && r.raw_person !== v.id;
    return {
      id: String(r.id), pc: String(r.pc), person: String(r.person), project, otherProjects, started: (r.started as string) ?? null, last: (r.last as string) ?? null,
      cost: num(r.cost), tokens: num(r.tokens), messages: num(r.messages), subagents: num(r.subagents), kind: (r.kind as string) ?? null, category: (r.category as string) ?? null,
      first_prompt: mine && r.prompt ? String(r.prompt).slice(0, PROMPT_LEN) : null, // shortcut: "equals the viewer" read as the signed-in person, golden settles it
      counts: masked ? null : r.counts as TokenCounts, own: !masked && mine,
      models: masked ? [] : sortModels(parts.flatMap((p) => p.models.map(modelKey))),
      byTier: tierShares(parts.map((p) => ({ tier: p.tier, cost: Number(p.cost), tokens: Number(p.tokens) }))),
    };
  });
}

/** Match a root on any of its messages, but count all of its in-scope tokens.
 * The export removes pagination in the same query so every row comes from one snapshot. */
export async function loadSessionPage(f: StatsScope, queryText: string, page: number | "all"): Promise<SessionPage> {
  const a = new Args(), where = await buildWhere(f, a);
  const own = f.viewer?.mode === "own" ? ` and m.person = ${a.add(f.viewer.id)}` : "";
  const project = projectSql(f.viewer ?? null, a.add(await junkProjects()));
  const term = a.add(queryText.trim().toLowerCase());
  const paging = page === "all" ? "" : `limit ${SESSION_PAGE_SIZE} offset ${a.add(page * SESSION_PAGE_SIZE)}`;
  const [result] = await query<SessionPage>(
    `with parts as (
       select m.pc, ${ROOT} root, ${project} project, max(m.person) person, min(m.ts) started,
         max(m.ts) last, sum(${TOKENS}) tokens, sum(m.cost_usd) cost,
         bool_or(${TOKENS} > 0 and m.cost_usd = 0) incomplete,
         bool_or(strpos(translate(lower(m.model), '. ', '--'), translate(${term}, '. ', '--')) > 0) model_hit
       from messages m where ${where}${own} group by 1,2,3
     ), matches as (
       select pc, root, max(person) person, min(started) started, max(last) last, sum(tokens)::float8 tokens,
         sum(cost)::float8 cost, bool_or(incomplete) incomplete,
         (array_agg(project order by project = '${NO_PROJECT}', cost desc, project))[1] project,
         greatest(0, count(*) filter (where project <> '${NO_PROJECT}') - 1)::int others
       from parts group by pc, root
       having ${term} = '' or strpos(lower(pc), ${term}) > 0 or bool_or(strpos(lower(project), ${term}) > 0 or model_hit)
     ), page as (
       select * from matches order by last desc, root, pc ${paging}
     ), details as (
       select m.pc, ${ROOT} root, array_agg(distinct m.model) models, ${SESSION_COUNTS} counts
       from messages m join page p on p.pc = m.pc and p.root = ${ROOT}
       where ${where}${own} group by 1,2
     )
     select count(*)::int total, coalesce(sum(tokens), 0)::float8 tokens,
       coalesce(sum(cost), 0)::float8 cost, coalesce(bool_or(incomplete), false) incomplete,
       (select coalesce(jsonb_agg(jsonb_build_object(
         'pc', pc, 'session_id', root, 'person', person, 'project', project, 'otherProjects', others,
         'tokens', tokens, 'cost', cost, 'incomplete', incomplete, 'models', models, 'counts', counts,
         'started', ${iso("started")}, 'last_active', ${iso("last")}
       ) order by last desc, root, pc), '[]'::jsonb) from page join details using (pc, root)) rows
     from matches`, a.list);
  for (const row of result.rows) {
    row.models = sortModels(row.models.map(modelKey));
    row.own = f.me != null && row.person === f.me;
  }
  return result;
}

export function foldCompactions(rows: { message_id: string; ts: string | null; pre: number; post: number; cost: number }[]) {
  const by = new Map<string, { id: string; ts: string | null; pre: number; post: number; cost: number }>();
  for (const r of rows) {
    const rebuild = r.message_id.startsWith("compact-rebuild:");
    const id = r.message_id.slice(r.message_id.indexOf(":") + 1);
    const c = by.get(id) ?? { id, ts: null, pre: 0, post: 0, cost: 0 };
    c.cost += r.cost;
    if (!rebuild) { c.ts = r.ts; c.pre = r.pre; c.post = r.post; } else if (!c.ts) c.ts = r.ts;
    by.set(id, c);
  }
  return [...by.values()].sort((x, y) => (x.ts ?? "").localeCompare(y.ts ?? "") || x.id.localeCompare(y.id));
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const SUBS_MAX = 30;
const sec = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"); // the session sheet wire has whole seconds

/** One session with its subagents, split by model, category, wake source and subagent type. null when it is not the caller's to open. */
export async function loadSessionDetail(id: string, f: { viewer?: Viewer | null; me?: string | null; pc?: string | null }) {
  if (!SESSION_ID.test(id)) return null;
  const v = f.viewer ?? null;
  const a = new Args();
  const own = v?.mode === "own" ? ` and m.person = ${a.add(slugOrThrow(v.id))}` : "";
  const machine = f.pc != null ? ` and m.pc = ${a.add(f.pc)}` : "";
  const ids = [a.add(id), a.add(`${likeEscape(id)}/%`), a.add(`mr:${id}`), a.add(`mr:${likeEscape(id)}/%`)];
  const match = `(m.session_id = ${ids[0]} or m.session_id like ${ids[1]} or m.session_id = ${ids[2]} or m.session_id like ${ids[3]})${ownSql(v)}${own}${machine}`;
  const [head] = await query<Record<string, unknown>>(
    `select m.pc, max(m.person) person, sum(m.cost_usd)::float8 cost, sum(${TOKENS})::float8 tokens, ${iso("min(m.ts)")} started, ${iso("max(m.ts)")} last,
       count(distinct date_trunc('minute', m.ts at time zone 'UTC'))::int active_minutes, count(*) filter (where ${MSG})::int messages,
       sum(m.input_tokens)::float8 input, sum(m.output_tokens)::float8 output, sum(m.cache_read_tokens)::float8 cache_read, sum(m.cache_write_tokens)::float8 cache_write,
       sum(m.thinking_tokens)::float8 thinking, sum(m.web_search_requests)::float8 web_search, sum(m.web_fetch_requests)::float8 web_fetch, max(m.branch) branch
     from messages m where ${match} group by m.pc order by cost desc limit 1`, a.list);
  if (!head) return null;
  const pc = String(head.pc);
  const [sess] = await query<Record<string, unknown>>("select * from sessions where pc = $1 and session_id = $2", [pc, id]);
  const first = Math.min(Date.parse(String(head.started)), sess?.first_ts ? Date.parse(String(sess.first_ts)) : Infinity); // shortcut: started is the earlier of the session row and the first message, golden settles it
  const span = Math.max(1, (Date.parse(String(head.last)) - first) / 1000);
  const bucketSeconds = Math.max(60, Math.ceil(span / 48 / 60) * 60);
  const b = new Args();
  b.list.push(...a.list);
  const pcArg = b.add(pc), bucketArg = b.add(bucketSeconds);
  const mine = `${match} and m.pc = ${pcArg}`;
  const base = b.list.slice(0, a.list.length + 1); // only the params those queries use
  const dims = ["model", "category", "wake", "stype", "bucket"] as const;
  const [grouped, comps, subs, projects] = await Promise.all([
    query<Record<string, unknown>>(
      `with s as (select m.model || (case when ${SPLIT_TIER} = 'opus-helper' then ' · helper' else '' end) model, m.category,
           (case when m.session_id like 'mr:%' then 'mod' when m.session_id like '%/%' then 'subagent' else coalesce(m.wake_source, 'unknown') end) wake,
           (case when m.session_id like '%/%' then coalesce(m.subagent_type, '(unknown)') end) stype,
           floor(extract(epoch from m.ts) / ${bucketArg})::bigint bucket, m.session_id,
           sum(m.cost_usd) cost, sum(${TOKENS}) tokens, count(*) filter (where ${MSG}) messages
         from messages m where ${mine} group by 1,2,3,4,5,6)
       select grouping(${dims.join(",")}) g, ${dims.join(",")}, sum(cost)::float8 cost, sum(tokens)::float8 tokens, sum(messages)::float8 messages, count(distinct session_id)::int sessions
       from s group by grouping sets ((model),(category),(wake),(stype),(bucket))`, b.list),
    query<{ message_id: string; ts: string | null; pre: number; post: number; cost: number }>(
      `select m.message_id, ${iso("m.ts")} ts, (m.input_tokens + m.cache_read_tokens)::float8 pre, m.output_tokens::float8 post, m.cost_usd::float8 cost
       from messages m where ${mine} and m.category = 'compaction' and (m.message_id like 'compact:%' or m.message_id like 'compact-rebuild:%')`, base),
    query<Record<string, unknown>>(
      `select m.session_id id, max(m.agent_kind) kind, ${iso("min(m.ts)")} started, sum(m.cost_usd)::float8 cost, sum(${TOKENS})::float8 tokens, count(*) filter (where ${MSG})::int messages
       from messages m where ${mine} and m.session_id like '%/%' group by m.session_id order by cost desc limit ${SUBS_MAX}`, base),
    query<{ key: string | null; cost: number }>(`select m.project "key", sum(m.cost_usd)::float8 cost from messages m where ${mine} group by m.project`, base),
  ]);
  const by: Record<(typeof dims)[number], StatRow[]> = { model: [], category: [], wake: [], stype: [], bucket: [] };
  const buckets = new Map<number, number>();
  for (const r of grouped) {
    const g = num(r.g), d = dims.find((_, i) => ((g >> (dims.length - 1 - i)) & 1) === 0)!;
    if (d === "bucket") { buckets.set(num(r.bucket), num(r.cost)); continue; }
    if (d === "stype" && r.stype == null) continue;
    by[d].push({ key: r[d] == null ? "(none)" : String(r[d]), cost: num(r.cost), tokens: num(r.tokens), messages: num(r.messages), sessions: num(r.sessions), byTier: {} });
  }
  for (const d of ["model", "category", "wake", "stype"] as const) by[d].sort((x, y) => (d === "stype" ? y.tokens - x.tokens : y.cost - x.cost) || x.key.localeCompare(y.key));
  const series = [...buckets].sort((x, y) => x[0] - y[0]).map(([k, cost]) => ({ t: sec(k * bucketSeconds * 1000), cost })); // empty buckets are left out
  const persons = (await query<{ person: string }>("select distinct person from pcs")).map((p) => p.person);
  const errors = sess?.errors && typeof sess.errors === "object" ? (sess.errors as Record<string, number>) : null;
  const person = String(head.person);
  const row = (r: StatRow) => ({ key: r.key, cost: r.cost, tokens: r.tokens, messages: r.messages });
  return {
    pc, session_id: id, person, branch: (sess?.branch ?? head.branch ?? null) as string | null, kind: (sess?.agent_kind as string) ?? null, category: (sess?.category as string) ?? null,
    first_prompt: f.me != null && person === f.me ? ((sess?.title ?? sess?.first_prompt ?? null) as string | null) : null, // an own-mode viewer only matches their own rows, so nothing else needs masking
    sm_name: sess?.sm_name ?? null, sm_parent: sess?.sm_parent ?? null, sm_depth: sess?.sm_depth ?? null, sm_model: sess?.sm_model ?? null,
    sm_end_state: sess?.sm_end_state ?? null, sm_end_reason: sess?.sm_end_reason ?? null, sm_tool_calls: sess?.sm_tool_calls ?? null, sm_prs: sess?.sm_prs ?? null,
    issue: (sess?.issue as string) ?? null,
    errors_by_tool: errors, interrupts: (sess?.interrupts as number) ?? null, rejections: (sess?.rejections as number) ?? null,
    wait_user_s: (sess?.wait_user_s as number) ?? null, wait_ci_s: (sess?.wait_ci_s as number) ?? null,
    tool_errors: errors ? Object.values(errors).reduce((x, y) => x + Number(y), 0) : null, // shortcut: errors jsonb is {tool: count}, golden settles it
    started: sec(first), last_active: sec(Date.parse(String(head.last))),
    cost: num(head.cost), tokens: num(head.tokens), input: num(head.input), output: num(head.output), cache_read: num(head.cache_read), cache_write: num(head.cache_write),
    thinking: num(head.thinking), messages: num(head.messages), web_search: num(head.web_search), web_fetch: num(head.web_fetch), active_minutes: num(head.active_minutes),
    project: pickSessionProject(projects, persons).project, projects: foldProjects(projects, persons),
    byModel: by.model.map(row), byCategory: by.category.map(row), byWake: by.wake.map(row), bySubagentType: by.stype.map(row),
    compactions: foldCompactions(comps), series, bucketSeconds,
    subagents: subs.map((x) => ({ id: x.id, kind: x.kind ?? null, cost: num(x.cost), tokens: num(x.tokens), messages: num(x.messages), started: sec(Date.parse(String(x.started))) })),
  };
}

// ---- chat paging: the caller opens only their own chats, admins too
export async function loadChatPage(id: string, person: string, after: number, limit: number, pc: string | null = null) {
  if (!CHAT_ID.test(id)) return null;
  const [rows, [t]] = await Promise.all([
    query<{ turn: number; ts: string | null; items: unknown }>(
      `select c.turn, to_char(c.ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ts, c.items from chat_turns c
        where c.pc in (select pc from pcs where person = $2) and c.session_id = $1 and c.person = $2 and ($3::text is null or c.pc = $3) and c.turn > $4 order by c.turn limit $5`,
      [id, person, pc, after, limit + 1]),
    query<{ n: number }>(`select count(*)::int n from chat_turns c where c.pc in (select pc from pcs where person = $2) and c.session_id = $1 and c.person = $2 and ($3::text is null or c.pc = $3)`, [id, person, pc]),
  ]);
  if (!rows.length && after <= 0) return null; // shortcut: turns count from 1, so an empty first page means no chat, golden settles it
  const page = rows.slice(0, limit);
  return { turns: page, next: rows.length > limit ? page[page.length - 1].turn : null, total_turns: t.n };
}

// ---- computers
export async function loadPcs(account: string | null | undefined, viewer: Viewer | null) {
  const a = new Args();
  const ids = accountIds(account), named = ids.filter((i) => i !== "unknown");
  const parts = [named.length ? `(p.account = any(${a.add(named)}::text[]) or p.prev_account = any(${a.add(named)}::text[]))` : "", named.length < ids.length ? "p.account is null" : ""].filter(Boolean);
  const where = !account || account === "all" ? "true" : parts.length ? `(${parts.join(" or ")})` : "false"; // a switched PC shows under both accounts
  const own = viewer?.mode === "own" ? ` and p.person = ${a.add(slugOrThrow(viewer.id))}` : "";
  return query<Record<string, unknown>>(
    `select p.pc, p.person, p.client_version, ${iso("p.last_upload_at")} last_upload_at, ${iso("p.last_usage_at")} last_usage_at, ${iso("p.last_limits_at")} last_limits_at,
       p.account, a.email account_email, ${iso("p.account_changed_at")} account_changed_at, pa.email prev_account_email
     from pcs p left join accounts a on a.account = p.account left join accounts pa on pa.account = p.prev_account
     where p.pc not like 'ci:%' and ${where}${ownSql(viewer, "p")}${own} order by p.last_upload_at desc`, a.list);
}

/** The devices that sent answers of one Codex account, with the time of the last one: a PC row names only its Claude account. */
export async function loadToolPcs(account: string, viewer: Viewer | null) {
  const a = new Args();
  const own = viewer?.mode === "own" ? ` and m.person = ${a.add(slugOrThrow(viewer.id))}` : "";
  const acct = a.add(account);
  return query<Record<string, unknown>>(
    `with u as (select m.pc, max(m.ts) last from messages m where m.account = ${acct}${ownSql(viewer)}${own} group by m.pc)
     select p.pc, p.person, p.client_version, ${iso("p.last_upload_at")} last_upload_at, ${iso("u.last")} last_usage_at,
       (select ${iso("max(l.captured_at)")} from limit_snapshots l where l.account = ${acct} and l.pc = p.pc) last_limits_at,
       ${acct}::text account, a.email account_email, null account_changed_at, null prev_account_email
     from u join pcs p on p.pc = u.pc left join accounts a on a.account = ${acct} order by u.last desc`, a.list);
}

/** Row counts per computer and project (the stats route). */
export function loadStatsCounts(viewer: Viewer | null) {
  return query<{ pc: string; project: string | null; messages: number }>(
    `select m.pc, m.project, count(*)::int messages from messages m where true${ownSql(viewer)} group by m.pc, m.project order by messages desc limit 500`);
}

export type Found = { answers: number; sessions: number; tokens: number; first: string | null; last: string | null };
/** What is stored from one computer, Claude and Codex apart. */
export async function loadFound(pc: string, viewer: Viewer | null): Promise<Record<string, (Found & { name: string }) | null>> {
  const whose = `case ${TOOLS.map((t) => (t.prefix ? `when m.account like '${t.prefix}%' then '${t.id}'` : "")).join(" ")} else '${toolOf(null).id}' end`;
  const rows = await query<Found & { tool: string }>(
    `select ${whose} tool, count(*)::int answers, count(distinct m.session_id)::int sessions,
       sum(m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens)::float8 tokens, ${iso("min(m.ts)")} first, ${iso("max(m.ts)")} last
     from messages m where m.pc = $1${ownSql(viewer)} group by 1`, [pc]);
  return Object.fromEntries(TOOLS.map(({ id, name }) => {
    const r = rows.find((x) => x.tool === id);
    return [id, r ? { name, answers: r.answers, sessions: r.sessions, tokens: r.tokens, first: r.first, last: r.last } : null];
  }));
}
