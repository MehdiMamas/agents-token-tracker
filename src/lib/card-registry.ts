// Maps each stored card's route to the loader that computes it, and wires the warm run to them.
import { canManagePlan } from "./account-plan";
import { UNKNOWN_ACCOUNT, isMultiAccount, normalizeAccountSpec } from "./accounts-shared";
import { resolveAccountParam } from "./accounts";
import { personById, type Person } from "./auth";
import { expandParams, isFresh, refreshCard } from "./card-cache";
import { setWarmRefresher, type WarmCard } from "./card-warm";
import { loadCi } from "./ci";
import { contextSpend } from "./context-spend";
import { query } from "./db";
import { loadDashboard } from "./dashboard";
import { normalizeRequest } from "./filters";
import { loadBaselines, kindSpend } from "./kind-spend";
import { limitWindows, recentResets } from "./limits";
import { loadMachineTools } from "./machine-tools";
import { loadMechanicalSpend, parseRange, type Range } from "./mechanical";
import { loadPower } from "./power";
import { pulseVersion } from "./pulse";
import { loadQuality } from "./quality";
import { loadSpendTrends } from "./spend-trends";
import { loadTasks } from "./tasks";
import { loadTierOutcomes } from "./tier-outcomes";
import { maskCol, maskPc, ownSql, type Viewer } from "./scope";
import { viewerForAccount, viewerOf } from "./viewer";

export async function accountScope(person: Person, account: string | null): Promise<{ viewer: Viewer | null; account: string; scope: Viewer | null }> {
  const viewer = await viewerOf(person);
  const resolved = (await resolveAccountParam(normalizeAccountSpec(account), viewer)) ?? UNKNOWN_ACCOUNT;
  return { viewer, account: resolved, scope: await viewerForAccount(viewer, resolved) };
}

export function rangeOf(sp: URLSearchParams, now: Date): Required<Range> {
  const r = parseRange(sp, now);
  if ("error" in r) throw new Error(r.error); // the route checked it, so this is a bug
  return r;
}

/** Row counts per pc and project, plus the table totals, limited to what the viewer may see. */
export async function statsCounts(scope: Viewer | null) {
  const own = ownSql(scope, "m");
  const masked = scope?.mode === "own";
  const [perPc, [t]] = await Promise.all([
    query<{ pc: string; project: string | null; messages: number; sessions: number; cost_usd: number }>(
      // per session first (a hash that fits work_mem), then per pc and project: count(distinct) over 470k rows would sort and spill
      `select pc, project, sum(n)::int as messages, count(*)::int as sessions, round(coalesce(sum(c), 0)::numeric, 2)::float8 as cost_usd
       from (select ${maskPc(scope)} as pc, ${maskCol(scope, "m.project")} as project, m.session_id, count(*) n, sum(m.cost_usd) c
             from messages m where true${own} group by 1, 2, 3) g group by 1, 2 order by 1, 2`),
    query<{ messages: number; sessions: number; turns: number; pcs: number }>(
      `select (select count(*) from messages m where true${own})::int as messages,
              (select count(*) from sessions s where ${scope ? "exists (select 1 from messages m where m.pc = s.pc and m.session_id = s.session_id" + own + ")" : "true"})::int as sessions,
              (select count(*) from turns t where ${scope ? "exists (select 1 from messages m where m.pc = t.pc and m.session_id = t.session_id" + own + ")" : "true"})::int as turns,
              (select count(*) from pcs p where ${masked ? "p.person = $1" : `true${ownSql(scope, "p")}`})::int as pcs`,
      masked ? [scope.id] : []),
  ]);
  return { perPc, totals: t };
}
// shortcut: the route body is {tables, projects} (from golden); statsCounts keeps {perPc, totals} for tests/lib/card-registry.test.ts

type Compute = (person: Person, sp: URLSearchParams, input: string, now: Date) => Promise<unknown>;
const filtersOf = (sp: URLSearchParams) => { const f = sp.get("filters"); return f ? normalizeRequest({ filters: JSON.parse(f) }).filters : undefined; };
const live = (sp: URLSearchParams, now: Date) => (sp.get("compare") === "live" ? now : undefined);

