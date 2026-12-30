// Mechanical work on pricier models: what it cost and what Haiku would have cost (v4 SpecAlg6). The SQL loaders are at the end.
import { boundEnd, boundStart, elapsedPrev, hoursBetween, prevBounds, spanHours } from "./buckets";
import { isBound } from "./buckets";
import { addDays, localDay, normalizeTz } from "./tz";
import { query } from "./db";
import { priceFor } from "./pricing";
import { rangeWhere } from "./range-scope";
import { maskCol, maskPc, maskPerson, maskSessionId, type Viewer } from "./scope";

export const MECHANICAL_CATEGORIES = ["tests", "ci-wait", "git/PR", "lookup"];
export const PRICIER_TIERS = ["opus", "sonnet", "haiku"] as const;
export const HAIKU_COST_TARGET = { min: 5, max: 10 };
export const HAIKU_JOBS_TARGET = 30;
export const HOURLY_MAX_DAYS = 2;
export const TOP_SESSIONS = 8;
export const DEFAULT_DAYS = 7;
export const MAX_DAYS = 90;
export const MAX_RANGE_DAYS = 366;
const HAIKU_MODEL = "claude-haiku-5-5";
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

export const isMechanicalCategory = (c: string | null | undefined) => !!c && MECHANICAL_CATEGORIES.includes(c);
export type Tier = (typeof PRICIER_TIERS)[number];
export function tierOfModelId(model: string | null | undefined): Tier | null {
  const m = (model ?? "").toLowerCase();
  return (["opus", "sonnet", "haiku"] as const).find((t) => m.includes(t)) ?? null;
}
/** Accepts a tier name or a model id. */
export const isMechanicalOnPricier = (modelOrTier: string | null | undefined, category: string | null | undefined) => {
  const t = tierOfModelId(modelOrTier);
  return (t === "opus" || t === "sonnet") && isMechanicalCategory(category);
};

type Tokens = { input: number; output: number; cache_read: number; cache_write_5m: number; cache_write_1h: number };
export function haikuCost(t: Tokens, o: { long?: boolean; fast?: boolean } = {}): number {
  const p = priceFor(HAIKU_MODEL)!;
  const i = o.long ? p.longInput! : p.input, out = o.long ? p.longOutput! : p.output, rd = o.long ? p.longCacheRead! : p.cacheRead;
  const usd = (t.input * i + t.cache_write_5m * i * 1.25 + t.cache_write_1h * i * 2 + t.cache_read * rd + t.output * out) / 1e6;
  return o.fast ? usd * 2 : usd;
}
export const savedIfHaiku = (billed: number, haiku: number) => Math.max(0, billed - haiku);

export type SpendGroup = Tokens & { day: string; person: string | null; pc: string; model: string; category: string | null; fast: boolean; long: boolean; cost: number; calls: number; tokens: number };
export function buildSpend(_from: string, _to: string, groups: SpendGroup[]) {
  const rows = new Map<string, { day: string; person: string | null; pc: string; model: string; category: string; cost_usd: number; calls: number; tokens: number; saved_if_haiku_usd: number }>();
  const totals = { opus_usd: 0, sonnet_usd: 0, haiku_usd: 0, saved_if_haiku_usd: 0 };
  for (const g of groups) {
    const tier = tierOfModelId(g.model);
    if (!tier || !isMechanicalCategory(g.category)) continue;
    const saved = tier === "haiku" ? 0 : savedIfHaiku(g.cost, haikuCost(g, g));
    const k = JSON.stringify([g.day, g.person, g.pc, g.model, g.category]);
    const r = rows.get(k) ?? { day: g.day, person: g.person, pc: g.pc, model: g.model, category: g.category!, cost_usd: 0, calls: 0, tokens: 0, saved_if_haiku_usd: 0 };
    r.cost_usd += g.cost; r.calls += g.calls; r.tokens += g.tokens; r.saved_if_haiku_usd += saved;
    rows.set(k, r);
    totals[`${tier}_usd`] += g.cost; totals.saved_if_haiku_usd += saved;
  }
  const out = [...rows.values()].map((r) => ({ ...r, cost_usd: r6(r.cost_usd), saved_if_haiku_usd: r6(r.saved_if_haiku_usd) }))
    .sort((a, b) => a.day.localeCompare(b.day) || b.cost_usd - a.cost_usd || a.model.localeCompare(b.model));
  return { rows: out, totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, r6(v)])) as typeof totals };
}
export function tokensByPricierTier(rows: { model: string; tokens: number }[]) {
  const sum: Record<string, number> = {};
  for (const r of rows) { const t = tierOfModelId(r.model); if (t) sum[t] = (sum[t] ?? 0) + r.tokens; }
  return PRICIER_TIERS.filter((t) => sum[t] > 0).map((tier) => ({ tier, value: sum[tier] }));
}

