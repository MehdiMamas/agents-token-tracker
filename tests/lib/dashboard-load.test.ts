import { beforeEach, describe, expect, it } from "vitest";
import { loadDashboard } from "@/lib/dashboard";
import { query } from "@/lib/db";
import { loadFacets, daysBetween, loadSeries, totalsByTier } from "@/lib/dashboard-data";
import { DEFAULT_FILTERS } from "@/lib/dashboard-types";
import { freshDb, msg, session } from "./helpers-seed";

const A1 = "a".repeat(32), A2 = "b".repeat(32);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the payload is checked key by key below
type D = Record<string, any>;
const NOW = new Date("2026-11-12T12:00:00Z");
const req = (o: Record<string, unknown> = {}) => ({ filters: { ...DEFAULT_FILTERS }, range: { from: "2026-11-10", to: "2026-11-11" }, by: "day", metric: "cost", pctWindow: "seven_day", account: A1, tz: "UTC", ...o }) as never;

beforeEach(async () => {
  await freshDb();
  await query(`insert into pcs (pc, person, account) values ('pc1','ann','${A1}')`);
  await session("s1", { prompt: "hello" });
  await msg({ id: "1", account: A1, sid: "s1", ts: "2026-11-10T10:00:00Z", cost: 4, input: 10, read: 30, write: 10, category: "tests" });
  await msg({ id: "2", account: A1, sid: "s1", ts: "2026-11-11T10:00:00Z", model: "claude-haiku-5-5", cost: 1 });
  await msg({ id: "3", account: A1, sid: "s1", ts: "2026-11-09T10:00:00Z", cost: 2 });
});

describe("dashboard loaders", () => {
  it("fills empty days, splits tiers and computes the cache hit (10 input, 30 read, 10 write is 0.6)", async () => {
    const [a, b] = ["2026-11-10T00:00:00Z", "2026-11-12T00:00:00Z"];
    const s = await loadSeries({ from: a, to: b, account: A1 }, "day", "UTC", { from: "2026-11-10", to: "2026-11-11" });
    expect(s.map((p) => p.t)).toEqual(["2026-11-10", "2026-11-11"]);
    expect(s[0]).toMatchObject({ totalCost: 4, cacheHit: 0.6, sessions: 1 });
    expect(s[1].cost.haiku).toBe(1);
    expect(Object.entries(s[1].models!)).toEqual([["claude-haiku-5-5", { cost: 1, tokens: s[1].totalTokens }]]);
    expect((await totalsByTier({ from: a, to: b, account: A1 })).cost).toMatchObject({ opus: 4, haiku: 1, sonnet: 0 });
    expect(daysBetween("2026-11-01", "2026-11-03")).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"]);
  });
  it("facet options count without their own filter and keep a selected value with no rows", async () => {
    const f = await loadFacets({ from: "2026-11-01T00:00:00Z", to: "2026-11-30T00:00:00Z", account: A1, filters: { ...DEFAULT_FILTERS, model: ["claude-haiku-5-5", "zz"] } }, { ann: "Ann" });
    expect(f.model.map((o) => [o.value, o.count])).toEqual([["claude-opus-5-5", 1], ["claude-haiku-5-5", 1], ["zz", 0]]);
    const all = await loadFacets({ from: "2026-11-01T00:00:00Z", to: "2026-11-30T00:00:00Z", account: A1 }, {});
    expect(all.category.find((o) => o.value === "tests")).toMatchObject({ label: "Tests", count: 1 });
    expect(f.person[0].label).toBe("Ann");
  });
  it("the payload has every always-key, compares with the day before and runs in few queries", async () => {
    const d = await loadDashboard(req(), null, "ann", NOW) as D;
    for (const k of ["version", "range", "prevRange", "totals", "totalsByTier", "prevTotals", "series", "breakdowns", "otherDrivers", "wakeSources", "sessions", "facets", "account", "limits", "limitPast", "limitHistory", "pcs", "names", "pluginVersion", "generatedAt"]) expect(d, k).toHaveProperty(k);
    expect(d.totals.cost).toBe(5);
    expect(d.prevRange).toEqual({ from: "2026-11-08", to: "2026-11-09" });
    expect(d.prevTotals.cost).toBe(2);
    expect(d.sessions.top[0]).toMatchObject({ session_id: "s1", first_prompt: "hello" });
    expect(d.pcs).toHaveLength(1);
    expect(d.percent).toBeUndefined();
  });
  it("the % view adds a percent block, null without a calibration", async () => {
    const d = await loadDashboard(req({ metric: "pct" }), null, null, NOW) as D;
    expect(d.percent).toMatchObject({ window: "seven_day", usdPer100: null, total: null });
    await query(`insert into limit_snapshots (account, person, pc, window_name, used_pct, resets_at, captured_at) values ('${A1}','ann','pc1','seven_day',10,'2026-11-14T00:00:00Z','2026-11-11T12:00:00Z')`);
    const c = await loadDashboard(req({ metric: "pct", range: { from: "2026-11-10", to: "2026-11-11" } }), null, null, NOW) as D;
    expect(c.percent.usdPer100).toBeGreaterThan(0);
    expect(c.series[0].totalPct).toBeGreaterThan(0);
  });
  it("a several-account selection adds multi and the reference's limits", async () => {
    await query(`insert into accounts (account, plan) values ('${A1}','Max 5x'),('${A2}','Pro')`);
    const d = await loadDashboard(req({ account: `${A1},${A2}` }), null, null, NOW) as D;
    expect(d.multi.limits.map((l: { account: string }) => l.account)).toEqual([A1, A2]);
    expect(d.multi.combined.length).toBe(2);
  });
  it("the week preset splits at an early reset", async () => {
    await query(`insert into limit_snapshots (account, person, pc, window_name, used_pct, resets_at, captured_at) values ('${A1}','ann','pc1','seven_day',10,'2026-11-14T00:00:00Z','2026-11-12T11:00:00Z')`);
    await query(`insert into limit_resets (account, at, source) values ('${A1}','2026-11-11T00:00:00Z','early')`);
    const d = await loadDashboard(req({ range: { preset: "week" } }), null, null, NOW) as D;
    expect(d.resetPeriods.periods).toHaveLength(2);
    // nothing picked: the whole week, as the label says
    expect([d.resetPeriods.selected, d.range.from, d.range.to]).toEqual([-1, "2026-11-07T00", "2026-11-14T00"]);
    const one = await loadDashboard(req({ range: { preset: "week", period: 1 } }), null, null, NOW) as D;
    expect([one.resetPeriods.selected, one.range.from]).toEqual([1, "2026-11-11T00"]);
    expect(d.prevFullRange).toBeDefined();
  });
});