export const registry: Record<string, Compute> = {
  async dashboard(person, _sp, input, now) {
    const { viewer, account } = await accountScope(person, null);
    const req = normalizeRequest(JSON.parse(input));
    const body = await loadDashboard(req, viewer, person.viewOnly ? null : person.id, now);
    return { ...body, version: await pulseVersion(viewer, req.account ?? account) };
  },
  async "limit-windows"(person, sp, _i, now) {
    const { viewer, account } = await accountScope(person, sp.get("account"));
    if (isMultiAccount(account)) return { account: null, banked: 0, windows: [], current: null, resets: [] };
    const manage = !person.viewOnly && canManagePlan(viewer, person.role === "admin", account);
    const [w, recent] = await Promise.all([limitWindows(account, now, viewer), account === UNKNOWN_ACCOUNT ? [] : recentResets(account, now)]);
    return { ...w, resets: recent.map((r) => ({ ...r, removable: manage && r.source !== "scheduled" })) }; // the card lists the last 7 days of resets, the windows use the longer list
  },
  async quality(person, sp, _i, now) {
    const { scope, account } = await accountScope(person, sp.get("account"));
    return loadQuality(account, scope, now, sp.has("from") ? rangeOf(sp, now) : null, live(sp, now) ?? now);
  },
  async "tier-outcomes"(person, sp, _i, now) {
    const { scope, account } = await accountScope(person, sp.get("account"));
    return loadTierOutcomes(account, scope, now);
  },
  async "spend-trends"(person, sp, _i, now) {
    const { scope, account } = await accountScope(person, sp.get("account"));
    return loadSpendTrends(account, scope, now);
  },
  async "mechanical-spend"(person, sp, _i, now) {
    const { scope, account } = await accountScope(person, sp.get("account"));
    return loadMechanicalSpend(rangeOf(sp, now), account, scope, live(sp, now));
  },
  async "context-spend"(person, sp, _i, now) {
    const { scope, account } = await accountScope(person, sp.get("account"));
    return contextSpend(rangeOf(sp, now), account, scope);
  },
  async "kind-spend"(person, sp, _i, now) {
    const { viewer, scope, account } = await accountScope(person, sp.get("account"));
    const [spend, baselines] = await Promise.all([kindSpend(rangeOf(sp, now), account, scope, live(sp, now), filtersOf(sp)), viewer ? [] : loadBaselines(account)]);
    return { ...spend, baselines };
  },
  async ci(person, sp, _i, now) {
    const { scope } = await accountScope(person, null);
    const r = rangeOf(sp, now);
    return loadCi(null, r.from, r.to, scope, r.tz, filtersOf(sp));
  },
  async tasks(person, sp, _i, now) {
    const { scope, account } = await accountScope(person, sp.get("account"));
    return loadTasks(rangeOf(sp, now), account, scope, filtersOf(sp));
  },
  async "machine-tools"(person) {
    return loadMachineTools(await viewerOf(person));
  },
  async power(person, sp) {
    return loadPower(await viewerOf(person), person.id, sp.get("tz") ?? "UTC");
  },
  async stats(person, sp) {
    const { scope } = await accountScope(person, sp.get("account"));
    const { perPc, totals } = await statsCounts(scope);
    return { tables: totals, projects: perPc };
  },
};

/** Recomputes one card for the warm run; false when it should be skipped. */
export async function warmOne(card: WarmCard, now = new Date()): Promise<boolean> {
  if (card.person.startsWith("view:")) return false; // only a live view session may recompute these
  const compute = registry[card.route] as Compute | undefined;
  const person = compute ? await personById(card.person) : null;
  if (!compute || !person) return false;
  const claimed = await query(
    `update card_cache set refreshing_until = now() + interval '5 minutes' where key = $1 and (refreshing_until is null or refreshing_until < now())
       returning key, (extract(epoch from computed_at) * 1000)::float8 as ms`, [card.key]);
  if (!claimed.length) return false;
  const ms = (claimed[0] as { ms: number }).ms;
  if (isFresh(card.route, card.input, ms, +now)) {
    await query("update card_cache set refreshing_until = null where key = $1", [card.key]);
    return false;
  }
  const sp = card.route === "dashboard" ? new URLSearchParams() : expandParams(card.input, now);
  await refreshCard(card.route, card.person, card.input, () => compute(person, sp, card.input, now));
  return true;
}

setWarmRefresher((c) => warmOne(c));
