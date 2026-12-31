// The payload /api/dashboard returns: one Promise.all of the loaders, then the percent view (v4 HelperBranches12, SpecApi).
import bundle from "../generated/plugin-bundle.json";
import { accountsInfo, listAccounts, resolveAccountParam, type AccountEntry } from "./accounts";
import { dashboardAccountDays } from "./codex-estimates";
import { accountLabel, isMultiAccount, normalizeAccountSpec, UNKNOWN_ACCOUNT } from "./accounts-shared";
import { isClaudeAccount } from "./tools";
import { boundEnd, elapsedPrev, fiveHourHistoryIso, rangeIso } from "./buckets";
import { loadCalibrations, loadFacets, loadOtherDrivers, loadPcUsage, loadSeries, loadWakeSources, totalsByTierRows, type SeriesRow } from "./dashboard-data";
import type { BreakdownRow, DashboardRequest, Tier, Totals } from "./dashboard-types";
import { effectivePctWindow, previousPeriod, resolveBy, resolveRange, type WeekPeriods } from "./filters";
import { CAP_WINDOWS_MAX, capSample, combineWindow, parsePlan, windowsFor, type CapInput, type LimitWindowName } from "./limit-math";
import { loadLimitReadings } from "./limit-readings";
import { limitHistory, limitsData, pastWindowDetail, weekResets, windowReset } from "./limits";
import { personNames } from "./auth";
import { pickRate, usdToPct } from "./percent";
import { splitWeek } from "./reset-periods";
import type { Viewer } from "./scope";
import { loadBreakdowns, loadToolPcs, loadPcs, loadSessions, loadTotals, type StatsScope } from "./stats";
import { normalizeTz } from "./tz";
import { viewerForAccount } from "./viewer";
import { query } from "./db";
import { wireBreakdown, wireCombined, wireFacets, wireInstance, wireSession, wireWindow } from "./dashboard-wire";

const SPAN_DAYS = 84, DAY = 86_400_000;
const DIMS = ["person", "pc", "project", "category", "model", "kind"] as const;
const iso = (ms: number) => new Date(ms).toISOString();

const planOf = (e: AccountEntry | undefined) => parsePlan(e?.plan ?? e?.organization);

/** Past windows of one account as capacity samples: spend in the window over its reported use, from one query per window. */
async function samples(account: string, name: LimitWindowName, now: Date, v: Viewer | null): Promise<number[]> {
  const past = (await limitHistory(account, name, iso(now.getTime() - SPAN_DAYS * DAY), now.toISOString(), now, v)).slice(0, 60); // every valid window counts; combineWindow keeps the newest 8
  if (!past.length) return [];
  const rows = await query<{ i: number; cost: number }>(
    `select t.i::int i, coalesce(sum(m.cost_usd), 0)::float8 cost from unnest($2::timestamptz[], $3::timestamptz[]) with ordinality t(s, e, i)
       left join messages m on m.account = $1 and m.ts >= t.s and m.ts < t.e group by t.i`, [account, past.map((p) => p.start), past.map((p) => p.capturedAt)]);
  const cost = new Map(rows.map((r) => [Number(r.i), r.cost]));
  return past.flatMap((p, i) => { const c = capSample(cost.get(i + 1) ?? 0, p.usedPct); return c === null ? [] : [c]; });
}

// shortcut: capacity samples use each past window's last reported use, golden settles whether the peak is meant
async function loadMulti(infos: AccountEntry[], now: Date, scope: Viewer | null) {
  const real = infos.filter((i) => i.account !== UNKNOWN_ACCOUNT);
  const per = await Promise.all(real.map(async (e) => ({ e, windows: await limitsData(e.account, now, scope), five: await samples(e.account, "five_hour", now, scope), week: await samples(e.account, "seven_day", now, scope) })));
  const plans = per.map((p) => planOf(p.e)?.label);
  const detail = new Map(per.map((p) => [p.e.account, { plan: planOf(p.e)?.label ?? null, five: p.five.length, week: p.week.length }]));
  const combined = windowsFor(plans).map((w) => combineWindow(w.name, per.map((p): CapInput => ({
    account: p.e.account, label: accountLabel(p.e), plan: planOf(p.e), samples: w.name === "five_hour" ? p.five : p.week,
    current: p.windows.find((x) => x.name === w.name) ?? { status: "none", pct: null, totalCost: 0 } }))))
    .map((c) => wireCombined(c, (a) => ({ plan: detail.get(a)?.plan ?? null, windows: Math.min(CAP_WINDOWS_MAX, (c.name === "five_hour" ? detail.get(a)?.five : detail.get(a)?.week) ?? 0) })));
  const ref = (combined.find((c) => c.name === "seven_day") ?? combined[0])?.reference?.account ?? combined.find((c) => c.reference)?.reference?.account ?? real[0]?.account ?? null;
  return { reference: ref, combined, limits: per.map((p) => ({ account: p.e.account, label: accountLabel(p.e), windows: p.windows })), referenceLimits: per.find((p) => p.e.account === ref)?.windows ?? null };
}

