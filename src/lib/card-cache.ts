// Stored dashboard cards: a fresh one is served from card_cache, a stale one is served while it refreshes.
import { createHash } from "node:crypto";
import { after } from "next/server";
import type { Person } from "./auth";
import { BadRequest } from "./errors";
import { normalizeAccountSpec } from "./accounts-shared";
import { query } from "./db";
import { parseRange } from "./mechanical";
import { addDays, daysDiff, localDay, normalizeTz } from "./tz";
import { clearTtlCaches, ttlCache } from "./ttl-cache";

export const MAX_BODY_CHARS = 2_000_000;
export const STALE_MAX_MS = 48 * 3_600_000;
const FRESH_MS: Record<string, number> = { dashboard: 30_000, "limit-windows": 30_000, "machine-tools": 30_000 };
const FRESH_DEFAULT_MS = 15 * 60_000;
const CLAIM_MIN = 5;
const API_TTL_MS = 30_000;
const WAIT = { pollMs: 1000, maxMs: 280_000 };
export const WARM_KEY = "__warm__";

type Cfg = { account?: boolean; compare?: boolean; filters?: boolean; tz?: boolean; range?: "parse" | "optional" | "ci" };
// shortcut: which params each card reads is a guess from the route names; golden settles it
const ROUTES: Record<string, Cfg> = {
  "limit-windows": { account: true },
  quality: { account: true, compare: true, range: "optional" },
  "tier-outcomes": { account: true },
  "spend-trends": { account: true },
  "mechanical-spend": { account: true, compare: true, range: "parse" },
  "context-spend": { account: true, range: "parse" },
  "kind-spend": { account: true, compare: true, filters: true, range: "parse" },
  ci: { account: true, filters: true, range: "ci" },
  tasks: { account: true, filters: true, range: "parse" },
  "machine-tools": {},
  power: { tz: true },
  stats: { account: true },
};

const freshMs = (route: string) => FRESH_MS[route] ?? FRESH_DEFAULT_MS;
const BOUND = /^\d{4}-\d{2}-\d{2}(T\d{2})?$/;
const DAYFORM = /^\d{4}-\d{2}-\d{2}$/;

/** "last N days" stays one key across days: to = today becomes the token @today with a span. */
function rangeEntries(from: string, to: string, tz: string, now: Date): [string, string][] {
  if (DAYFORM.test(from) && DAYFORM.test(to) && to === localDay(+now, tz) && from <= to) return [["span", String(daysDiff(from, to))], ["to", "@today"]];
  return [["from", from], ["to", to]];
}

export function cardInput(route: string, sp: URLSearchParams, now: Date): string {
  const cfg = ROUTES[route] ?? {};
  const out = new URLSearchParams();
  if (cfg.account) {
    const a = normalizeAccountSpec(sp.get("account"));
    if (a) out.set("account", a);
  }
  if (cfg.compare && sp.get("compare") === "live") out.set("compare", "live");
  if (cfg.filters) {
    const f = sp.get("filters");
    try {
      const o = f ? (JSON.parse(f) as Record<string, unknown>) : null;
      if (o && Object.values(o).some((v) => Array.isArray(v) && v.length)) out.set("filters", f!);
    } catch { /* an unreadable filter is no filter */ }
  }
  if (cfg.tz) out.set("tz", normalizeTz(sp.get("tz")));
  const kind = cfg.range;
  if (kind === "parse" || (kind === "optional" && ["from", "to", "days"].some((k) => sp.has(k)))) {
    const r = parseRange(sp, now);
    if ("error" in r) throw new BadRequest(r.error);
    for (const [k, v] of rangeEntries(r.from, r.to, r.tz, now)) out.set(k, v);
    out.set("tz", r.tz);
  } else if (kind === "ci") {
    const tz = normalizeTz(sp.get("tz"));
    const today = localDay(+now, tz);
    const from = sp.get("from"), to = sp.get("to");
    const t = to && BOUND.test(to) ? to : today;
    const f = from && BOUND.test(from) && from <= t ? from : addDays(t, -6);
    for (const [k, v] of rangeEntries(f, t, tz, now)) out.set(k, v);
    out.set("tz", tz);
  }
  out.sort();
  return out.toString();
}

export function expandParams(input: string, now: Date): URLSearchParams {
  const sp = new URLSearchParams(input);
  if (sp.get("to") !== "@today") return sp;
  const to = localDay(+now, normalizeTz(sp.get("tz")));
  sp.set("to", to);
  sp.set("from", addDays(to, -Number(sp.get("span") ?? 0)));
  sp.delete("span");
  return sp;
}

export function tzOf(input: string): string | null {
  if (input.startsWith("{")) {
    try { const tz = (JSON.parse(input) as { tz?: unknown }).tz; return typeof tz === "string" && tz ? tz : null; } catch { return null; }
  }
  return new URLSearchParams(input).get("tz") || null;
}

export function isFresh(route: string, input: string, computedMs: number, now: number): boolean {
  if (now - computedMs >= freshMs(route)) return false;
  const tz = tzOf(input);
  return !tz || localDay(computedMs, normalizeTz(tz)) === localDay(now, normalizeTz(tz));
}

/** Raise it when what a card returns changes, or its meaning: answers stored by the version before are then not served after an update. */
export const CARD_FORMAT = 5;
export const cardKey = (route: string, person: string, input: string) => createHash("sha256").update(`${CARD_FORMAT}|${route}|${person}|${input}`).digest("hex");

