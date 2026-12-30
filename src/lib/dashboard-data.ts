// The SQL behind the dashboard payload that stats.ts does not own: series, tier totals, facet options, wake sources, other drivers, PC usage, calibrations (v4 HelperBranches12).
import { TIERS } from "./tiers";
import { modelKey } from "./model-names";
import { categoryLabel } from "./categories";
import { type Calibration, calibrate } from "./percent";
import { boundEnd, boundStart, hoursBetween } from "./buckets";
import { query } from "./db";
import { CACHE_WRITE_5M_SQL, opusCostSql } from "./pricing";
import { FACETS, NO_PROJECT, type Facet, type FacetOption, type Facets, type FilterState, type SeriesPoint, type Tier, type TierTotals } from "./dashboard-types";
import { acctCond } from "./account-sql";
import { tierOfModel } from "./filters";
import { rootSql, tierOf, wakeKeySql } from "./format";
import { type LimitWindowName, WINDOWS } from "./limit-math";
import { limitHistory } from "./limits";
import { maskPc, maskPerson, ownSql, type Viewer } from "./scope";
import { Args, buildWhere, junkProjects, type Metric as StatMetric, type StatsScope, projectSql } from "./stats";
import { addDays, localDay, normalizeTz } from "./tz";

const TOKENS = "(m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens)";
const MSG = "m.message_id not like '%:advisor:%'";
const ROOT = rootSql("m");
const n = (v: unknown) => Number(v ?? 0);
const zero = () => Object.fromEntries(TIERS.map((t) => [t, 0])) as Record<Tier, number>;

type Sum = Record<string, unknown>;
const sums = `coalesce(sum(m.cost_usd),0)::float8 cost, coalesce(sum(${TOKENS}),0)::float8 tokens, coalesce(sum(m.input_tokens),0)::float8 input,
  coalesce(sum(m.output_tokens),0)::float8 output, coalesce(sum(m.cache_read_tokens),0)::float8 cache_read, coalesce(sum(m.cache_write_tokens),0)::float8 cache_write,
  coalesce(sum(${CACHE_WRITE_5M_SQL}),0)::float8 cache_write_5m, coalesce(sum(m.cache_write_1h_tokens),0)::float8 cache_write_1h,
  coalesce(sum(m.thinking_tokens),0)::float8 thinking, count(*) filter (where ${MSG})::float8 messages`;

/** The totals sums per model tier, each tier through tierOf so unknown names land in other; absent tiers are zero. */
export async function totalsByTier(f: StatsScope): Promise<TierTotals> {
  const a = new Args(), where = await buildWhere(f, a);
  const rows = await query<Sum>(`select m.model_tier tier, sum(m.cost_usd)::float8 cost, sum(${TOKENS})::float8 tokens from messages m where ${where} group by 1`, a.list);
  const out: TierTotals = { cost: zero(), tokens: zero() };
  for (const r of rows) { const t = tierOf(String(r.tier ?? "other")) as Tier; out.cost[t] += n(r.cost); out.tokens[t] += n(r.tokens); }
  return out;
}

/** The same split as full sums rows, one per tier present, biggest spend first (what the dashboard payload lists). */
export async function totalsByTierRows(f: StatsScope) {
  const a = new Args(), where = await buildWhere(f, a);
  const rows = await query<Sum>(
    `select coalesce(m.model_tier, 'other') tier, coalesce(sum(m.cost_usd),0)::float8 cost, coalesce(sum(${TOKENS}),0)::float8 tokens, coalesce(sum(m.input_tokens),0)::float8 input,
       coalesce(sum(m.output_tokens),0)::float8 output, coalesce(sum(m.cache_read_tokens),0)::float8 cache_read, coalesce(sum(m.cache_write_tokens),0)::float8 cache_write,
       coalesce(sum(${CACHE_WRITE_5M_SQL}),0)::float8 cache_write_5m, coalesce(sum(m.cache_write_1h_tokens),0)::float8 cache_write_1h, coalesce(${opusCostSql()},0)::float8 opus_cost
     from messages m where ${where} group by 1 order by cost desc, tier`, a.list);
  return rows.map((r) => ({ tier: String(r.tier), cost: n(r.cost), tokens: n(r.tokens), input: n(r.input), output: n(r.output), cache_read: n(r.cache_read), cache_write: n(r.cache_write),
    cache_write_5m: n(r.cache_write_5m), cache_write_1h: n(r.cache_write_1h), opus_cost: n(r.opus_cost) }));
}

/** Every local day from boundStart(from) to boundEnd(to) - 1 ms. */
export function daysBetween(from: string, to: string, tz = "UTC"): string[] {
  const last = localDay(boundEnd(to, tz) - 1, tz), out: string[] = [];
  for (let d = localDay(boundStart(from, tz), tz); d <= last; d = addDays(d, 1)) out.push(d);
  return out;
}

