// HelperBranches6 (small lib helpers): one case per branch row on the frame.
import { describe, expect, it, vi } from "vitest";
import { routingWindow, versusBaseline } from "../../src/lib/routing-baseline";
import { acctCond, acctCondText } from "../../src/lib/account-sql";
import { MAX_RESETS, splitWeek } from "../../src/lib/reset-periods";
import { compareVersions, newestUploadMs, newestVersion, pcFlags } from "../../src/lib/pc-status";
import { isGithubSource, sourceLabel, sourcesSummary } from "../../src/lib/source";
import { isJunkProject, isTooling, projectLabel } from "../../src/lib/projects";
import { agoShort, cumulative, duration, level, shortId, tokensByTier } from "../../src/lib/session-view";
import { cachedApi, clearTtlCaches, ttlCache } from "../../src/lib/ttl-cache";
import { normalizeCoverage } from "../../src/lib/scan-coverage";
import { isCiPc } from "../../src/lib/pc-owner";

describe("routing baseline", () => {
  it("window starts 2026-10-15 inclusive", () => {
    expect([routingWindow("2026-10-14"), routingWindow("")]).toEqual([null, null]);
    expect(routingWindow("2026-10-15")).toEqual({ from: "2026-10-15", to: "2026-10-15" }); expect(routingWindow("2026-11-02")).toEqual({ from: "2026-10-15", to: "2026-11-02" });
  });
  it("versus baseline", () => {
    expect(versusBaseline(5, 10)).toEqual({ delta: -5, pct: -0.5 }); expect(versusBaseline(15, 10)).toEqual({ delta: 5, pct: 0.5 });
    expect(versusBaseline(5, 0)).toEqual({ delta: 5, pct: null }); expect(versusBaseline(5, -2)).toEqual({ delta: 7, pct: null }); expect(versusBaseline(0, 0)).toEqual({ delta: 0, pct: null });
  });
});
describe("account sql", () => {
  it("acctCond", () => {
    for (const s of [null, undefined, "", "all"]) expect(acctCond(s, "a", 3)).toEqual({ sql: "(a is null or a not like 'c0dec0dec0dec0de%')", args: [] });
    expect(acctCond("x", "a", 3)).toEqual({ sql: "a = $3", args: ["x"] }); expect(acctCond("x,y", "a", 3)).toEqual({ sql: "a = any($3::text[])", args: [["x", "y"]] });
    expect(acctCond("unknown", "a", 3)).toEqual({ sql: "a is null", args: [] }); expect(acctCond("x,unknown", "a", 3)).toEqual({ sql: "(a = $3 or a is null)", args: ["x"] });
  });
  it("acctCondText has no null branch", () => {
    expect(acctCondText("unknown", "a", 2)).toEqual({ sql: "a = $2", args: ["unknown"] }); expect(acctCondText("x,y", "a", 3).sql).toBe("a = any($3::text[])");
    for (const s of ["", "all"]) expect(acctCondText(s, "a", 3).sql).toContain("not like");
  });
});
describe("splitWeek", () => {
  const week = { from: "2026-10-12T00", to: "2026-10-19T00" };
  it("rounds to the nearest hour, drops edge and bad cuts, merges equal hours", () => {
    expect(splitWeek(week, ["2026-10-13T10:29:59Z"])[0].to).toBe("2026-10-13T10"); expect(splitWeek(week, ["2026-10-13T10:30:00Z"])[0].to).toBe("2026-10-13T11");
    expect(splitWeek(week, ["bad", "2026-10-12T00:20:00Z", "2026-10-18T23:40:00Z"])).toEqual([]);
    expect(splitWeek(week, ["2026-10-12T00:40:00Z"])).toHaveLength(2); expect(splitWeek(week, ["2026-10-18T23:20:00Z"])).toHaveLength(2);
    expect(splitWeek(week, ["2026-10-13T10:10:00Z", "2026-10-13T09:50:00Z"])).toHaveLength(2);
  });
  it("uses the earliest 9 cuts and the periods are consecutive", () => {
    expect(MAX_RESETS).toBe(9);
    const many = Array.from({ length: 12 }, (_, i) => `2026-10-${13 + Math.floor(i / 2)}T${String(i % 2 ? 12 : 2).padStart(2, "0")}:00:00Z`);
    const p = splitWeek(week, many); expect(p).toHaveLength(10);
    expect(p[0].from).toBe(week.from); expect(p[9].to).toBe(week.to); for (let i = 1; i < p.length; i++) expect(p[i].from).toBe(p[i - 1].to);
  });
});
describe("pc status", () => {
  it("compare and newest", () => {
    expect([compareVersions("1.2", "1.2.0"), compareVersions("1.2.x", "1.2.0"), compareVersions("", undefined)]).toEqual([0, 0, 0]);
    expect(compareVersions("2", "1.9.9")).toBeGreaterThan(0); expect(compareVersions("1.10", "1.9")).toBeGreaterThan(0); expect(compareVersions("1.2", "")).toBe(1); expect(compareVersions(undefined, "1.2")).toBe(-1);
    const pc = (v: string | null) => ({ client_version: v, last_upload_at: "2026-10-14T00:00:00Z" }) as never;
    expect(newestVersion([], "1.2")).toBe("1.2"); expect(newestVersion([pc("1.3"), pc(null), pc("1.1")], "1.2")).toBe("1.3"); expect(newestVersion([pc("1.1")], "1.2")).toBe("1.2"); expect(newestVersion([], null)).toBeNull();
  });
  it("flags and newest upload", () => {
    const now = Date.parse("2026-10-14T12:00:00Z"); const at = (h: number) => new Date(now - h * 3600_000).toISOString();
    const f = (v: string | null, up: string, newest: string | null) => pcFlags({ client_version: v, last_upload_at: up } as never, newest, now);
    expect(f(null, at(1), "1.0")).toEqual({ outdated: true, silentHours: null }); expect(f("1.0", at(1), null).outdated).toBe(false); expect(f("1.0", at(1), "").outdated).toBe(false);
    expect(f("1.0", at(6), "1.0").silentHours).toBe(6); expect(f("1.0", new Date(now - 6 * 3600_000 + 1000).toISOString(), "1.0").silentHours).toBeNull(); expect(f("1.0", at(7.9), "1.0").silentHours).toBe(7);
    expect(f("1.0", at(-1), "1.0").silentHours).toBeNull(); expect(f("1.0", "nope", "1.0").silentHours).toBeNull();
    expect(newestUploadMs([])).toBeNull(); expect(newestUploadMs([{ last_upload_at: "nope" }] as never)).toBeNull(); expect(newestUploadMs([{ last_upload_at: at(2) }, { last_upload_at: at(1) }, { last_upload_at: "x" }] as never)).toBe(now - 3600_000);
  });
});
describe("source", () => {
  it("github or computer", () => {
    expect(sourceLabel("ci:o/r#a#b")).toMatchObject({ kind: "github", repo: "o/r", secret: "a#b", label: "GitHub · o/r", title: "GitHub repo o/r (secret a#b)" });
    expect(sourceLabel("ci:o/r#")).toMatchObject({ secret: "", title: "GitHub repo o/r" }); expect(sourceLabel("ci:")).toMatchObject({ kind: "github", repo: "" });
    for (const c of ["CI:o/r", "xci:o/r", "laptop"]) expect(sourceLabel(c)).toMatchObject({ kind: "computer", label: c, title: `Computer ${c}` });
    expect(isGithubSource("ci:o/r")).toBe(true); expect(isCiPc("ci:x")).toBe(true); expect(isCiPc("CI:x")).toBe(false);
    expect([sourcesSummary([]), sourcesSummary(["A", "B"]), sourcesSummary(["A", "ci:o/r#1"]), sourcesSummary(["ci:"]), sourcesSummary(["ci:o/r", "ci:o/r#2"])]).toEqual(["", "A, B", "A + GitHub: o/r", "GitHub: ", "GitHub: o/r"]);
  });
});
describe("projects", () => {
  it("junk names", () => {
    for (const j of [null, undefined, "x", "ab", "v1", "bob", "Bob", ".hidden", "Users", "TMP", "scratchpad", "C--Users-x", "new folder 2", "tmp.abc", "scratch-2026-10-14-abcdef", "1.2", "v1.2.3", "123e4567-e89b-12d3-a456-426614174000", "abcdef0123456789"]) expect(isJunkProject(j, ["Bob"]), String(j)).toBe(true);
    for (const r of ["my-home", "abc", " abc ", "abcdef012345678"]) expect(isJunkProject(r, ["Bob"]), r).toBe(false);
    expect(projectLabel("x", [])).toBe("(no project)"); expect(projectLabel(" repo ", [])).toBe(" repo ");
  });
  it("tooling", () => { vi.stubEnv("TRACKER_TOOLING", "claude-sync, gh-runners*, claude-token-tracker"); expect([isTooling(null), isTooling(""), isTooling("claude-sync-x"), isTooling("gh-runner"), isTooling("gh-runners"), isTooling("gh-runners-2"), isTooling(" Claude-Token-Tracker ")]).toEqual([false, false, false, false, true, true, true]); vi.unstubAllEnvs(); expect([isTooling("claude-token-tracker"), isTooling("gh-runners")]).toEqual([true, false]); });
});
describe("session view", () => {
  it("shortId, duration, level, agoShort, cumulative", () => {
    expect(shortId("abcdefghij")).toBe("abcdefgh");
    expect([499, 500, 59_499, 59_500, 3_599_499, 3_599_500, 3_660_000, 86_399_000 - 500, 86_400_000, 172_800_000, -5].map(duration)).toEqual(["0s", "1s", "59s", "1m", "59m", "1h 00m", "1h 01m", "23h 59m", "1d 0h", "2d 0h", "0s"]);
    expect(duration(NaN)).toBe("NaNd NaNh");
    expect([79.9, 80, 94.99, 95, 150, -1].map(level)).toEqual(["ok", "warn", "warn", "crit", "crit", "ok"]);
    const now = 1_000_000_000; expect([4000, 5000, 59_000, 59_500, 3_600_000, 90_000_000, -5000].map((d) => agoShort(now, now - d))).toEqual(["just now", "5s ago", "59s ago", "1m ago", "1h ago", "25h ago", "just now"]);
    expect(cumulative([1, -3, 5].map((cost, i) => ({ t: String(i), cost })))).toEqual([{ t: "0", total: 1 }, { t: "1", total: -2 }, { t: "2", total: 3 }]); expect(cumulative([])).toEqual([]);
  });
  it("tokensByTier merges models, drops empty tiers, fixed order", () => {
    const t = tokensByTier([{ key: "claude-opus-4", tokens: 5 }, { key: "claude-opus-4-1", tokens: 3 }, { key: "claude-haiku-5-5", tokens: 2 }, { key: "claude-sonnet-5-5", tokens: 0 }, { key: "weird", tokens: 7 }]);
    expect(t.map((x) => x.tier)).toEqual(expect.arrayContaining(["opus", "haiku", "other"])); expect(t.find((x) => x.tier === "opus")?.value).toBe(8); expect(t.some((x) => x.tier === "sonnet")).toBe(false); expect(tokensByTier([])).toEqual([]);
  });
});
describe("ttl cache", () => {
  it("hit window, shared promise, rejection removed, eviction at 200", async () => {
    const c = ttlCache<number>(100); let n = 0; const load = async () => ++n;
    await c("k", load, 1000); await c("k", load, 1099); expect(n).toBe(1); await c("k", load, 1100); expect(n).toBe(2);
    const [a, b] = await Promise.all([c("s", load, 5000), c("s", load, 5000)]); expect(a).toBe(b);
    let tries = 0; const bad = async () => { tries++; throw new Error("x"); };
    await expect(c("bad", bad, 9000)).rejects.toThrow(); await expect(c("bad", bad, 9000)).rejects.toThrow(); expect(tries).toBe(2);
    for (let i = 0; i < 260; i++) await c(`e${i}`, load, 20_000);
    expect(c.drop("e0")).toBe(false); expect(c.drop("e259")).toBe(true);
  });
  it("cachedApi shares by person and input; clearTtlCaches resets", async () => {
    clearTtlCaches(); let n = 0; const l = async () => ++n;
    await cachedApi("p", "i", l); await cachedApi("p", "i", l); expect(n).toBe(1); await cachedApi("q", "i", l); expect(n).toBe(2); clearTtlCaches(); await cachedApi("p", "i", l); expect(n).toBe(3);
  });
});
describe("scan coverage", () => {
  const ok = { failed: [], planned: ["a/b"], ok: ["a/b"], run_id: "r", finished: true };
  it("validation messages", () => {
    for (const bad of [null, "s", 3]) expect(() => normalizeCoverage(bad)).toThrow("coverage must be an object");
    expect(() => normalizeCoverage({ ...ok, failed: undefined })).toThrow("invalid failed list"); expect(() => normalizeCoverage({ ...ok, failed: {} })).toThrow("invalid failed list");
    expect(() => normalizeCoverage({ ...ok, planned: "x" })).toThrow("invalid repo list"); expect(() => normalizeCoverage({ ...ok, ok: Array(2001).fill("a/b") })).toThrow("invalid repo list");
    expect(() => normalizeCoverage({ ...ok, ok: Array(2000).fill("a/b") })).not.toThrow();
    for (const r of ["bad", "a b/c", "a/b/c"]) expect(() => normalizeCoverage({ ...ok, planned: [r] })).toThrow("invalid repo name");
    expect(() => normalizeCoverage({ ...ok, failed: [null] })).toThrow("invalid repo name"); expect(() => normalizeCoverage({ ...ok, ok: ["a.b-c_d/e"] })).not.toThrow();
  });
  it("run_id, finished, reason", () => {
    const n = normalizeCoverage({ ...ok, run_id: "x".repeat(80), finished: "true", failed: [{ repo: "a/b", reason: "y".repeat(300) }, { repo: "a/c", reason: 5 }] } as never) as never as { run_id: string; finished: boolean; failed: { reason?: string }[] };
    expect(n.run_id).toHaveLength(64); expect(n.finished).toBe(false);
    expect(normalizeCoverage({ ...ok, run_id: 5 } as never).run_id).toBe("");
  });
});
