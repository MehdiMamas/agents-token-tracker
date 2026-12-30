// HelperBranches10: power, tier-outcomes, spend-trends, kind-spend, context-spend (the pure parts; the SQL is covered by golden).
import { describe, expect, it } from "vitest";
import { normalizePower, kwhCost } from "../../src/lib/power";
import { buildPeriod, tierOfModel } from "../../src/lib/tier-outcomes";
import { buildTrends, limitWeekOf, wasteOf } from "../../src/lib/spend-trends";
import { baselineSnapshot, kindShares } from "../../src/lib/kind-spend";
import { CONTEXT_STEPS, foldOverhead, share, totalsOf } from "../../src/lib/context-spend";

const row = (o: Record<string, unknown> = {}) => ({ bucket_start: "2026-11-01T00:07:30Z", process: "p", watts_avg: 1, wh: 1, source: "gpu", ...o });
const body = (rows: unknown[], pc = "pc1") => ({ pc, buckets: rows });
describe("power", () => {
  it("body checks, in order", () => {
    for (const b of [null, [], "x", 0]) expect(() => normalizePower(b)).toThrow("body must be a JSON object");
    expect(() => normalizePower({ pc: 5, buckets: [] })).toThrow("missing pc"); expect(() => normalizePower({ pc: "  ", buckets: [] })).toThrow("missing pc");
    expect(() => normalizePower({ pc: "ci:a", buckets: "x" })).toThrow("pc names starting with ci: are reserved for CI uploads"); expect(normalizePower(body([], "CI:a")).pc).toBe("CI:a");
    expect(() => normalizePower({ pc: "a", buckets: "x" })).toThrow("buckets must be a list");
    expect(() => normalizePower(body(Array.from({ length: 501 }, (_, i) => row({ process: `p${i}` }))))).toThrow("at most 500 rows per upload");
    expect(normalizePower(body(Array.from({ length: 500 }, (_, i) => row({ process: `p${i}` })))).rows).toHaveLength(500); expect(normalizePower(body([])).rows).toEqual([]);
  });
  it("row checks", () => {
    for (const r of [null, "s", 0]) expect(() => normalizePower(body([r]))).toThrow("bad bucket row");
    expect(() => normalizePower(body([row({ bucket_start: 123 })]))).toThrow("bad bucket_start"); expect(() => normalizePower(body([row({ bucket_start: "nope" })]))).toThrow("bad bucket_start");
    expect(normalizePower(body([row()])).rows[0].bucket_start).toBe("2026-11-01T00:00:00.000Z");
    expect(() => normalizePower(body([row({ process: " " })]))).toThrow("missing process");
    const small = "watts_avg and wh must be small non-negative numbers";
    for (const o of [{ watts_avg: "abc" }, { watts_avg: -1 }, { watts_avg: 10001 }, { wh: 2501 }, { wh: -0.1 }]) expect(() => normalizePower(body([row(o)]))).toThrow(small);
    expect(normalizePower(body([row({ watts_avg: 10000, wh: 2500 })])).rows[0]).toMatchObject({ watts_avg: 10000, wh: 2500 });
    expect(normalizePower(body([row({ watts_avg: "3", wh: null })])).rows[0]).toMatchObject({ watts_avg: 3, wh: 0 });
    expect(() => normalizePower(body([row({ source: "x" })]))).toThrow("bad source");
    expect(normalizePower(body([row({ department: "  d " })])).rows[0].department).toBe("d");
  });
  it("same key folds, sums over the limit fail, order is first seen", () => {
    expect(normalizePower(body([row({ wh: 1250 }), row({ wh: 1250 })])).rows[0].wh).toBe(2500); expect(() => normalizePower(body([row({ wh: 1500 }), row({ wh: 1500 })]))).toThrow("small non-negative");
    expect(normalizePower(body([row({ department: "a" }), row({ department: "b" }), row({ source: "plug" })])).rows).toHaveLength(3);
    const long = normalizePower(body([row({ process: "x".repeat(150) }), row({ process: "x".repeat(120) })])).rows; expect(long).toHaveLength(1); expect(long[0].process).toHaveLength(100);
    expect(normalizePower(body([row({ process: "b" }), row({ process: "a" })])).rows.map((r) => r.process)).toEqual(["b", "a"]);
  });
  it("kwhCost", () => { expect([kwhCost(1000), kwhCost(500, 0.2), kwhCost(0)]).toEqual([0.125, 0.1, 0]); });
});
describe("tier outcomes", () => {
  it("tierOfModel", () => { expect([tierOfModel("claude-haiku-sonnet"), tierOfModel("Claude-OPUS-4"), tierOfModel(null), tierOfModel(""), tierOfModel("gpt")]).toEqual(["haiku", "opus", null, null, null]); });
  it("empty period still has three tiers", () => {
    const p = buildPeriod("a", "b", []); expect(p.tiers.map((t) => t.tier)).toEqual(["haiku", "sonnet", "opus"]);
    expect(p.tiers[0]).toEqual({ tier: "haiku", jobs: 0, escalated: 0, escalation_rate: null, opus_share: null, costed_jobs: 0, cost_usd: null, success_rate: null, avg_tool_calls: null, rework_rate: null, first_try_ci: null });
    expect(p.top_rules).toEqual([]);
  });
  it("rates, rounding, ignored rows, top rules", () => {
    const t = (key: string, o: Record<string, unknown>) => ({ part: "tier", key, jobs: 0, escalated: 0, to_opus: 0, costed: 0, cost: null, succeeded: 0, with_outcome: 0, avg_tools: null, ...o }) as never;
    const p = buildPeriod("a", "b", [t("sonnet", { jobs: "3", escalated: "1", to_opus: 1, costed: 2, cost: "1.005", succeeded: 1, with_outcome: 4, avg_tools: "4.25" }), t("haiku", { cost: 5, costed: 0, avg_tools: 0 }), t("gpt", { jobs: 9 })]);
    expect(p.tiers[1]).toMatchObject({ jobs: 3, escalation_rate: 33.3, opus_share: 100, cost_usd: 1, success_rate: 25, avg_tool_calls: 4.3 });
    expect(p.tiers[0]).toMatchObject({ cost_usd: null, avg_tool_calls: 0 });
    const rules = ["b", "a", "c", "d", "e", "f", ""].map((key, i) => ({ part: "rule", key, jobs: i === 0 || i === 1 ? 5 : 1 }) as never);
    expect(buildPeriod("a", "b", rules).top_rules).toEqual([{ rule: "a", count: 5 }, { rule: "b", count: 5 }, { rule: "c", count: 1 }, { rule: "d", count: 1 }, { rule: "e", count: 1 }]);
  });
});
describe("spend trends", () => {
  it("limitWeekOf is the week holding the window midpoint", () => {
    expect([limitWeekOf("2026-11-26T00:00:00Z"), limitWeekOf("2026-11-27T00:00:00Z"), limitWeekOf("2026-11-23T11:59:59Z"), limitWeekOf("2026-11-23T12:00:00Z")]).toEqual(["2026-11-16", "2026-11-23", "2026-11-16", "2026-11-16"]); // the frame lists 2026-11-26 as 2026-11-23, but 11-26 minus 3.5 days is Sunday 11-22 12:00; the rule wins
  });
  it("wasteOf: sessions with no PR add their whole cost", () => {
    expect(wasteOf([], [])).toBe(0);
    expect(wasteOf([{ cost: 3, branch: "main", project: "p", first_prompt: null }] as never, [])).toBe(3);
  });
  it("weekly numbers and nulls", () => {
    const now = new Date("2026-11-26T12:00:00Z");
    const t = buildTrends([{ week: "2026-11-23", calls: 10, input: 400, output: 100, cache_read: 500, cache_write: 100, cost: 10, opus_cost: 4 }], new Map(), [{ merged_at: "2026-11-24T00:00:00Z", repo: "a/b", number: 1 }, { merged_at: "2026-11-25T00:00:00Z", repo: "a/b", number: 2 }] as never, new Map([["2026-11-23", 30]]), now);
    expect(t.weeks).toHaveLength(8); const w = t.weeks[7];
    expect(w).toMatchObject({ week: "2026-11-23", tokens: 1100, calls: 10, cache_hit: 0.5, opus_share: 0.4, avg_context: 100, merged: 2, limit_pct: 30, limit_per_pr: 15, waste_usd: 0, waste_share: 0 });
    expect(w.usd_per_mtok).toBeCloseTo((10 / 1100) * 1e6, 6);
    expect(t.weeks[6]).toMatchObject({ cost_usd: 0, tokens: 0, usd_per_mtok: null, cache_hit: null, opus_share: null, avg_context: null, waste_share: null, limit_per_pr: null });
    expect(t.active_weeks).toBe(1); expect(t.deltas.waste.change).toBeNull(); expect(t.deltas.cache_hit.change).toBeNull();
  });
  it("deltas flip with lowerIsBetter", () => {
    const now = new Date("2026-11-26T12:00:00Z"); const u = (week: string, cr: number, oc: number) => ({ week, calls: 1, input: 100, output: 0, cache_read: cr, cache_write: 0, cost: 10, opus_cost: oc });
    const d = buildTrends([u("2026-11-16", 100, 2), u("2026-11-23", 300, 6)], new Map(), [], new Map(), now).deltas;
    expect(d.cache_hit.tone).toBe("better"); expect(d.opus_share.tone).toBe("worse"); expect(d.avg_context.tone).toBe("worse");
  });
});
describe("kind spend", () => {
  const k = (main = 0, worker = 0, subagent = 0, router = 0) => ({ main, worker, subagent, router });
  it("kindShares", () => {
    expect(kindShares({ opus: k(3, 1) })).toMatchObject({ main: { usd: 3, share: 0.75 }, worker: { usd: 1, share: 0.25 } });
    const z = { usd: 0, share: 0 }; expect(kindShares({})).toEqual({ main: z, worker: z, subagent: z, router: z }); expect(kindShares({ sonnet: k(5) }).main.share).toBe(0);
    expect(kindShares({ opus: k(1 / 3) }).main.usd).toBe(0.333333);
  });
  it("baselineSnapshot example", () => {
    const u = (usd: number) => ({ usd, share: 0 });
    const s = baselineSnapshot({ from: "2026-11-01", to: "2026-11-04", rows: [{ tier: "opus", calls: 5 }, { tier: "opus", calls: 2 }, { tier: "sonnet", calls: 9 }] as never, totals: {}, opus_by_kind: { main: u(6), worker: u(2), subagent: u(0), router: u(0) } });
    expect(s).toMatchObject({ days: 4, avg_opus_usd_per_day: 2, avg_by_kind_per_day: { main: 1.5, worker: 0.5, subagent: 0, router: 0 }, opus_calls: 7 });
    expect(baselineSnapshot({ from: "2026-11-01", to: "2026-11-01", rows: [], totals: {}, opus_by_kind: { main: u(1), worker: u(0), subagent: u(0), router: u(0) } }).days).toBe(1);
  });
});
describe("context spend", () => {
  it("steps, share, totals rounding", () => {
    expect(CONTEXT_STEPS).toEqual([150_000, 300_000]); expect([share(1, 0), share(1, 4)]).toEqual([0, 0.25]);
    const r = (usd: number, tier = "opus") => ({ day: "d", tier, calls: 1, calls_150k: 0, calls_300k: 0, usd, usd_150k: 0, usd_300k: 0, tokens: 1, tokens_150k: 0, tokens_300k: 0, cache_read_tokens: 0, cache_write_tokens: 0 }) as never;
    const t = totalsOf([r(0.1234567891), r(0.2)]); expect(t.opus.usd).toBe(0.323457); expect(t.opus.calls).toBe(2); expect(Object.keys(totalsOf([r(1, "haiku")]))).toEqual(["haiku"]);
  });
  it("foldOverhead", () => {
    const e = foldOverhead([], []); expect(e).toEqual({ sessions: 0, median: null, p90: null, call_median: null, share: null, by_day: [], by_tier: [] });
    const raw = [{ part: "all", day: null, tier: null, median: "30000.5", p90: 40000, sessions: 5 }, { part: "tier", day: null, tier: "claude-x", median: 10, p90: 12, sessions: 2 }, { part: "tier", day: null, tier: "claude-y", median: 20, p90: 22, sessions: 7 },
      { part: "tier", day: null, tier: "claude-opus-5", median: 100, p90: null, sessions: 1 }, { part: "day", day: "2026-11-02", tier: "claude-opus-5", median: 50, p90: null, sessions: 1 }, { part: "day", day: "2026-11-01", tier: "claude-opus-5", median: null, p90: null, sessions: 1 }, { part: "day", day: null, tier: null, median: 5, p90: 5, sessions: 1 }] as never;
    const f = foldOverhead(raw, [{ tier: null, median: "20000" }, { tier: "claude-opus-5", median: 0 }]);
    expect(f).toMatchObject({ sessions: 5, median: 30001, p90: 40000, call_median: 20000, share: 30000.5 / 20000 });
    expect(f.by_tier.map((x) => x.tier)).toEqual(["opus", "other"]); expect(f.by_tier[0]).toMatchObject({ call_median: 0, share: null }); expect(f.by_tier[1]).toMatchObject({ sessions: 7, median: 20 });
    expect(f.by_day).toEqual([{ day: "2026-11-02", tier: "opus", sessions: 1, median: 50, p90: 50 }]);
  });
});