const ROLES = ["main", "worker", "subagent"] as const;
export type Role = (typeof ROLES)[number];
export const roleOf = (k: string | null | undefined): Role => (k === "worker" || k === "subagent" ? k : "main");
type RoleGroup = Tokens & { role: string | null; model: string; fast: boolean; long: boolean; cost: number };
export function buildRoles(cur: RoleGroup[], prev: RoleGroup[]) {
  const rows = new Map<string, { role: Role; tier: Tier; cost_usd: number; saved_if_haiku_usd: number; prev_cost_usd: number }>();
  const row = (g: RoleGroup) => {
    const role = roleOf(g.role), tier = tierOfModelId(g.model);
    if (!tier) return null;
    const k = `${role}/${tier}`;
    return rows.get(k) ?? rows.set(k, { role, tier, cost_usd: 0, saved_if_haiku_usd: 0, prev_cost_usd: 0 }).get(k)!;
  };
  for (const g of cur) {
    const r = row(g);
    if (!r) continue;
    r.cost_usd += g.cost;
    if (r.tier !== "haiku") r.saved_if_haiku_usd += savedIfHaiku(g.cost, haikuCost(g, g));
  }
  for (const g of prev) { const r = row(g); if (r) r.prev_cost_usd += g.cost; }
  return [...rows.values()].map((r) => ({ ...r, cost_usd: r6(r.cost_usd), saved_if_haiku_usd: r6(r.saved_if_haiku_usd), prev_cost_usd: r6(r.prev_cost_usd) }))
    .sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || PRICIER_TIERS.indexOf(a.tier) - PRICIER_TIERS.indexOf(b.tier));
}

type ShareGroup = { role: string | null; tier: string | null; cost: number; jobs: number };
export function buildSharePeriod(groups: ShareGroup[]) {
  const p = { haiku_usd: 0, total_usd: 0, haiku_jobs: 0, helper_jobs: 0, opus_helper_jobs: 0 };
  for (const g of groups) {
    p.total_usd += g.cost;
    if (g.tier === "haiku") p.haiku_usd += g.cost;
    const role = roleOf(g.role);
    if (role === "main") continue;
    p.helper_jobs += g.jobs;
    if (g.tier === "haiku") p.haiku_jobs += g.jobs;
    if (g.tier === "opus") p.opus_helper_jobs += g.jobs;
  }
  return { ...p, haiku_usd: r6(p.haiku_usd), total_usd: r6(p.total_usd) };
}
export const buildHaikuShare = (cur: ShareGroup[], prev: ShareGroup[]) => ({
  current: buildSharePeriod(cur), previous: buildSharePeriod(prev),
  target: { cost_min_pct: HAIKU_COST_TARGET.min, cost_max_pct: HAIKU_COST_TARGET.max, jobs_pct: HAIKU_JOBS_TARGET },
});
export const sharePct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : null);
export const bandOf = (pct: number | null) => (pct === null ? null : pct < HAIKU_COST_TARGET.min ? "under" : pct > HAIKU_COST_TARGET.max ? "over" : "in");
export const changePct = (cur: number, prev: number) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null);

export function parseDays(v: string | null | undefined): number {
  if (v === null || v === undefined) return DEFAULT_DAYS;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_DAYS) : DEFAULT_DAYS;
}
export type Range = { from: string; to: string; tz?: string };
export function dayRange(days: number, now: number | Date, tz = "UTC"): Required<Range> {
  const to = localDay(+now, tz);
  return { from: addDays(to, -(days - 1)), to, tz };
}
export function parseRange(params: URLSearchParams, now: number | Date = Date.now()): Required<Range> | { error: string } {
  const tz = normalizeTz(params.get("tz"));
  const from = params.get("from"), to = params.get("to");
  if (from === null && to === null) return dayRange(parseDays(params.get("days")), now, tz);
  if (!isBound(from) || !isBound(to)) return { error: "from and to must both be YYYY-MM-DD or YYYY-MM-DDTHH" };
  if (boundStart(from, tz) >= boundEnd(to, tz)) return { error: "from is after to" };
  if (spanHours(from, to, tz) / 24 > MAX_RANGE_DAYS) return { error: `range is longer than ${MAX_RANGE_DAYS} days` };
  return { from, to, tz };
}
export const spanDays = (r: Range) => spanHours(r.from, r.to, r.tz) / 24;
/** The range just before; with cutNow, cut to the same elapsed share so a running range compares like for like. */
export function previousRange(r: Range, cutNow?: number | Date): Range {
  const p = cutNow === undefined ? prevBounds(r.from, r.to, r.tz) : elapsedPrev(r.from, r.to, cutNow, r.tz);
  return { ...p, tz: r.tz };
}

