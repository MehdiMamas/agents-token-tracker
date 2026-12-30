// CI usage: upload validation, the idempotent store, per-workflow folding, source binding and coverage (v4 HelperBranches12).
import { modelKey } from "./model-names";
import { query } from "./db";
import { BadRequest } from "./errors";
import { normalize, upsert } from "./ingest";
import { modelTier } from "./pricing";
import { acctCond } from "./account-sql";
import { rangeIso } from "./buckets";
import { UNKNOWN_PC, ownSql, type Viewer } from "./scope";

export const CI_PREFIX = "ci:";
export const ciPc = (repo: string, credential: string) => `${CI_PREFIX}${repo}#${credential}`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max = 200): string | null => (v === null || v === undefined || v === "" ? null : String(v).slice(0, max));
const req = (v: unknown, field: string, max: number) => text(v, max) ?? (() => { throw new BadRequest(`missing ${field}`); })();
const whole = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
const iso = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isNaN(t) ? null : new Date(t).toISOString(); };

const TOKENS = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"] as const;
export type CiModels = Record<string, Record<(typeof TOKENS)[number], number>>;

export function normalizeCi(person: string, body: unknown) {
  if (!isObj(body)) throw new BadRequest("body must be a JSON object");
  const repo = req(body.repo, "repo", 140), run_id = req(body.run_id, "run_id", 40), job = req(body.job, "job", 120);
  const credential = text(body.credential, 100) ?? "";
  const now = Date.now();
  const finished = iso(body.finished_at) ?? iso(body.started_at) ?? new Date(now).toISOString();
  const duration_ms = whole(body.duration_ms);
  const started = iso(body.started_at) ?? new Date(Date.parse(finished) - (duration_ms || 60_000)).toISOString();
  const attempt = whole(body.attempt) || 1;
  const workflow = text(body.workflow, 200) ?? "(unnamed)";
  const cost = Number(body.total_cost_usd);
  let models: CiModels = {};
  if (isObj(body.models)) {
    for (const [name, u] of Object.entries(body.models).slice(0, 20)) {
      const o = isObj(u) ? u : {};
      models[name.slice(0, 100)] = { input_tokens: whole(o.input_tokens), output_tokens: whole(o.output_tokens), cache_read_tokens: whole(o.cache_read_tokens), cache_write_tokens: whole(o.cache_write_tokens) };
    }
  }
  const names = Object.keys(models);
  const usage_known = body.usage_known !== false && names.length > 0;
  if (!usage_known) models = {};
  const pc = ciPc(repo, credential);
  const sid = `ci:${repo}:${run_id}:${attempt}:${job}`;
  const n = normalize(person, {
    pc, client_version: "ci",
    sessions: usage_known ? [{ session_id: sid, project: repo, branch: workflow, category: "ci", first_ts: started, last_ts: finished, message_count: names.length }] : [],
    messages: usage_known ? Object.entries(models).map(([m, u]) => ({ message_id: `${sid}:${m}`, session_id: sid, ts: finished, model: m, turn: 0, category: "ci", project: repo, branch: workflow, ...u })) : [],
  }, { allowCi: true });
  const run = {
    repo, run_id, attempt, job, workflow, pc, credential, person, run_url: text(body.run_url, 400), actor: text(body.actor, 100),
    runner_os: text(body.runner_os, 20), event: text(body.event, 40), started_at: started, finished_at: finished, duration_ms,
    num_turns: whole(body.num_turns), total_cost_usd: Number.isFinite(cost) ? Math.max(0, cost) : 0, usage_known, conclusion: text(body.conclusion, 30), models,
  };
  return { run, n };
}

export async function upsertCi(person: string, body: unknown) {
  const { run, n } = normalizeCi(person, body);
  await upsert(person, n);
  await query(
    `insert into ci_runs (repo, run_id, attempt, job, workflow, pc, credential, person, run_url, actor, runner_os, event, started_at, finished_at, duration_ms, num_turns, total_cost_usd, usage_known, conclusion, models)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb)
     on conflict (repo, run_id, attempt, job) do update set workflow = excluded.workflow, pc = excluded.pc, credential = excluded.credential, person = excluded.person,
       run_url = excluded.run_url, actor = excluded.actor, runner_os = excluded.runner_os, event = excluded.event, started_at = excluded.started_at, finished_at = excluded.finished_at,
       duration_ms = excluded.duration_ms, num_turns = excluded.num_turns, total_cost_usd = excluded.total_cost_usd, usage_known = excluded.usage_known,
       conclusion = excluded.conclusion, models = excluded.models, updated_at = now()
     where excluded.usage_known or not ci_runs.usage_known`,
    [run.repo, run.run_id, run.attempt, run.job, run.workflow, run.pc, run.credential, run.person, run.run_url, run.actor, run.runner_os, run.event, run.started_at, run.finished_at,
      run.duration_ms, run.num_turns, run.total_cost_usd, run.usage_known, run.conclusion, JSON.stringify(run.models)],
    "main",
  );
  return { run: `${run.repo}#${run.run_id}/${run.attempt}`, usage_known: run.usage_known, models: Object.keys(run.models).length };
}

