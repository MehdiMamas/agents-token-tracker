// HelperBranches11: mechanical.ts and pr-outcomes.ts pure functions, one case per frame row and its worked example.
import { describe, expect, it } from "vitest";
import * as M from "../../src/lib/mechanical";
import * as P from "../../src/lib/pr-outcomes";
import * as S from "../../src/lib/pr-scan";

const T = (o = {}) => ({ input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });
describe("mechanical", () => {
  it("categories and tiers", () => {
    expect([null, undefined, "coding", "tests", "git/PR"].map(M.isMechanicalCategory)).toEqual([false, false, false, true, true]);
    expect([M.tierOfModelId("claude-OPUS-4"), M.tierOfModelId("opus-haiku"), M.tierOfModelId("fable"), M.tierOfModelId(null)]).toEqual(["opus", "opus", null, null]);
    expect([M.isMechanicalOnPricier("opus", "tests"), M.isMechanicalOnPricier("haiku", "tests"), M.isMechanicalOnPricier("opus", "coding"), M.isMechanicalOnPricier("sonnet", null)]).toEqual([true, false, false, false]);
  });
  it("haikuCost rates, long and fast", () => {
    const c = (o: object, opts = {}) => M.haikuCost(T(o), opts);
    expect([c({ input: 1e6 }), c({ output: 1e6 }), c({ cache_write_5m: 1e6 }), c({ cache_write_1h: 1e6 }), c({ cache_read: 1e6 })]).toEqual([0.1, 0.5, 0.125, 0.2, 0.01]);
    expect(c({ input: 1e6 }, { long: true })).toBe(0.5); expect(c({ input: 1e6 }, { fast: true })).toBe(0.2);
    expect([M.savedIfHaiku(1, 2), M.savedIfHaiku(2, 0.5)]).toEqual([0, 1.5]);
  });
  const g = (o: object) => ({ day: "2026-11-01", person: "p", pc: "x", model: "claude-opus-5-5", category: "tests", fast: false, long: false, cost: 1, calls: 1, tokens: 1, ...T({ input: 1e6 }), ...o }) as never;
  it("buildSpend worked example", () => {
    const s = M.buildSpend("2026-10-31", "2026-11-01", [g({}), g({}), g({ model: "claude-haiku-5-5" }), g({ day: "2026-10-31", cost: 0.5 }), g({ category: "coding" }), g({ model: "fable" })]);
    expect(s.rows.map((r) => [r.day, r.model, r.cost_usd, r.calls, r.saved_if_haiku_usd])).toEqual([["2026-10-31", "claude-opus-5-5", 0.5, 1, 0.4], ["2026-11-01", "claude-opus-5-5", 2, 2, 1.8], ["2026-11-01", "claude-haiku-5-5", 1, 1, 0]]);
    expect(s.totals).toMatchObject({ opus_usd: 2.5, haiku_usd: 1, saved_if_haiku_usd: 2.2 });
    expect(M.tokensByPricierTier([{ model: "claude-opus-5-5", tokens: 5 }, { model: "claude-opus-5-5", tokens: 1 }, { model: "claude-haiku-5-5", tokens: 2 }, { model: "x", tokens: 9 }, { model: "claude-sonnet-5-5", tokens: 0 }] as never)).toEqual([{ tier: "opus", value: 6 }, { tier: "haiku", value: 2 }]);
  });
  it("roles, roleOf, share period", () => {
    expect([null, "", "router", "worker", "subagent", "main"].map(M.roleOf)).toEqual(["main", "main", "main", "worker", "subagent", "main"]);
    const rg = (o: object) => ({ role: "main", model: "claude-opus-5-5", fast: false, long: false, cost: 1, ...T({ input: 1e6 }), ...o }) as never;
    const r = M.buildRoles([rg({ role: "weird" }), rg({ model: "claude-haiku-5-5" }), rg({ role: "worker" }), rg({ model: "nope" })], [rg({ role: "subagent", model: "claude-sonnet-5-5" })]);
    expect(r.map((x) => [x.role, x.tier, x.cost_usd, x.prev_cost_usd])).toEqual([["main", "opus", 1, 0], ["main", "haiku", 1, 0], ["worker", "opus", 1, 0], ["subagent", "sonnet", 0, 1]]);
    expect(r[0].saved_if_haiku_usd).toBeCloseTo(0.9, 9); expect(r[1].saved_if_haiku_usd).toBe(0);
    const sp = M.buildSharePeriod([{ role: "main", tier: "haiku", cost: 1, jobs: 1 }, { role: "worker", tier: "haiku", cost: 2, jobs: 3 }, { role: "subagent", tier: "opus", cost: 3, jobs: 4 }, { role: "worker", tier: "sonnet", cost: 1, jobs: 5 }, { role: "worker", tier: null, cost: 1, jobs: 1 }]);
    expect(sp).toEqual({ haiku_usd: 3, total_usd: 8, haiku_jobs: 3, helper_jobs: 13, opus_helper_jobs: 4 });
    expect(M.buildHaikuShare([], [])).toMatchObject({ current: { total_usd: 0 }, target: { cost_min_pct: 5, cost_max_pct: 10, jobs_pct: 30 } });
  });
  it("sharePct, bandOf, changePct", () => {
    expect([M.sharePct(1, 3), M.sharePct(1, 200), M.sharePct(5, 1000), M.sharePct(0, 5), M.sharePct(1, 0)]).toEqual([33, 1, 1, 0, null]);
    expect([null, 4, 5, 10, 11].map(M.bandOf)).toEqual([null, "under", "in", "in", "over"]);
    expect([M.changePct(150, 100), M.changePct(50, 100), M.changePct(0, 100), M.changePct(100.4, 100), M.changePct(100.5, 100), M.changePct(1, 0), M.changePct(1, -1)]).toEqual([50, -50, -100, 0, 1, null, null]);
  });
  it("days and ranges", () => {
    expect([null, "7", "1", "90", "91", "1e2", "0", "-3", "1.5", "abc", ""].map(M.parseDays)).toEqual([7, 7, 1, 90, 90, 90, 7, 7, 7, 7, 7]);
    expect(M.dayRange(7, new Date("2026-11-26T10:00:00Z"))).toMatchObject({ from: "2026-11-20", to: "2026-11-26" }); expect(M.dayRange(1, new Date("2026-11-26T10:00:00Z"))).toMatchObject({ from: "2026-11-26", to: "2026-11-26" });
    expect(M.dayRange(1, new Date("2026-11-26T01:00:00Z"), "America/New_York")).toMatchObject({ from: "2026-11-25", to: "2026-11-25" });
    const now = new Date("2026-11-26T10:00:00Z"); const pr = (q: string) => M.parseRange(new URLSearchParams(q), now);
    expect(pr("days=500")).toMatchObject({ from: "2026-08-29", to: "2026-11-26" }); expect(pr("days=3")).toMatchObject({ from: "2026-11-24" }); expect(pr("tz=Bad/Zone")).toMatchObject({ tz: "UTC" });
    expect(pr("from=2026-11-05&to=2026-11-05")).toMatchObject({ from: "2026-11-05" }); expect(pr("from=2026-11-06&to=2026-11-05")).toEqual({ error: "from is after to" });
    expect(pr("from=2026-01-01&to=2027-01-01")).toMatchObject({ to: "2027-01-01" }); expect(pr("from=2026-01-01&to=2027-01-02")).toEqual({ error: "range is longer than 366 days" });
    expect(pr("from=2026-11-01T00&to=2026-11-01T05")).toMatchObject({ from: "2026-11-01T00", to: "2026-11-01T05" }); expect(pr("days=3&from=2026-11-05&to=2026-11-06")).toMatchObject({ from: "2026-11-05" });
    expect(M.spanDays({ from: "2026-11-01", to: "2026-11-03" })).toBe(3); expect(M.spanDays({ from: "2026-11-01T00", to: "2026-11-01T05" })).toBeCloseTo(0.2083, 4);
    expect(M.previousRange({ from: "2026-11-01", to: "2026-11-03" })).toMatchObject({ from: "2026-10-29", to: "2026-10-31" });
  });
  it("foldSessions", () => {
    const sg = (id: string, cost: number, tier: string, ts = "a", tokens = 1) => ({ pc: "x", session_id: id, person: "p", project: null, tier, cost, calls: 1, tokens, last_ts: ts }) as never;
    const f = M.foldSessions([sg("s", 1, "opus", "2026-11-01"), sg("s", 2, "haiku", "2026-11-02", 5), sg("f", 9, "fable")]);
    expect(f).toHaveLength(1); expect(f[0]).toMatchObject({ cost_usd: 3, calls: 2, tokens: 6, last_ts: "2026-11-02" }); expect(f[0].models.map((m) => m.tier)).toEqual(["haiku", "opus"]);
    const twelve = Array.from({ length: 12 }, (_, i) => sg(`s${i}`, i, "opus")); expect(M.foldSessions(twelve)).toHaveLength(8); expect(M.foldSessions(twelve, 1)[0].cost_usd).toBe(11);
  });
  it("chartBuckets", () => {
    const hr = (hour: string) => ({ hour, tier: "opus", cost_usd: 1, tokens: 2 }) as never;
    const d = { from: "2026-11-01", to: "2026-11-02", rows: [], hourly: [hr("2026-11-01T01:00:00Z"), hr("2026-11-01T99:00:00Z")] } as never;
    const a = M.chartBuckets(d, Date.parse("2026-11-01T03:30:00Z")); expect(a.unit).toBe("hour"); expect(a.buckets).toHaveLength(4); expect(a.buckets[1]).toMatchObject({ key: "2026-11-01T01:00:00Z", opus: 1, opusTokens: 2 });
    expect(M.chartBuckets(d, Date.parse("2027-01-01T00:00:00Z")).buckets).toHaveLength(48); expect(M.chartBuckets(d, Date.parse("2026-10-01T00:00:00Z")).buckets).toHaveLength(0);
    const days = M.chartBuckets({ from: "2026-11-01", to: "2026-11-02", rows: [{ day: "2026-11-02", model: "claude-opus-5-5", cost_usd: 2, tokens: 3 }, { day: "2026-11-09", model: "claude-opus-5-5", cost_usd: 5, tokens: 5 }, { day: "2026-11-01", model: "fable", cost_usd: 5, tokens: 5 }], hourly: null } as never);
    expect(days.unit).toBe("day"); expect(days.buckets).toHaveLength(2); expect(days.buckets[1]).toMatchObject({ opus: 2, opusTokens: 3 }); expect(days.buckets[0].opus).toBe(0);
  });
});
const pr = (o: object = {}) => ({ repo: "o/r", number: 1, title: "t", branch: null, files: ["a.ts"], first_ci_pass: null, reverted: false, follow_up_fix: false, created_at: "2026-11-01T00:00:00Z", merged_at: null, closed_at: null, closes: [], review_comments: null, ...o }) as never as P.PrOutcome;
describe("pr-outcomes", () => {
  it("status, hours, median, weeks", () => {
    expect([pr({ merged_at: "x", reverted: true, follow_up_fix: true }), pr({ merged_at: "x", follow_up_fix: true }), pr({ merged_at: "x" }), pr({ closed_at: "x" }), pr()].map(P.prStatus)).toEqual(["reverted", "reworked", "good", "closed", "open"]);
    expect([P.hoursToMerge(pr()), P.hoursToMerge(pr({ merged_at: "2026-10-31T00:00:00Z" })), P.hoursToMerge(pr({ merged_at: "2026-11-01T00:00:00Z" })), P.hoursToMerge(pr({ merged_at: "2026-11-01T02:00:00Z" }))]).toEqual([null, null, 0, 2]);
    expect([P.median([]), P.median([5, 1, 3, 100]), P.median([4, 1]), P.median([3, 1, 2])]).toEqual([null, 4, 2.5, 2]);
    expect([P.weekOf("2026-11-23T00:00:00Z"), P.weekOf("2026-11-22T23:59:59Z"), P.weekOf("2026-11-29T00:00:00Z")]).toEqual(["2026-11-23", "2026-11-16", "2026-11-23"]);
    expect(P.recentWeeks(new Date("2026-11-26T00:00:00Z"), 2)).toEqual(["2026-11-16", "2026-11-23"]); expect(P.recentWeeks(new Date("2026-11-26T00:00:00Z"))).toHaveLength(8);
    expect([P.PR_WINDOW_DAYS, P.WEEKS_SHOWN, P.PR_LIST_LIMIT]).toEqual([60, 8, 40]);
  });
  it("normalizeOutcomes errors", () => {
    const n = (b: unknown) => () => S.normalizeOutcomes(b);
    for (const b of [null, [], "s"]) expect(n(b)).toThrow("body must be a JSON object");
    expect(n({ prs: 1 })).toThrow("prs must be a list"); expect(n({ prs: Array.from({ length: 3001 }, () => ({})) })).toThrow("too many prs (max 3000)");
    expect(n({ prs: [null] })).toThrow("prs[0] must be an object"); expect(n({ prs: [[]] })).toThrow("prs[0] must be an object");
    for (const r of ["ab", "a/b/c"]) expect(n({ prs: [{ repo: r, number: 1 }] })).toThrow("prs[0].repo must be owner/name");
    for (const v of [0.5, "x", null]) expect(n({ prs: [{ repo: "a/b", number: v }] })).toThrow("prs[0].number must be a positive integer");
  });
  it("normalizeOutcomes fields", () => {
    const one = (o: object) => S.normalizeOutcomes({ prs: [{ repo: "a/b", number: "3.9", ...o }] })[0];
    expect(one({}).number).toBe(3); expect(one({ title: "x".repeat(400) }).title).toHaveLength(300); expect(one({ branch: "" }).branch).toBeNull(); expect(one({ branch: "b".repeat(300) }).branch).toHaveLength(200);
    expect(one({ files: Array.from({ length: 400 }, () => "f".repeat(400)) }).files).toHaveLength(300); expect(one({ files: Array.from({ length: 2 }, () => "f".repeat(400)) }).files[0]).toHaveLength(300); expect(one({ files: "x" }).files).toEqual([]);
    expect([one({ first_ci_pass: true }).first_ci_pass, one({ first_ci_pass: "true" }).first_ci_pass]).toEqual([true, null]); expect([one({ reverted: "true" }).reverted, one({ follow_up_fix: true }).follow_up_fix]).toEqual([false, true]);
    expect([-1, 1e9, "7.8", 0, true, "abc", null, ""].map((v) => one({ review_comments: v }).review_comments)).toEqual([null, 100000, 7, 0, 1, null, null, null]);
    expect(one({ closes: [1, "2", 2, 0, -1, "x", 1.5, null] }).closes).toEqual([1, 2]); expect(one({ closes: Array.from({ length: 30 }, (_, i) => i + 1) }).closes).toHaveLength(20); expect(one({ closes: "x" }).closes).toEqual([]);
    expect(one({ merged_at: "2026-11-01T02:00:00+02:00", created_at: "nope" })).toMatchObject({ merged_at: "2026-11-01T00:00:00.000Z", created_at: null });
  });
  it("isUiPr", () => {
    expect([["a.ts"], ["x/y.tsx"], ["a.css"], ["src/components/a.ts"], ["pkg/src/components/a.ts"], ["src/app/api/x/route.ts"], ["src/app/x/page.ts"], ["page.js"], ["src/app/layout.jsx"], ["src/app/loading.tsx"], ["src/app/page.mjs"], []].map(P.isUiPr))
      .toEqual([false, true, true, true, true, false, true, false, true, true, false, false]);
  });
  it("followUpSplit worked example", () => {
    const now = new Date("2026-11-26T00:00:00Z"); const old = "2026-11-01T00:00:00Z", fresh = "2026-11-25T00:00:00Z"; const f = ["x.tsx"], o = ["x.ts"];
    const s = P.followUpSplit([pr({ number: 1, files: f, merged_at: old, follow_up_fix: true }), pr({ number: 2, files: f, merged_at: old }), pr({ number: 3, files: o, merged_at: old, follow_up_fix: true }), pr({ number: 4, files: o, merged_at: old }), pr({ number: 5, files: o, merged_at: old, reverted: true }), pr({ number: 6, files: o, merged_at: fresh }), pr({ number: 7, files: [], merged_at: old }), pr({ number: 1, files: f, merged_at: old })], now);
    expect(s.ui).toMatchObject({ settled: 2, fixed: 1, pending: 0, rate: 0.5 }); expect(s.other).toMatchObject({ settled: 3, fixed: 1, pending: 1 }); expect(s.other.rate).toBeCloseTo(0.333, 3);
  });
  it("previousLabel, prsBetween, delta", () => {
    expect([P.previousLabel({ from: "2026-11-01", to: "2026-11-01" }), P.previousLabel({ from: "2026-11-01T00", to: "2026-11-01T05" }), P.previousLabel({ from: "2026-11-01", to: "2026-11-02" }), P.previousLabel({ from: "2026-10-01", to: "2026-10-30" })]).toEqual(["previous 24h", "previous 5h", "previous 2d", "previous 30d"]);
    const a = Date.parse("2026-11-01T00:00:00Z"), b = Date.parse("2026-11-02T00:00:00Z");
    const ps = [pr({ number: 1, merged_at: "2026-11-01T00:00:00Z" }), pr({ number: 2, merged_at: "2026-11-02T00:00:00Z" }), pr({ number: 3, closed_at: "2026-11-01T05:00:00Z" }), pr({ number: 4, created_at: "2026-11-01T06:00:00Z" })];
    expect(P.prsBetween(ps, a, b).map((p) => p.number)).toEqual([1, 4]); expect(P.prsBetween(ps, a, b, true).map((p) => p.number)).toEqual([1, 3, 4]);
    expect(P.delta(null, 1, true)).toEqual({ cur: null, prev: 1, change: null, tone: null }); expect(P.delta(3, 1, true)).toMatchObject({ change: 2, tone: "worse" }); expect(P.delta(3, 1, false).tone).toBe("better"); expect(P.delta(1, 1, true).tone).toBe("same");
  });
  it("prOfSession order: branch, task pr, issue", () => {
    const prs = [pr({ number: 7, branch: "feat" }), pr({ number: 8, closes: [5] }), pr({ number: 9, closes: [5] })];
    const s = (o: object) => ({ branch: null, first_prompt: null, project: "r", ...o }) as never;
    expect(P.prOfSession(s({ branch: "feat" }), prs)?.number).toBe(7); expect(P.prOfSession(s({ branch: "feat", project: "other" }), prs)).toBeNull();
    expect(P.prOfSession(s({ first_prompt: "fix pr #7" }), prs)?.number).toBe(7); expect(P.prOfSession(s({ first_prompt: "see issue #5" }), prs)?.number).toBe(9);
    expect(P.prOfSession(s({ issue: "o/r#5" }), prs)?.number).toBe(9); expect(P.prOfSession(s({ issue: "bad" }), prs)).toBeNull(); expect(P.prOfSession(s({ issue: "o/x#5" }), prs)).toBeNull();
    expect(P.prOfSession(s({ branch: "main" }), [pr({ number: 7, branch: "main" })])).toBeNull();
  });
});