export type SeriesRow = SeriesPoint & { totalCost: number; totalTokens: number };

/** One point per hour or day of the range; empty buckets are zero. One grouping-sets scan. */
export async function loadSeries(f: StatsScope, by: "hour" | "day", tz: string, range: { from: string; to: string }): Promise<SeriesRow[]> {
  const a = new Args(), where = await buildWhere(f, a), z = normalizeTz(tz);
  const bucket = by === "hour" ? `to_char(date_trunc('hour', m.ts at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:00:00"Z"')` : `to_char(date_trunc('day', m.ts at time zone ${a.add(z)}::text), 'YYYY-MM-DD')`;
  // count(distinct) in the grouped scan sorts every row and spills; a hashed select distinct per bucket does not (a minute and a session root each count once per bucket)
  const from = `from messages m where ${where}`;
  const [rows, sess, act] = await Promise.all([
    query<Sum>(
      `select grouping(b, tier, model) g, b, tier, model, ${sums}
       from (select m.*, ${bucket} b, coalesce(m.model_tier, 'other') tier ${from}) m group by grouping sets ((b, tier, model), (b))`, a.list),
    query<Sum>(`select b, count(*)::int n from (select distinct ${bucket} b, m.pc, ${ROOT} ${from}) x group by b`, a.list),
    query<Sum>(`select b, count(*)::int n from (select distinct ${bucket} b, date_trunc('minute', m.ts at time zone 'UTC') ${from}) x group by b`, a.list),
  ]);
  const sessions = new Map(sess.map((r) => [String(r.b), n(r.n)])), active = new Map(act.map((r) => [String(r.b), n(r.n)]));
  const keys = by === "hour" ? hoursBetween(range.from, range.to, z) : daysBetween(range.from, range.to, z);
  const pts = new Map<string, SeriesRow>(keys.map((t) => [t, { t, cost: {} as Record<Tier, number>, tokens: {} as Record<Tier, number>, models: {}, totalCost: 0, totalTokens: 0, cacheHit: null, sessions: 0, activeMinutes: 0 }]));
  for (const r of rows) {
    const p = pts.get(String(r.b));
    if (!p) continue;
    if (n(r.g) === 0) { const t = tierOf(String(r.tier ?? "other")) as Tier; p.cost[t] = (p.cost[t] ?? 0) + n(r.cost); p.tokens[t] = (p.tokens[t] ?? 0) + n(r.tokens);
      const o = (p.models![modelKey(r.model as string | null)] ??= { cost: 0, tokens: 0 }); o.cost += n(r.cost); o.tokens += n(r.tokens); }
    else {
      const base = n(r.input) + n(r.cache_read) + n(r.cache_write);
      Object.assign(p, { totalCost: n(r.cost), totalTokens: n(r.tokens), sessions: sessions.get(String(r.b)) ?? 0, activeMinutes: active.get(String(r.b)) ?? 0, cacheHit: base > 0 ? n(r.cache_read) / base : null });
    }
  }
  return [...pts.values()];
}

export async function loadWakeSources(f: StatsScope) {
  const a = new Args(), where = await buildWhere(f, a);
  const rows = await query<Sum>(`select ${wakeKeySql("m")} key, sum(${TOKENS})::float8 tokens, sum(m.cost_usd)::float8 cost, count(*) filter (where ${MSG})::float8 messages
    from messages m where ${where} group by 1 order by cost desc, key`, a.list);
  return rows.map((r) => ({ key: String(r.key), tokens: n(r.tokens), cost: n(r.cost), messages: n(r.messages) }));
}

export async function loadOtherDrivers(f: StatsScope, limit = 15) {
  const a = new Args(), where = await buildWhere(f, a);
  const rows = await query<Sum>(`select coalesce(m.detail, '(unknown)') key, sum(${TOKENS})::float8 tokens, sum(m.cost_usd)::float8 cost, count(*) filter (where ${MSG})::float8 messages
    from messages m where ${where} and m.category = 'other' group by 1 order by tokens desc, key limit ${a.add(Math.floor(limit))}`, a.list);
  return rows.map((r) => ({ key: String(r.key), tokens: n(r.tokens), cost: n(r.cost), messages: n(r.messages) }));
}

export async function loadPcUsage(f: StatsScope) {
  const a = new Args(), where = await buildWhere(f, a);
  const rows = await query<Sum>(`select ${maskPc(f.viewer ?? null)} pc, sum(${TOKENS})::float8 tokens, count(distinct date_trunc('minute', m.ts at time zone 'UTC'))::int active_minutes
    from messages m where ${where} and m.pc not like 'ci:%' group by 1 order by tokens desc, pc limit 200`, a.list);
  return rows.map((r) => ({ pc: String(r.pc), tokens: n(r.tokens), active_minutes: n(r.active_minutes) }));
}