export function tokensByTier(models: CiModels | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, u] of Object.entries(models ?? {})) {
    const t = modelTier(name) ?? "other";
    out[t] = (out[t] ?? 0) + TOKENS.reduce((s, k) => s + (Number(u[k]) || 0), 0);
  }
  return out;
}

export function tokensByModel(models: CiModels | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, u] of Object.entries(models ?? {})) out[modelKey(name)] = (out[modelKey(name)] ?? 0) + TOKENS.reduce((s, k) => s + (Number(u[k]) || 0), 0);
  return out;
}

export type CiRow = {
  repo: string; run_id: string; attempt: number; job: string; workflow: string; credential: string; run_url: string | null; usage_known: boolean;
  conclusion: string | null; models: CiModels | null; duration_ms: number | string; total_cost_usd: number | string; started_at: string | null;
};
export function foldCi(rows: CiRow[], recentLimit = 25) {
  const by = new Map<string, { repo: string; workflow: string; runs: number; unknown_runs: number; duration_ms: number; cost_usd: number; tokens: Record<string, number> }>();
  for (const r of rows) {
    const k = `${r.repo}\u0000${r.workflow}`;
    const w = by.get(k) ?? { repo: r.repo, workflow: r.workflow, runs: 0, unknown_runs: 0, duration_ms: 0, cost_usd: 0, tokens: {} };
    by.set(k, w);
    w.runs++;
    if (!r.usage_known) w.unknown_runs++;
    w.duration_ms += Number(r.duration_ms);
    w.cost_usd += Number(r.total_cost_usd) || 0;
    for (const [t, n] of Object.entries(tokensByTier(r.models))) w.tokens[t] = (w.tokens[t] ?? 0) + n;
  }
  const total = (t: Record<string, number>) => Object.values(t).reduce((a, b) => a + b, 0);
  const workflows = [...by.values()].sort((a, b) => total(b.tokens) - total(a.tokens) || b.duration_ms - a.duration_ms);
  const recent = [...rows].sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? "")).slice(0, recentLimit)
    .map((r) => ({ repo: r.repo, workflow: r.workflow, job: r.job, run_id: r.run_id, attempt: r.attempt, run_url: r.run_url, started_at: r.started_at, duration_ms: Number(r.duration_ms),
      usage_known: r.usage_known, conclusion: r.conclusion, credential: r.credential, tokens: tokensByTier(r.models), models: tokensByModel(r.models) }));
  return { workflows, recent };
}

/** Points a CI source at an account (null = back to unknown) and moves its messages along. */
export async function bindCiSource(pc: string, account: string | null): Promise<number> {
  if (!pc.startsWith(CI_PREFIX)) throw new BadRequest("not a CI source");
  const [row] = await query<{ pc: string }>("select pc from pcs where pc = $1", [pc], "main");
  if (!row) throw new BadRequest("unknown CI source");
  await query("update pcs set account = $2 where pc = $1", [pc, account], "main");
  const moved = await query<{ n: number }>("with m as (update messages set account = $2 where pc = $1 returning 1) select count(*)::int as n from m", [pc, account], "main");
  return moved[0]?.n ?? 0;
}

export function normalizeCoverage(body: unknown) {
  if (!isObj(body)) throw new BadRequest("body must be a JSON object");
  if (!Array.isArray(body.workflows)) throw new BadRequest("missing workflows");
  const workflows = body.workflows.slice(0, 200).map((raw) => {
    const w = isObj(raw) ? raw : {};
    return {
      repo: req(w.repo, "repo", 140), workflow: req(w.workflow, "workflow", 200),
      patterns: Array.isArray(w.patterns) ? w.patterns.slice(0, 10).map((p) => String(p).slice(0, 60)) : [],
      reports: w.reports === true, runs: whole(w.runs),
      missing_runs: (Array.isArray(w.missing_runs) ? w.missing_runs : []).slice(0, 50).map((m) => {
        const o = isObj(m) ? m : {};
        return { run_id: req(o.run_id, "run_id", 40), attempt: whole(o.attempt) || 1, url: text(o.url, 400) };
      }),
    };
  });
  return {
    scanned_at: iso(body.scanned_at) ?? new Date().toISOString(), days: whole(body.days) || 7, workflows,
    reporting: workflows.filter((w) => w.reports).length, total: workflows.length, missing: workflows.reduce((s, w) => s + w.missing_runs.length, 0),
    unreadable: Array.isArray(body.unreadable) ? body.unreadable.slice(0, 50).map((u) => String(u).slice(0, 300)) : [],
  };
}