type SessionGroup = { pc: string; session_id: string; person: string | null; project: string | null; tier: string; cost: number; calls: number; tokens: number; last_ts: string };
export function foldSessions(groups: SessionGroup[], limit = TOP_SESSIONS) {
  const map = new Map<string, { pc: string; session_id: string; person: string | null; project: string | null; cost_usd: number; calls: number; tokens: number; last_ts: string; models: { tier: string; cost_usd: number; tokens: number; calls: number }[] }>();
  for (const g of groups) {
    if (!(PRICIER_TIERS as readonly string[]).includes(g.tier)) continue;
    const k = JSON.stringify([g.pc, g.session_id]);
    const s = map.get(k) ?? map.set(k, { pc: g.pc, session_id: g.session_id, person: g.person, project: g.project, cost_usd: 0, calls: 0, tokens: 0, last_ts: g.last_ts, models: [] }).get(k)!;
    s.cost_usd += g.cost; s.calls += g.calls; s.tokens += g.tokens;
    if (g.last_ts > s.last_ts) s.last_ts = g.last_ts;
    s.models.push({ tier: g.tier, cost_usd: r6(g.cost), tokens: g.tokens, calls: g.calls });
  }
  return [...map.values()].map((s) => ({ ...s, cost_usd: r6(s.cost_usd), models: s.models.sort((a, b) => b.tokens - a.tokens) }))
    .sort((a, b) => b.cost_usd - a.cost_usd).slice(0, limit);
}

export type Bucket = { key: string; opus: number; opusTokens: number; sonnet: number; sonnetTokens: number; haiku: number; haikuTokens: number };
const empty = (key: string): Bucket => ({ key, opus: 0, opusTokens: 0, sonnet: 0, sonnetTokens: 0, haiku: 0, haikuTokens: 0 });
function add(b: Bucket, tier: Tier, cost: number, tokens: number) { b[tier] += cost; b[`${tier}Tokens`] += tokens; }
export function chartBuckets(
  d: Range & { rows: { day: string; model: string; cost_usd: number; tokens: number }[]; hourly: { hour: string; tier: string; cost_usd: number; tokens: number }[] | null },
  now: number | Date = Date.now(),
): { unit: "hour" | "day"; buckets: Bucket[] } {
  if (d.hourly) {
    const last = Math.min(boundEnd(d.to, d.tz) - 3_600_000, Math.floor(+now / 3_600_000) * 3_600_000);
    const keys = hoursBetween(d.from, d.to, d.tz).filter((k) => Date.parse(k) <= last);
    const by = new Map(keys.map((k) => [k, empty(k)]));
    for (const r of d.hourly) { const b = by.get(r.hour); const t = tierOfModelId(r.tier); if (b && t) add(b, t, r.cost_usd, r.tokens); }
    return { unit: "hour", buckets: [...by.values()] };
  }
  const by = new Map<string, Bucket>();
  const tz = d.tz ?? "UTC";
  const end = localDay(boundEnd(d.to, tz) - 1, tz);
  for (let day = localDay(boundStart(d.from, tz), tz); day <= end; day = addDays(day, 1)) by.set(day, empty(day));
  for (const r of d.rows) { const b = by.get(r.day); const t = tierOfModelId(r.model); if (b && t) add(b, t, r.cost_usd, r.tokens); }
  return { unit: "day", buckets: [...by.values()] };
}

// ---- loaders (v4 HelperBranches11): one filter, grouped in SQL, priced in the pure builders above
const W5 = "greatest(m.cache_write_5m_tokens, m.cache_write_tokens - m.cache_write_1h_tokens)";
const LONG = `((m.input_tokens + m.cache_read_tokens + ${W5} + m.cache_write_1h_tokens) > 100000)`;
const ROLE = "coalesce(m.agent_kind, case when m.session_id like '%/%' then 'subagent' else 'main' end)";
const SUMS = `coalesce(sum(m.input_tokens),0)::float8 input, coalesce(sum(m.output_tokens),0)::float8 output, coalesce(sum(m.cache_read_tokens),0)::float8 cache_read,
  coalesce(sum(${W5}),0)::float8 cache_write_5m, coalesce(sum(m.cache_write_1h_tokens),0)::float8 cache_write_1h, coalesce(sum(m.cost_usd),0)::float8 cost`;

function mech(range: Range, account: string | null | undefined, scope: Viewer | null, withCategory = true) {
  const w = rangeWhere(range, account, scope);
  // the category list is the argument after the account argument, so its placeholder follows them
  const at = w.args.length + 1;
  return { ...w, where: withCategory ? `${w.where} and m.model_tier in ('opus','sonnet','haiku') and m.category = any($${at}::text[])` : w.where, args: withCategory ? [...w.args, MECHANICAL_CATEGORIES] : w.args };
}

