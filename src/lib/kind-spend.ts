// Opus spend split by who made the call (main, worker, subagent, router) and the baseline snapshot (v4 SpecAlg5). The SQL loaders are at the end.
import { rangeIso } from "./buckets";
import { query } from "./db";
import { spanDays, previousRange, type Range } from "./mechanical";
import { modelKey } from "./model-names";
import { modelTier } from "./pricing";
import { routingWindow } from "./routing-baseline";
import { maskCol, maskPc, maskPerson, maskSessionId, type Viewer } from "./scope";
import { Args, buildWhere } from "./stats";
import type { FilterState } from "./dashboard-types";
import { localDay, normalizeTz } from "./tz";

export const KINDS = ["main", "worker", "subagent", "router"] as const;
export type Kind = (typeof KINDS)[number];
export type KindUsd = Record<Kind, number>;
export type KindShare = Record<Kind, { usd: number; share: number }>;
export type KindRow = { tier: string; kind: Kind; cost_usd: number; calls: number };
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

export const toTier = (model: string | null | undefined) => modelTier(model);
export const toKind = (k: string | null | undefined): Kind => (k === "worker" || k === "subagent" || k === "router" ? k : "main");

export function kindShares(totals: Record<string, Partial<KindUsd>>): KindShare {
  const o = totals.opus ?? {};
  const sum = KINDS.reduce((a, k) => a + (o[k] ?? 0), 0);
  return Object.fromEntries(KINDS.map((k) => [k, { usd: r6(o[k] ?? 0), share: sum > 0 ? (o[k] ?? 0) / sum : 0 }])) as KindShare;
}

export function totalsOf(rows: KindRow[]): Record<string, KindUsd> {
  const out: Record<string, KindUsd> = {};
  for (const r of rows) {
    const t = (out[r.tier] ??= { main: 0, worker: 0, subagent: 0, router: 0 });
    t[r.kind] = r6(t[r.kind] + r.cost_usd);
  }
  return out;
}

export function baselineSnapshot(a: { from: string; to: string; rows: KindRow[]; totals: Record<string, Partial<KindUsd>>; opus_by_kind: KindShare }) {
  const days = spanDays(a);
  const opus = KINDS.reduce((s, k) => s + a.opus_by_kind[k].usd, 0);
  return {
    from: a.from, to: a.to, days, avg_opus_usd_per_day: r6(opus / days),
    avg_by_kind_per_day: Object.fromEntries(KINDS.map((k) => [k, r6(a.opus_by_kind[k].usd / days)])) as KindUsd,
    opus_calls: a.rows.filter((r) => r.tier === "opus").reduce((s, r) => s + r.calls, 0),
    by_tier_kind: a.totals,
  };
}

// ---- loaders (v4 HelperBranches10): aggregate in SQL by day, model and kind, fold the tiers in JS
const TOKENS = "(m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens)";
type Filters = Partial<FilterState>;
/** `models`: the row's tokens per exact model. */
export type DayKindRow = KindRow & { day: string; tokens: number; models: Record<string, number> };

export async function loadRows(range: Range, account: string | null | undefined, scope: Viewer | null, filters?: Filters): Promise<DayKindRow[]> {
  const a = new Args(), tz = normalizeTz(range.tz), [from, to] = rangeIso(range.from, range.to, tz);
  const where = await buildWhere({ from, to, account, filters, viewer: scope }, a);
  const rows = await query<{ day: string; model: string | null; kind: string; calls: number; cost: number; tokens: number }>(
    `select to_char(m.ts at time zone ${a.add(tz)}, 'YYYY-MM-DD') as day, m.model, coalesce(m.agent_kind, 'main') kind, count(*)::int calls,
       coalesce(sum(m.cost_usd),0)::float8 cost, coalesce(sum(${TOKENS}),0)::float8 tokens
     from messages m where ${where} group by 1, 2, 3`, a.list);
  const out = new Map<string, DayKindRow>();
  for (const r of rows) {
    const tier = toTier(r.model), kind = toKind(r.kind), k = `${r.day}|${tier}|${kind}`;
    const o = out.get(k) ?? out.set(k, { day: r.day, tier, kind, cost_usd: 0, calls: 0, tokens: 0, models: {} }).get(k)!, m = modelKey(r.model);
    o.models[m] = (o.models[m] ?? 0) + Number(r.tokens);
    o.calls += Number(r.calls); o.cost_usd = r6(o.cost_usd + Number(r.cost)); o.tokens += Number(r.tokens);
  }
  return [...out.values()].sort((x, y) => x.day.localeCompare(y.day) || x.tier.localeCompare(y.tier) || x.kind.localeCompare(y.kind));
}