export type Card = { body: string; stale: boolean };
type Compute = () => Promise<unknown>;

const claim = async (key: string) =>
  (await query(`update card_cache set refreshing_until = now() + interval '${CLAIM_MIN} minutes' where key = $1 and (refreshing_until is null or refreshing_until < now()) returning key`, [key])).length > 0;

export async function refreshCard(route: string, person: string, input: string, compute: Compute): Promise<{ body: string }> {
  const key = cardKey(route, person, input);
  let body: string;
  try { body = JSON.stringify(await compute()); }
  catch (e) {
    await query("update card_cache set refreshing_until = null where key = $1", [key]).catch(() => undefined);
    throw e;
  }
  try {
    if (body.length > MAX_BODY_CHARS) {
      await query("update card_cache set refreshing_until = null where key = $1", [key]);
      await query("delete from card_cache where key = $1 and body = ''", [key]);
    } else {
      await query(
        `insert into card_cache (key, route, person, input, body, computed_at, read_at) values ($1,$2,$3,$4,$5,now(),now())
         on conflict (key) do update set body = excluded.body, computed_at = now(), refreshing_until = null`,
        [key, route, person, input, body],
      );
    }
  } catch (e) {
    console.error("card store failed", route, e instanceof Error ? e.message : e);
  }
  return { body };
}

function background(fn: () => Promise<unknown>) {
  const run = () => fn().catch((e) => console.error("background refresh failed", e instanceof Error ? e.message : e));
  try { after(run); } catch { void run(); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Row = { body: string; computed_ms: number };
const readRow = async (key: string) =>
  (await query<Row>("select body, (extract(epoch from computed_at) * 1000)::float8 as computed_ms from card_cache where key = $1", [key]))[0];

async function takeCompute(key: string, route: string, person: string, input: string): Promise<boolean> {
  const ins = await query(
    `insert into card_cache (key, route, person, input, body, computed_at, read_at, refreshing_until)
     values ($1,$2,$3,$4,'', to_timestamp(0), now(), now() + interval '${CLAIM_MIN} minutes') on conflict (key) do nothing returning key`,
    [key, route, person, input],
  );
  return ins.length > 0 || claim(key);
}

async function computeOrWait(route: string, person: string, input: string, compute: Compute, baselineMs: number): Promise<Card> {
  const key = cardKey(route, person, input);
  const deadline = Date.now() + WAIT.maxMs;
  while (Date.now() < deadline) {
    if (await takeCompute(key, route, person, input)) {
      try { return { body: (await refreshCard(route, person, input, compute)).body, stale: false }; }
      catch (e) {
        await query("delete from card_cache where key = $1 and body = ''", [key]).catch(() => undefined);
        await query("update card_cache set refreshing_until = null where key = $1", [key]).catch(() => undefined);
        throw e;
      }
    }
    await sleep(WAIT.pollMs);
    const row = await readRow(key);
    if (row && row.body !== "" && row.computed_ms > baselineMs) return { body: row.body, stale: false };
  }
  return { body: (await refreshCard(route, person, input, compute)).body, stale: false };
}

async function load(route: string, person: string, input: string, compute: Compute): Promise<Card> {
  const key = cardKey(route, person, input);
  const row = await readRow(key);
  if (!row || row.body === "") return computeOrWait(route, person, input, compute, row?.computed_ms ?? 0);
  void query("update card_cache set read_at = now() where key = $1 and read_at < now() - interval '5 minutes'", [key]).catch(() => undefined);
  const now = Date.now();
  if (isFresh(route, input, row.computed_ms, now)) return { body: row.body, stale: false };
  if (now - row.computed_ms >= STALE_MAX_MS) return computeOrWait(route, person, input, compute, row.computed_ms);
  if (await claim(key)) {
    // These pages poll every five minutes. Serving the previous poll first would add another full interval.
    if (route === "dashboard" || route === "machine-tools") {
      try { return { body: (await refreshCard(route, person, input, compute)).body, stale: false }; }
      catch (e) { console.error("live card refresh failed", e instanceof Error ? e.message : e); }
    } else background(() => refreshCard(route, person, input, compute));
  }
  return { body: row.body, stale: true };
}

// View cards can contain fewer fields than full cards. A colon is not a valid person id.
const viewId = (id: string) => `view:${id}`;
export const cardPerson = (p: Person) => p.viewOnly ? viewId(p.id) : p.id;

const memo = ttlCache<Card>(API_TTL_MS);
export async function cachedCard(route: string, person: string, input: string, compute: Compute): Promise<Card> {
  const k = `${route}|${person}|${input}`;
  const card = await memo(k, () => load(route, person, input, compute));
  if (card.stale) memo.drop(k);
  return card;
}

export async function dropCards(opts: { person?: string; routes?: string[] } = {}): Promise<void> {
  clearTtlCaches();
  const where = ["route <> $1"], params: unknown[] = [WARM_KEY];
  if (opts.person) { params.push([opts.person, viewId(opts.person)]); where.push(`person = any($${params.length}::text[])`); }
  if (opts.routes) { params.push(opts.routes); where.push(`route = any($${params.length})`); }
  await query(`delete from card_cache where ${where.join(" and ")}`, params);
}