const total = (t: Totals | null) => ({ cost: t?.cost ?? 0, tokens: t?.tokens ?? 0 });

/** `me` is the signed-in person (only they see first prompts); `viewer` is their scope (null sees everything). */
// A row and its tier rows with their share of the limit at one rate.
function withPct<T extends { cost: number; byTier?: Partial<Record<string, { cost: number; tokens: number }>> }>(r: T, rate: number | null) {
  const byTier = r.byTier && Object.fromEntries(Object.entries(r.byTier).map(([t, v]) => [t, { ...v!, pct: usdToPct(v!.cost, rate) }]));
  return { ...r, ...(byTier ? { byTier } : {}), pct: usdToPct(r.cost, rate) };
}

export async function loadDashboard(req: Omit<DashboardRequest, "ifVersion">, viewer: Viewer | null, me: string | null, now = new Date()) {
  const tz = normalizeTz(req.tz);
  const account = (await resolveAccountParam(normalizeAccountSpec(req.account), viewer)) ?? UNKNOWN_ACCOUNT;
  const scope = await viewerForAccount(viewer, account);
  const list = await listAccounts(viewer);
  const multiSel = isMultiAccount(account);
  const infos = accountsInfo(list, account);
  const multi = multiSel ? await loadMulti(infos, now, scope) : null;
  const primary = multi?.reference ?? infos[0]?.account ?? account;
  const preset = "preset" in req.range ? req.range.preset : null;
  const live = preset === "week" || preset === "5h" ? preset : null;
  const windowEnd = live ? await windowReset(primary, live === "week" ? "seven_day" : "five_hour", now) : null;
  let week = resolveRange(req.range, now, windowEnd, tz);
  let parts: { from: string; to: string }[] = [], periods: WeekPeriods | null = null;
  if (preset === "week" && !multiSel && primary !== UNKNOWN_ACCOUNT && week.from.includes("T")) {
    const [a, b] = rangeIso(week.from, week.to, tz);
    parts = splitWeek(week, await weekResets(primary, a, b));
    if (parts.length) { periods = { week, parts }; week = resolveRange(req.range, now, windowEnd, tz, periods); }
  }
  const selected = parts.length ? ("preset" in req.range && req.range.period !== undefined && parts[req.range.period] ? req.range.period : -1) : -1;
  const { from, to } = week, by = resolveBy(req.by, from, to, tz);
  const range = { from, to, by: by.by, note: by.note, tz };
  const isWeek = live !== null; // a live week or 5-hour window compares with the same elapsed part and the whole previous one
  const prevRange = isWeek ? elapsedPrev(from, to, now, tz) : previousPeriod(from, to, tz);
  const prevFullRange = isWeek ? previousPeriod(from, to, tz) : null;
  const pinfo = infos.find((i) => i.account === primary) ?? infos[0]; // the primary account, as the old accountInfo(primary): its plan and name drive the limits panel
  const plan = !isClaudeAccount(primary) ? undefined : planOf(pinfo)?.label; // plan names hide Claude windows only
  const pctWindow = effectivePctWindow(req.pctWindow, plan);
  const pct = req.metric === "pct";
  const [fi, ti] = rangeIso(from, to, tz);
  const f: StatsScope = { from: fi, to: ti, account, filters: req.filters, viewer: scope, me };
  const at = (r: { from: string; to: string }): StatsScope => { const [a, b] = rangeIso(r.from, r.to, tz); return { ...f, from: a, to: b }; };
  const pastEnd = boundEnd(to, tz);
  const wantPast = live !== null && ((selected >= 0 && selected < parts.length - 1) || pastEnd <= now.getTime());
  const unknown = primary === UNKNOWN_ACCOUNT;
  const metric = req.metric === "tokens" ? "tokens" : "cost";
  const [tot, byTier, prevTot, prevFullTot, partTotals, series, dims, otherDrivers, wakeSources, top, latest, limits, pcs, cals, weekly, fiveH, pastWeek, pastFive, pcUsage, names, accountDays, readings] = await Promise.all([
    loadTotals(f), totalsByTierRows(f), loadTotals(at(prevRange)),
    prevFullRange ? loadTotals(at(prevFullRange)) : null,
    Promise.all(parts.map((p, i) => (i === selected ? null : loadTotals(at(p))))),
    loadSeries(f, by.by, tz, { from, to }), loadBreakdowns(f, metric), loadOtherDrivers(f), loadWakeSources(f),
    loadSessions(f, "top", metric, 15), loadSessions(f, "latest", metric, 15),
    multi ? multi.referenceLimits : limitsData(primary, now, scope),
    !isClaudeAccount(account) ? loadToolPcs(account, scope) : loadPcs("all", scope),
    pct && !unknown ? loadCalibrations(primary, pctWindow, fi, ti, scope) : [],
    unknown ? [] : limitHistory(primary, "seven_day", iso(now.getTime() - SPAN_DAYS * DAY), now.toISOString(), now, scope),
    unknown ? [] : limitHistory(primary, "five_hour", ...fiveHourHistoryIso(from, to, tz), now, scope),
    wantPast && !unknown && live === "week" ? pastWindowDetail(primary, "seven_day", iso(pastEnd), scope, now, fi, selected >= 0) : null,
    wantPast && !unknown && live === "5h" ? pastWindowDetail(primary, "five_hour", iso(pastEnd), scope, now, fi) : null,
    loadPcUsage(f), personNames(scope),
    !isClaudeAccount(account) ? dashboardAccountDays(account, fi, ti, now, scope, req.filters) : null,
    multiSel || unknown || primary !== account ? undefined : loadLimitReadings(account, range, scope, now),
  ]);
  const facets = wireFacets(await loadFacets(f, names, metric));
  const rows: Record<(typeof DIMS)[number], BreakdownRow[]> = dims;
  let sess = { top, latest };
  let series2: unknown[] = series as SeriesRow[], percent: unknown;
  if (pct) {
    const pts = series.map((p) => { const r = pickRate(cals, p.t.length === 10 ? Date.parse(`${p.t}T12:00:00Z`) : Date.parse(p.t) + 1_800_000); const pc: Partial<Record<Tier, number>> = {}; for (const [t, usd] of Object.entries(p.cost)) { const v = usdToPct(usd, r); if (v !== null) pc[t as Tier] = v; } return { ...p, pct: pc, totalPct: Object.values(pc).reduce((a, b) => a + b, 0) }; });
    const tierPct: Partial<Record<Tier, number>> = {};
    for (const p of pts) for (const [t, v] of Object.entries(p.pct)) tierPct[t as Tier] = (tierPct[t as Tier] ?? 0) + v;
    const eff = pts.reduce((c, p) => (p.totalPct > 0 ? { cost: c.cost + p.totalCost, pct: c.pct + p.totalPct } : c), { cost: 0, pct: 0 });
    const usdPer100 = eff.pct > 0 ? (eff.cost / eff.pct) * 100 : null;
    series2 = pts;
    for (const d of DIMS) rows[d] = rows[d].map((r) => withPct(r, usdPer100));
    const withPcts = (xs: typeof top) => xs.map((r) => withPct(r, pickRate(cals, r.last ? Date.parse(r.last) : now.getTime())));
    sess = { top: withPcts(top), latest: withPcts(latest) };
    percent = { window: pctWindow, usdPer100, total: usdPer100 === null ? null : pts.reduce((s, p) => s + p.totalPct, 0), byTier: tierPct };
  }
  const breakdowns = Object.fromEntries(DIMS.map((d) => [d === "kind" ? "agent_kind" : d, rows[d].map((r) => wireBreakdown(d, r))]));
  const out: Record<string, unknown> = { version: null, range, prevRange };
  if (prevFullRange) Object.assign(out, { prevFullRange, prevFullTotals: prevFullTot });
  if (parts.length) { // shortcut: resetPeriods is {periods, selected, extraValue} placed after prevFullTotals, golden settles the shape
    const list2 = parts.map((p, i) => ({ ...p, ...total(i === selected ? tot : partTotals[i]) }));
    Object.assign(out, { resetPeriods: { periods: list2, selected, extraValue: list2.slice(1).reduce((s, p) => s + p.cost, 0) } });
  }
  Object.assign(out, {
    totals: tot, totalsByTier: byTier, prevTotals: prevTot, series: series2, breakdowns, otherDrivers, wakeSources,
    sessions: { top: sess.top.map(wireSession), latest: sess.latest.map(wireSession) }, facets, account: pinfo ?? list[0] ?? null,
  });
  if (multi) out.multi = { accounts: infos, combined: multi.combined, limits: multi.limits.map((l) => ({ ...l, windows: l.windows.map(wireWindow) })) };
  Object.assign(out, {
    limits: (limits ?? []).map(wireWindow), limitHistory: { weeks: weekly.map(wireInstance), fiveHour: fiveH.map(wireInstance) },
    limitPast: { five_hour: pastFive ? wireWindow(pastFive) : null, seven_day: pastWeek ? wireWindow(pastWeek) : null },
    pcs, pcUsage, pluginVersion: bundle.version ?? null, generatedAt: now.toISOString(), names,
  });
  if (readings !== undefined) out.limitReadings = readings;
  if (accountDays) out.accountDays = accountDays;
  if (percent) out.percent = percent;
  return out;
}