// ---- facet options
const FCOL: Record<Facet, string> = { person: "person", pc: "pc", project: "project", category: "category", model: "model", kind: "kind" };

/** Option rows per facet. A facet with a selection is counted without its own filter, so choosing a value never hides its siblings. */
export async function loadFacets(f: StatsScope, names: Record<string, string>, metric: StatMetric = "cost"): Promise<Facets> {
  const selected = FACETS.filter((k) => (f.filters?.[k] ?? []).length > 0);
  const v = f.viewer ?? null, junk = await junkProjects();
  const branch = async (skip?: Facet) => {
    const a = new Args(), where = await buildWhere(f, a, skip), j = a.add(junk);
    const cols = FACETS.map((x) => FCOL[x]);
    const rows = await query<Sum>(
      `with s as (select ${maskPerson(v)} person, ${maskPc(v)} pc, ${projectSql(v, j)} project,
         m.category, m.model, m.agent_kind kind, m.pc rawpc, ${ROOT} root, sum(m.cost_usd) cost, sum(${TOKENS}) tokens
         from messages m where ${where} group by 1,2,3,4,5,6,7,8)
       select grouping(${cols.join(",")}) g, ${cols.join(",")}, sum(cost)::float8 cost, sum(tokens)::float8 tokens, count(distinct (rawpc, root))::int count
       from s group by grouping sets (${cols.map((c) => `(${c})`).join(", ")})`, a.list);
    const by = {} as Record<Facet, Map<string, { cost: number; tokens: number; count: number }>>;
    for (const k of FACETS) by[k] = new Map();
    for (const r of rows) {
      const open = FACETS.filter((_, i) => ((n(r.g) >> (cols.length - 1 - i)) & 1) === 0)[0];
      if (r[open] != null) by[open].set(String(r[open]), { cost: n(r.cost), tokens: n(r.tokens), count: n(r.count) });
    }
    return by;
  };
  const all = await branch();
  const extra = new Map(await Promise.all(selected.map(async (k) => [k, await branch(k)] as const)));
  const out = {} as Facets;
  for (const k of FACETS) {
    const src = (extra.get(k) ?? all)[k], picked = f.filters?.[k] ?? [];
    const opts = new Map(src);
    if (k === "model") opts.delete("<synthetic>");
    for (const p of picked) if (!opts.has(p)) opts.set(p, { cost: 0, tokens: 0, count: 0 });
    out[k] = [...opts].sort(([ka, a], [kb, b]) => (metric === "tokens" ? b.tokens - a.tokens : b.cost - a.cost) || b.count - a.count || ka.localeCompare(kb)).map(([value, x]): FacetOption => ({
      value, count: x.count, cost: x.cost,
      label: k === "category" ? categoryLabel(value) : k === "person" ? names[value] ?? value : value,
      ...(k === "model" ? { tier: tierOfModel(value) } : {}),
    }));
  }
  return out;
}

// ---- calibrations: dollars per 100% of a limit window, from past reports
const LEN_S: Record<LimitWindowName, number> = { five_hour: WINDOWS.five_hour.seconds, seven_day: WINDOWS.seven_day.seconds };
export async function loadCalibrations(account: string, name: LimitWindowName, fromIso: string, toIso: string, scope: Viewer | null): Promise<Calibration[]> {
  // Windows come from the limit history (an early reset cuts one short), live ones included: the history is asked as of the range end plus one window.
  const since = new Date(Date.parse(fromIso) - 30 * 86_400_000).toISOString(), until = new Date(Date.parse(toIso) + LEN_S[name] * 1000).toISOString();
  const wins = (await limitHistory(account, name, since, until, new Date(until), scope)).filter((w) => w.usedPct >= 3).slice(0, 1500);
  if (!wins.length) return [];
  const acct = acctCond(account, "m.account", 3);
  const rows = await query<{ cost: number }>(
    `select coalesce((select sum(m.cost_usd) from messages m where ${acct.sql} and m.ts >= w.s and m.ts <= w.e${ownSql(scope)}), 0)::float8 cost
     from unnest($1::timestamptz[], $2::timestamptz[]) with ordinality w(s, e, i) order by w.i`, [wins.map((w) => w.start), wins.map((w) => w.capturedAt), ...acct.args]);
  return wins.flatMap((w, i) => { const c = calibrate(Date.parse(w.start), Date.parse(w.resetsAt), rows[i].cost, w.usedPct); return c ? [c] : []; });
}