/** The 8 worker sessions with the most Opus spend in the range. */
export async function loadOpusWorkers(range: Range, account: string | null | undefined, scope: Viewer | null, filters?: Filters, wire = false) {
  const a = new Args(), tz = normalizeTz(range.tz), [from, to] = rangeIso(range.from, range.to, tz);
  const where = await buildWhere({ from, to, account, filters, viewer: scope }, a);
  // wire (golden): adds the session's project and drops the milliseconds from last_ts; the plain form is what tests/lib/kind-context-load.test.ts expects
  return query<{ pc: string; session_id: string; person: string; project?: string | null; cost_usd: number; calls: number; last_ts: string }>(
    `select ${maskPc(scope, "o.pc", "o.person")} pc, ${maskSessionId(scope, "o.root", "o.pc", "o.person")} session_id, ${maskPerson(scope, "o.person")} person,
       ${wire ? `${maskCol(scope, "s.project", "o.person")} project, ` : ""}round(o.cost::numeric, 6)::float8 cost_usd, o.calls::int calls, to_char(o.last at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS${wire ? "" : ".MS"}"Z"') last_ts
     from (select m.pc, split_part(regexp_replace(m.session_id, '^mr:', ''), '/', 1) root, max(m.person) person, sum(m.cost_usd) cost, count(*) calls, max(m.ts) last
           from messages m where ${where} and m.model ilike '%opus%' group by 1, 2) o
     join sessions s on s.pc = o.pc and s.session_id = o.root and s.agent_kind = 'worker'
     order by o.cost desc limit 8`, a.list);
}

export async function loadBaselines(account: string | null | undefined) {
  const where = account && account !== "all" ? "where account = $1" : "";
  return query(`select id::int id, name, from_day::text from_day, to_day::text to_day, snapshot, created_at from baselines ${where} order by created_at desc, id desc limit 20`, where ? [account] : []);
}

async function period(range: Range, account: string | null | undefined, scope: Viewer | null, filters?: Filters) {
  const rows = await loadRows(range, account, scope, filters), totals = totalsOf(rows);
  return { from: range.from, to: range.to, rows, totals, opus_by_kind: kindShares(totals) };
}
const tzFirst = <T extends { from: string; to: string }>({ from, to, ...rest }: T, tz: string) => ({ from, to, tz, ...rest });

// Wire shape (from golden): the previous period carries no rows; since_routing is the baseline snapshot with the shares up front.
export async function kindSpend(range: Range, account: string | null | undefined, scope: Viewer | null, cutNow?: number | Date, filters?: Filters) {
  const tz = normalizeTz(range.tz), prev = previousRange({ ...range, tz }, cutNow), win = routingWindow(localDay(Date.now(), tz));
  const [cur, opus_workers, previous, routing] = await Promise.all([
    period({ ...range, tz }, account, scope, filters), loadOpusWorkers({ ...range, tz }, account, scope, filters, true),
    period(prev, account, scope, filters), win ? period({ ...win, tz }, account, scope, filters) : null,
  ]);
  const snap = routing ? baselineSnapshot(routing) : null;
  const since_routing = snap && routing && { from: snap.from, to: snap.to, opus_by_kind: routing.opus_by_kind, by_tier_kind: snap.by_tier_kind, opus_calls: snap.opus_calls, avg_opus_usd_per_day: snap.avg_opus_usd_per_day, avg_by_kind_per_day: snap.avg_by_kind_per_day, days: snap.days };
  const { rows: _rows, ...prevBody } = previous;
  return { ...tzFirst(cur, tz), opus_workers, previous: tzFirst(prevBody, tz), baselines: [] as unknown[], since_routing };
}

export async function saveBaseline(account: string, name: string, range: Range, snapshot: unknown) {
  const [row] = await query(
    `insert into baselines (account, name, from_day, to_day, snapshot) values ($1,$2,$3,$4,$5::jsonb)
     returning id::int id, name, from_day::text from_day, to_day::text to_day, snapshot, created_at`,
    [account, name, range.from.slice(0, 10), range.to.slice(0, 10), JSON.stringify(snapshot)], "main");
  return row;
}

export async function deleteBaseline(id: number, account: string): Promise<number> {
  return (await query("delete from baselines where id = $1 and account = $2 returning id", [id, account], "main")).length;
}
