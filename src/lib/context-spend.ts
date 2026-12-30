// Spend on long contexts and the overhead each session carries (v4 SpecAlg5). The SQL loaders are at the end.
import { TIERS } from "./tiers";
import { query } from "./db";
import type { Range } from "./mechanical";
import { modelKey } from "./model-names";
import { costUsd, modelTier } from "./pricing";
import { rangeWhere } from "./range-scope";
import type { Viewer } from "./scope";

/** A call counts as long when its context (input + cache read + cache write) is over the step. */
export const CONTEXT_STEPS = [150_000, 300_000];
export const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
export const toTier = (model: string | null | undefined) => modelTier(model);
const TIER_ORDER: readonly string[] = TIERS;
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

const FIELDS = ["calls", "calls_150k", "calls_300k", "usd", "usd_150k", "usd_300k", "tokens", "tokens_150k", "tokens_300k", "cache_read_tokens", "cache_write_tokens"] as const;
export type CtxRow = { day: string; tier: string } & Record<(typeof FIELDS)[number], number>;
export function totalsOf(rows: CtxRow[]): Record<string, Record<(typeof FIELDS)[number], number>> {
  const out: Record<string, Record<(typeof FIELDS)[number], number>> = {};
  for (const r of rows) {
    const t = (out[r.tier] ??= Object.fromEntries(FIELDS.map((f) => [f, 0])) as Record<(typeof FIELDS)[number], number>);
    for (const f of FIELDS) t[f] = r6(t[f] + Number(r[f]));
  }
  return out;
}

type Raw = { part: "all" | "tier" | "day"; day: string | null; tier: string | null; median: number | string | null; p90: number | string | null; sessions: number | string };
type CallMedian = { tier: string | null; median: number | string | null };
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const rnd = (v: number | null) => (v === null ? null : Math.round(v));
const shareOf = (m: number | null, c: number | null) => (m !== null && c !== null && c > 0 ? m / c : null);

export function foldOverhead(raw: Raw[], callMedians: CallMedian[]) {
  const all = raw.find((r) => r.part === "all");
  const callOf = (tier: string | null) => numOrNull(callMedians.find((c) => (tier === null ? c.tier === null : c.tier !== null && toTier(c.tier) === tier))?.median);
  const median = numOrNull(all?.median), callRaw = callOf(null), call_median = rnd(callRaw);
  const tiers = new Map<string, { tier: string; sessions: number; median: number | null; p90: number | null }>();
  for (const r of raw) {
    if (r.part !== "tier") continue;
    const tier = toTier(r.tier), sessions = Number(r.sessions), cur = tiers.get(tier);
    if (!cur || sessions > cur.sessions) tiers.set(tier, { tier, sessions, median: numOrNull(r.median), p90: numOrNull(r.p90) });
  }
  const by_tier = [...tiers.values()].sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier)).map((t) => {
    const cm = callOf(t.tier);
    return { tier: t.tier, sessions: t.sessions, median: rnd(t.median), p90: rnd(t.p90), call_median: rnd(cm), share: shareOf(t.median, cm) };
  });
  const by_day = raw.filter((r) => r.part === "day" && r.day && r.median !== null)
    .map((r) => ({ day: r.day!, tier: toTier(r.tier), sessions: Number(r.sessions), median: rnd(numOrNull(r.median)), p90: rnd(numOrNull(r.p90 ?? r.median)) }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.tier.localeCompare(b.tier));
  return { sessions: Number(all?.sessions ?? 0), median: rnd(median), p90: rnd(numOrNull(all?.p90)), call_median, share: shareOf(median, callRaw), by_day, by_tier };
}

// ---- loaders (v4 HelperBranches10): every figure is aggregated in SQL over the same window
const CTX = "(m.input_tokens + m.cache_read_tokens + m.cache_write_tokens)";

/** Rows per day and model family, or per day and exact model (then `tier` holds the model key). */
export async function loadRows(range: Range, account: string | null | undefined, scope: Viewer | null, exact = false): Promise<CtxRow[]> {
  return foldRows(await rawRows(range, account, scope), exact ? modelKey : toTier);
}
async function rawRows(range: Range, account: string | null | undefined, scope: Viewer | null) {
  const { where, args } = rangeWhere(range, account, scope);
  const step = (n: number, sfx: string) => {
    const f = `filter (where ${CTX} > ${n})`;
    return `count(*) ${f} calls${sfx}, coalesce(sum(m.cost_usd) ${f},0)::float8 usd${sfx}, coalesce(sum(${CTX} + m.output_tokens) ${f},0)::float8 tokens${sfx}`;
  };
  return query<Record<string, string | number | null>>(
    `select to_char(m.ts at time zone $3, 'YYYY-MM-DD') as day, m.model, count(*) calls, coalesce(sum(m.cost_usd),0)::float8 usd, coalesce(sum(${CTX} + m.output_tokens),0)::float8 tokens,
       ${step(150_000, "_150k")}, ${step(300_000, "_300k")},
       coalesce(sum(m.cache_read_tokens),0)::float8 cache_read_tokens, coalesce(sum(m.cache_write_tokens),0)::float8 cache_write_tokens
     from messages m where ${where} group by 1, 2`, args);
}
function foldRows(rows: Record<string, string | number | null>[], keyOf: (model: string | null) => string): CtxRow[] {
  const out = new Map<string, CtxRow>();
  for (const r of rows) {
    const tier = keyOf(r.model as string | null), k = `${r.day}|${tier}`;
    const o = out.get(k) ?? out.set(k, { day: String(r.day), tier, ...Object.fromEntries(FIELDS.map((f) => [f, 0])) } as CtxRow).get(k)!;
    for (const f of FIELDS) o[f] = r6(o[f] + Number(r[f] ?? 0));
  }
  return [...out.values()].sort((a, b) => a.day.localeCompare(b.day) || a.tier.localeCompare(b.tier));
}