export async function saveCoverage(body: unknown) {
  const c = normalizeCoverage(body);
  await query(
    `insert into ci_coverage (id, snapshot, scanned_at) values (1, $1::jsonb, $2) on conflict (id) do update set snapshot = excluded.snapshot, scanned_at = excluded.scanned_at`,
    [JSON.stringify(c), c.scanned_at], "main",
  );
  return c;
}
export async function loadCoverage(): Promise<ReturnType<typeof normalizeCoverage> | null> {
  const [r] = await query<{ snapshot: ReturnType<typeof normalizeCoverage> }>("select snapshot from ci_coverage where id = 1", [], "main");
  return r?.snapshot ?? null;
}
export function recentCiRuns(days: number) {
  const d = Math.min(60, Math.max(1, Math.floor(days) || 1));
  return query<{ repo: string; run_id: string; attempt: number }>(
    "select distinct repo, run_id, attempt from ci_runs where started_at >= now() - ($1::int * interval '1 day') limit 20000", [d], "main",
  );
}

export const CI_FACETS = ["person", "pc"] as const;
const UNKNOWN_REPO = "Unknown repo";
const RUN_CAP = 20_000;

/** CI sources (one per ci: PC with its run counts) and the folded runs of a range; an own-mode viewer sees other people's rows without names. */
export async function loadCi(account: string | null | undefined, from: string, to: string, v: Viewer | null, tz = "UTC", filters?: Partial<Record<(typeof CI_FACETS)[number], string[]>>) {
  const [lo, hi] = rangeIso(from, to, tz);
  const args: unknown[] = [lo, hi];
  const acct = acctCond(account, "p.account", 3);
  args.push(...acct.args);
  const facet = (col: string) => CI_FACETS.map((f) => {
    const vals = filters?.[f] ?? [];
    if (!vals.length) return "";
    args.push(vals);
    return ` and ${col}.${f} = any($${args.length}::text[])`;
  }).join("");
  const scope = `${acct.sql}${ownSql(v, "p")}`;
  const runFacets = facet("r");
  const srcAcct = acctCond(account, "p.account", 1);
  type Src = { runs: number; last_run: string | null; workflows: string[]; actors: string[]; events: string[]; runner_os: string[]; last_run_url: string | null };
  const [sources, runs] = await Promise.all([
    // a source counts every run it ever sent (golden); with no account given only account-bound sources feed the folded range below
    query<Src & { pc: string; person: string | null; account: string | null }>(
      `select p.pc, max(p.person) person, p.account, count(r.run_id)::int runs, to_char(max(r.started_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') last_run,
         coalesce(array_agg(distinct r.workflow) filter (where r.workflow is not null), '{}') workflows,
         coalesce(array_agg(distinct r.actor) filter (where r.actor is not null), '{}') actors,
         coalesce(array_agg(distinct r.event) filter (where r.event is not null), '{}') events,
         coalesce(array_agg(distinct r.runner_os) filter (where r.runner_os is not null), '{}') runner_os,
         (array_agg(r.run_url order by r.started_at desc) filter (where r.run_url is not null))[1] last_run_url
       from pcs p left join ci_runs r on r.pc = p.pc
       where p.pc like 'ci:%' and ${srcAcct.sql}${ownSql(v, "p")} group by p.pc, p.account order by max(r.started_at) desc nulls last, p.pc limit 500`, srcAcct.args),
    query<CiRow & { person: string }>(
      `select r.repo, r.run_id, r.attempt, r.job, r.workflow, r.credential, r.run_url, r.usage_known, r.conclusion, r.models, r.duration_ms::float8 duration_ms,
         r.total_cost_usd, r.person, to_char(r.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') started_at
       from ci_runs r join pcs p on p.pc = r.pc
       where r.started_at >= $1::timestamptz and r.started_at < $2::timestamptz and ${account == null ? "p.account is not null and " : ""}${scope}${runFacets} order by r.started_at desc limit ${RUN_CAP}`, args),
  ]);
  const masked = v?.mode === "own";
  const hide = (person: string | null) => masked && person !== v.id;
  const outRuns = runs.map(({ person, ...r }) => hide(person)
    ? { ...r, repo: UNKNOWN_REPO, workflow: UNKNOWN_REPO, credential: "", job: "", run_id: "", run_url: null }
    : r);
  const outSources = sources.map(({ person, pc, account: acc, runs: n, last_run, workflows, actors, events, runner_os, last_run_url }) => {
    const [repo, credential] = pc.slice(CI_PREFIX.length).split("#");
    const tail = { runs: n, last_run, workflows, actors, events, runner_os, last_run_url };
    return hide(person)
      ? { pc: UNKNOWN_PC, repo: UNKNOWN_REPO, credential: "", account: null, ...tail, workflows: [], actors: [], last_run_url: null }
      : { pc, repo, credential: credential ?? "", account: acc, ...tail };
  });
  // shortcut: a source's person is its pcs row's person (a CI pc has one), golden settles the exact owner column
  return { sources: outSources, ...foldCi(outRuns), coverage: masked ? null : await loadCoverage() };
}