const loadGroups = (r: Range, a: string | null | undefined, v: Viewer | null) => {
  const { where, args } = mech(r, a, v);
  return query<SpendGroup>(
    `select to_char(m.ts at time zone $3, 'YYYY-MM-DD') as day, ${maskPerson(v)} person, ${maskPc(v)} pc, m.model, m.category, coalesce(m.speed = 'fast', false) fast, ${LONG} "long",
       ${SUMS}, count(*)::int calls, coalesce(sum(m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens),0)::float8 tokens
     from messages m where ${where} group by 1,2,3,4,5,6,7`, args);
};
const loadRoleGroups = (r: Range, a: string | null | undefined, v: Viewer | null) => {
  const { where, args } = mech(r, a, v);
  return query<Parameters<typeof buildRoles>[0][number]>(
    `select ${ROLE} role, m.model, coalesce(m.speed = 'fast', false) fast, ${LONG} "long", ${SUMS} from messages m where ${where} group by 1,2,3,4`, args);
};
const loadShareGroups = (r: Range, a: string | null | undefined, v: Viewer | null) => {
  const { where, args } = mech(r, a, v, false);
  return query<Parameters<typeof buildSharePeriod>[0][number]>(
    // jobs is a hashed select distinct joined to the plain sums: count(distinct) in the sum scan would sort every row and spill
    `select c.role, c.tier, c.cost, j.jobs from
       (select ${ROLE} role, m.model_tier tier, coalesce(sum(m.cost_usd),0)::float8 cost from messages m where ${where} group by 1,2) c
       join (select role, tier, count(*)::int jobs from (select distinct ${ROLE} role, m.model_tier tier, m.pc, m.session_id from messages m where ${where}) d group by 1,2) j
         on j.role = c.role and j.tier is not distinct from c.tier`, args);
};
const loadHourly = (r: Range, a: string | null | undefined, v: Viewer | null) => {
  const { where, args } = mech(r, a, v);
  return query<{ hour: string; tier: string; cost_usd: number; tokens: number }>(
    `select to_char(date_trunc('hour', m.ts at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as hour, m.model_tier tier, coalesce(sum(m.cost_usd),0)::float8 cost_usd,
       coalesce(sum(m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens),0)::float8 tokens
     from messages m where ${where} group by 1,2 order by 1`, args);
};
const loadTopSessions = (r: Range, a: string | null | undefined, v: Viewer | null) => {
  const { where, args } = mech(r, a, v);
  return query<Parameters<typeof foldSessions>[0][number]>(
    `with g as (select m.pc, m.person, split_part(m.session_id, '/', 1) root, m.model_tier tier, max(m.project) project, sum(m.cost_usd) cost, count(*) calls,
                  sum(m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens) tokens, max(m.ts) last
                from messages m where ${where} group by 1,2,3,4),
     top as (select pc, person, root from g group by 1,2,3 order by sum(cost) desc limit ${TOP_SESSIONS})
     select ${maskPc(v, "g.pc", "g.person")} pc, ${maskSessionId(v, "g.root", "g.pc", "g.person")} session_id, ${maskPerson(v, "g.person")} person, ${maskCol(v, "g.project", "g.person")} project,
       g.tier, g.cost::float8 cost, g.calls::int calls, g.tokens::float8 tokens, to_char(g.last at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') last_ts
     from g join top t on t.pc = g.pc and t.person = g.person and t.root = g.root`, args);
};

// shortcut: response keys follow the UI frame names (rows, totals, previous, roles, haiku, hourly, sessions), golden settles the rest
export async function loadMechanicalSpend(range: Range, account: string | null | undefined, scope: Viewer | null, cutNow?: number | Date) {
  const tz = range.tz ?? "UTC", cur = { ...range, tz }, prev = previousRange(cur, cutNow);
  const [groups, prevGroups, roleCur, rolePrev, shareCur, sharePrev, hourly, top] = await Promise.all([
    loadGroups(cur, account, scope), loadGroups(prev, account, scope), loadRoleGroups(cur, account, scope), loadRoleGroups(prev, account, scope),
    loadShareGroups(cur, account, scope), loadShareGroups(prev, account, scope), spanDays(cur) <= HOURLY_MAX_DAYS ? loadHourly(cur, account, scope) : null, loadTopSessions(cur, account, scope),
  ]);
  const spend = buildSpend(cur.from, cur.to, groups), before = buildSpend(prev.from, prev.to, prevGroups).totals;
  return {
    from: cur.from, to: cur.to, tz, ...spend,
    previous: { from: prev.from, to: prev.to, tz, opus_usd: before.opus_usd, sonnet_usd: before.sonnet_usd, haiku_usd: before.haiku_usd },
    roles: buildRoles(roleCur, rolePrev), haiku: buildHaikuShare(shareCur, sharePrev), hourly, sessions: foldSessions(top),
  };
}