/** The first call of each worker session in the range: how much context a worker starts with. */
export async function loadWorkerStart(range: Range, account: string | null | undefined, scope: Viewer | null) {
  const { where, args } = rangeWhere(range, account, scope);
  const rows = await query<{ day: string | null; median: number | null; sessions: number }>(
    `with f as (select distinct on (m.pc, m.session_id) to_char(m.ts at time zone $3, 'YYYY-MM-DD') as day, ${CTX} ctx
                from messages m where ${where} and m.agent_kind = 'worker' order by m.pc, m.session_id, m.ts)
     select day, percentile_cont(0.5) within group (order by ctx)::float8 median, count(*)::int sessions from f group by grouping sets ((day), ())`, args);
  const all = rows.find((r) => r.day === null);
  const by_day = rows.filter((r) => r.day !== null).map((r) => ({ day: r.day!, median: Math.round(Number(r.median)), sessions: Number(r.sessions) })).sort((a, b) => a.day.localeCompare(b.day));
  return { median: all?.median == null ? null : Math.round(Number(all.median)), sessions: by_day.reduce((s, d) => s + d.sessions, 0), by_day };
}

/** The context every main session starts with, against the median call. */
export async function loadOverhead(range: Range, account: string | null | undefined, scope: Viewer | null) {
  const { where, args } = rangeWhere(range, account, scope);
  const [raw, calls] = await Promise.all([
    query<Parameters<typeof foldOverhead>[0][number]>(
      `with f as (select distinct on (m.pc, m.session_id) to_char(m.ts at time zone $3, 'YYYY-MM-DD') as day, coalesce(m.model_tier, 'other') model, ${CTX} ctx
                  from messages m where ${where} and coalesce(m.agent_kind, 'main') = 'main' and m.session_id not like '%/%' order by m.pc, m.session_id, m.ts)
       select case when day is not null and model is not null then 'day' when model is not null then 'tier' else 'all' end part, day, model tier,
         percentile_cont(0.5) within group (order by ctx)::float8 median, percentile_cont(0.9) within group (order by ctx)::float8 p90, count(*)::int sessions
       from f group by grouping sets ((day, model), (model), ())`, args),
    query<{ tier: string | null; median: number }>(
      `select coalesce(m.model_tier, 'other') tier, percentile_cont(0.5) within group (order by ${CTX})::float8 median from messages m where ${where} group by grouping sets ((coalesce(m.model_tier, 'other')), ())`, args),
  ]);
  return foldOverhead(raw, calls);
}

/** Calls whose model differs from the previous call of the same session: the cache written again at write price instead of read price. */
export async function loadSwitches(range: Range, account: string | null | undefined, scope: Viewer | null) {
  const { where, args } = rangeWhere(range, account, scope);
  const rows = await query<{ model: string | null; calls: number; write_tokens: number }>(
    `select model, count(*)::int calls, coalesce(sum(w),0)::float8 write_tokens from (
       select m.model, m.cache_write_tokens w, lag(m.model) over (partition by m.pc, m.session_id order by m.ts) prev from messages m where ${where}) t
     where prev is not null and model is distinct from prev group by model`, args);
  const by = new Map<string, { tier: string; calls: number; write_tokens: number; recache_usd: number; extra_usd: number }>();
  for (const r of rows) {
    const tier = toTier(r.model), w = Number(r.write_tokens), re = costUsd(r.model, { cache_write_tokens: w }), rd = costUsd(r.model, { cache_read_tokens: w });
    const o = by.get(tier) ?? by.set(tier, { tier, calls: 0, write_tokens: 0, recache_usd: 0, extra_usd: 0 }).get(tier)!;
    o.calls += Number(r.calls); o.write_tokens += w; o.recache_usd += r6(re); o.extra_usd += r6(re - rd);
  }
  return [...by.values()].map((o) => ({ ...o, recache_usd: r6(o.recache_usd), extra_usd: r6(o.extra_usd) })).sort((a, b) => b.recache_usd - a.recache_usd);
}

// shortcut: response keys follow the UI frame names (rows, totals, worker_start, switches, overhead), golden settles the rest
export async function contextSpend(range: Range, account: string | null | undefined, scope: Viewer | null) {
  const [raw, worker_start, switches, overhead] = await Promise.all([rawRows(range, account, scope), loadWorkerStart(range, account, scope), loadSwitches(range, account, scope), loadOverhead(range, account, scope)]);
  const rows = foldRows(raw, toTier);
  return { from: range.from, to: range.to, tz: range.tz ?? "UTC", rows, totals: totalsOf(rows), models: totalsOf(foldRows(raw, modelKey)), worker_start, switches, overhead };
}
