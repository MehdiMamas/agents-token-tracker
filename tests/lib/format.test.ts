// HB4 (format, tz, pct-tick), HB3 (chart-type, chat-view), HB5 (percent, rate, honest). Values are the frames' rows.
import { describe, expect, it } from "vitest";
import { compact, int, usd, tierOf, splitTierOf, stripWorktree, wakeLabel, rootSql, wakeKeySql, splitTierSql } from "../../src/lib/format";
import { addDays, daysDiff, localDay, normalizeTz, sqlTz, tzOffset, zonedMidnight } from "../../src/lib/tz";
import { pctTick } from "../../src/lib/pct-tick";
import { chartFromParams, cumulate, parseLegacy, parseShape, parseStored, parseValues, pctAxis, DEFAULT_CHART } from "../../src/lib/chart-type";
import { clampItem, mountedRows, promptTitle, shouldFetchNextPage } from "../../src/lib/chat-view";

describe("usd", () => {
  it.each([[12345, "$12.3K"], [1e6, "$1M"], [10000, "$10K"], [100.4, "$100"], [100.5, "$101"], [1234.5, "$1,235"], [9999.5, "$10,000"], [9999.99, "$10,000"],
    [0.996, "$1.00"], [0.999, "$1.00"], [99.995, "$100.00"], [99.999, "$100.00"], [50, "$50.00"], [0.01, "$0.01"], [0.994, "$0.99"],
    [0.0004, "$0.000"], [0.0049, "$0.005"], [0.00999, "$0.010"], [0, "$0"], [-5, "$0"], [NaN, "$0"]])("%s -> %s", (n, s) => expect(usd(n)).toBe(s));
});
describe("compact", () => {
  it.each([[-1500, "-1.5K"], [1050, "1.05K"], [10000, "10K"], [1000, "1K"], [1049, "1.05K"], [999500, "1000K"], [999999, "1000K"], [99999, "100K"],
    [0.4, "0"], [999.5, "1000"], [-5, "-5"], [NaN, "NaN"], [1.234e15, "1234T"], [1.5e9, "1.5B"], [2.5e12, "2.5T"], [150000, "150K"], [15000, "15K"]])("%s -> %s", (n, s) => expect(compact(n)).toBe(s));
});
describe("int", () => {
  it.each([[0.5, "1"], [1.5, "2"], [2.5, "3"], [-0.5, "-0"], [-1.5, "-1"], [1234567.5, "1,234,568"], [NaN, "NaN"], [0, "0"]])("%s -> %s", (n, s) => expect(int(n)).toBe(s));
});
describe("tiers, worktrees, wake labels, SQL text", () => {
  it("tierOf is exact and case sensitive", () => {
    for (const t of ["opus", "sonnet", "haiku", "fable", "other"]) expect(tierOf(t)).toBe(t);
    for (const t of ["Opus", "", "opus-helper"]) expect(tierOf(t)).toBe("other");
  });
  it("splitTierOf keeps only opus-helper", () => {
    expect(splitTierOf("opus-helper")).toBe("opus-helper");
    expect(splitTierOf("sonnet")).toBe("sonnet");
    expect(splitTierOf("x")).toBe("other");
  });
  it.each([[null, ""], [undefined, ""], ["", ""], ["repo/.worktrees/x", "repo"], ["repo/.worktree/x", "repo"], ["repo/.claude/worktrees/x", "repo"], ["repo\\.claude\\worktrees\\x/y", "repo"],
    ["repo//", "repo"], ["a/.WORKTREES/b", "a"], ["/", ""], ["a/.claudeworktrees/b", "a/.claudeworktrees/b"], ["repo/worktrees/x", "repo/worktrees/x"]])("stripWorktree %s", (p, r) => expect(stripWorktree(p as string)).toBe(r));
  it("wakeLabel", () => {
    expect(wakeLabel("user")).toBe("You");
    expect(wakeLabel("task-notification")).toBe("Task finished");
    expect(wakeLabel("idle")).toBe("Helper idle");
    expect(wakeLabel("teammate")).toBe("Teammate message");
    expect(wakeLabel("system")).toBe("System/hook");
    expect(wakeLabel("subagent")).toBe("Subagent work");
    expect(wakeLabel("mod")).toBe("Mod calls");
    expect(wakeLabel("unknown")).toBe("Unknown");
    expect(wakeLabel("")).toBe("");
    expect(wakeLabel("zzz")).toBe("zzz");
  });
  it("SQL fragments", () => {
    expect(rootSql()).toBe("regexp_replace(split_part(m.session_id, '/', 1), '^mr:', '')");
    const w = wakeKeySql("x");
    expect(w.indexOf("'mr:%'")).toBeLessThan(w.indexOf("'%/%'"));
    expect(w).toContain("coalesce(x.wake_source, 'unknown')");
    expect(splitTierSql("x")).toContain("'opus-helper'");
  });
});
describe("tz", () => {
  it("normalizeTz", () => {
    for (const bad of [5, null, "", "Europe/Berlin; drop", "Mars/Base", "A".repeat(64), "A".repeat(65)]) expect(normalizeTz(bad)).toBe("UTC");
    for (const ok of ["utc", "EST5EDT", "Etc/GMT+5", "Asia/Kolkata"]) expect(normalizeTz(ok)).toBe(ok);
  });
  it("tzOffset", () => {
    const t = (s: string) => Date.parse(s);
    expect(tzOffset(t("2026-07-01T12:00:00Z"), "UTC")).toBe(0);
    expect(tzOffset(t("2026-07-01T12:00:00Z"), "America/New_York")).toBe(-14_400_000);
    expect(tzOffset(t("2026-01-01T12:00:00Z"), "America/New_York")).toBe(-18_000_000);
    expect(tzOffset(t("2026-01-01T12:00:00Z"), "Asia/Kolkata")).toBe(19_800_000);
    expect(tzOffset(t("2026-07-01T12:00:00Z"), "Nope/Zone")).toBe(0);
    expect(tzOffset(t("2026-07-01T12:00:00.900Z"), "America/New_York")).toBe(-14_400_000);
  });
  it("addDays and daysDiff ignore DST", () => {
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-10-14", 0)).toBe("2026-10-14");
    expect(daysDiff("2026-10-14", "2026-10-10")).toBe(-4);
    expect(daysDiff("2026-10-14", "2026-10-14")).toBe(0);
    expect(daysDiff("2026-01-01", "2027-01-01")).toBe(365);
  });
  it("zonedMidnight and localDay", () => {
    expect(new Date(zonedMidnight("2026-03-08", "America/New_York")).toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(new Date(zonedMidnight("2026-11-01", "America/New_York")).toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(new Date(zonedMidnight("2026-10-14", "Asia/Kolkata")).toISOString()).toBe("2026-10-13T18:30:00.000Z");
    expect(new Date(zonedMidnight("2026-10-14", "UTC")).toISOString()).toBe("2026-10-14T00:00:00.000Z");
    expect(new Date(zonedMidnight("2026-10-14", "Bad/Zone")).toISOString()).toBe("2026-10-14T00:00:00.000Z");
    expect(localDay(Date.parse("2026-10-14T03:00:00Z"), "America/New_York")).toBe("2026-10-13");
    expect(localDay(Date.parse("2026-10-14T03:00:00Z"), "UTC")).toBe("2026-10-14");
    expect(localDay(Date.parse("2026-10-14T23:00:00Z"), "Asia/Tokyo")).toBe("2026-10-15");
  });
  it("sqlTz never lets a quote through", () => {
    expect(sqlTz("bad'; drop")).toBe("'UTC'");
    expect(sqlTz("America/Chicago")).toBe("'America/Chicago'");
  });
});
describe("pctTick", () => {
  it.each([[0, "0%"], [2, "2%"], [100, "100%"], [0.4, "0.4%"], [1.2, "1.2%"], [1.25, "1.3%"], [1.05, "1.1%"], [1.04, "1%"], [0.04, "0%"], [33.333, "33.3%"], [2.0000001, "2%"], [1e-9, "0%"], [-0.5, "-0.5%"]])("%s -> %s", (v, s) => expect(pctTick(v)).toBe(s));
});
describe("chart-type", () => {
  it("parsers", () => {
    expect(parseShape("bars")).toBe("bars"); expect(parseShape("area")).toBeNull(); expect(parseShape(5)).toBeNull();
    expect(parseValues("cumulative")).toBe("cumulative"); expect(parseValues("x")).toBeNull();
    expect(parseLegacy("day")).toEqual({ shape: "bars", values: "bucket" });
    expect(parseLegacy("bars")).toEqual({ shape: "bars", values: "bucket" });
    expect(parseLegacy("line")).toEqual({ shape: "line", values: "bucket" });
    expect(parseLegacy("cumulative")).toEqual({ shape: "line", values: "cumulative" });
    expect(parseLegacy("area")).toBeNull();
  });
  it("chartFromParams", () => {
    const p = (o: Record<string, string>) => (k: string) => o[k] ?? null;
    expect(chartFromParams(p({ shape: "line" }))).toEqual({ shape: "line", values: "bucket" });
    expect(chartFromParams(p({ values: "cumulative" }), { shape: "line", values: "bucket" })).toEqual({ shape: "line", values: "cumulative" });
    expect(chartFromParams(p({ shape: "x", values: "cumulative" }))).toEqual({ shape: "bars", values: "cumulative" });
    expect(chartFromParams(p({ chart: "cumulative" }))).toEqual({ shape: "line", values: "cumulative" });
    expect(chartFromParams(p({ chart: "line", shape: "bars" }))).toEqual({ shape: "bars", values: "bucket" });
    expect(chartFromParams(p({}))).toBeNull();
  });
  it("parseStored", () => {
    expect(parseStored(null)).toBeNull(); expect(parseStored("")).toBeNull();
    expect(parseStored("line")).toEqual({ shape: "line", values: "bucket" });
    expect(parseStored("day")).toEqual({ shape: "bars", values: "bucket" });
    expect(parseStored('{"shape":"line"}')).toEqual({ shape: "line", values: "bucket" });
    expect(parseStored('{"values":"cumulative"}')).toEqual({ shape: "bars", values: "cumulative" });
    for (const bad of ['{"shape":"x","values":"y"}', "{bad", "null", '"str"']) expect(parseStored(bad)).toBeNull();
    expect(DEFAULT_CHART).toEqual({ shape: "bars", values: "bucket" });
  });
  it("cumulate", () => {
    const rows = [{ a: 1, b: 2, total: 3, x: "k" }, { a: 2, b: 0, total: 2, x: "l" }];
    expect(cumulate(rows, ["a", "b"] as const)[1]).toEqual({ a: 3, b: 2, total: 5, x: "l" });
    expect(rows[1].a).toBe(2);
    expect(cumulate([], ["a"] as const)).toEqual([]);
  });
  it("pctAxis", () => {
    const t = (m: number) => pctAxis(m).ticks;
    for (const m of [0, 100, -3, NaN]) expect(t(m)).toEqual([0, 25, 50, 75, 100]);
    expect(t(100.1)).toEqual([0, 50, 100, 125]); expect(t(101)).toEqual([0, 50, 100, 125]);
    expect(t(200)).toEqual([0, 50, 100, 150, 200]); expect(t(201)).toEqual([0, 75, 150, 225]);
    expect(t(400)).toEqual([0, 100, 200, 300, 400]); expect(t(401)).toEqual([0, 125, 250, 375, 425]);
  });
});
describe("chat-view", () => {
  it("shouldFetchNextPage", () => {
    // The frame's example row says "last 4 -> false" but its own formula (last >= rows - 1 - threshold = 4) gives true; the formula wins.
    expect(shouldFetchNextPage(3, 10, true, false)).toBe(false);
    expect(shouldFetchNextPage(4, 10, true, false)).toBe(true);
    expect(shouldFetchNextPage(5, 10, true, false)).toBe(true);
    expect(shouldFetchNextPage(0, 3, true, false)).toBe(true);
    expect(shouldFetchNextPage(3, 10, true, false, 6)).toBe(true);
    expect(shouldFetchNextPage(9, 10, false, false)).toBe(false);
    expect(shouldFetchNextPage(9, 10, true, true)).toBe(false);
    expect(shouldFetchNextPage(0, 0, true, false)).toBe(false);
    expect(shouldFetchNextPage(-1, 10, true, false)).toBe(false);
  });
  it("clampItem", () => {
    expect(clampItem("a".repeat(1500), false)).toEqual({ text: "a".repeat(1500), clipped: false });
    expect(clampItem("a".repeat(1501), false)).toEqual({ text: "a".repeat(1500), clipped: true });
    expect(clampItem("a".repeat(1501), true).clipped).toBe(false);
    expect(clampItem("", false)).toEqual({ text: "", clipped: false });
    expect(clampItem("abcd", false, 3)).toEqual({ text: "abc", clipped: true });
  });
  it("mountedRows", () => {
    const m = (s: number, v: number, c = 100) => mountedRows(s, v, 50, c);
    expect(m(0, 100)).toEqual({ start: 0, end: 4, mounted: 5 });
    expect(m(1000, 100)).toEqual({ start: 17, end: 24, mounted: 8 });
    expect(m(1e6, 100)).toEqual({ start: 96, end: 99, mounted: 4 });
    expect(m(25, 100)).toEqual({ start: 0, end: 5, mounted: 6 });
    expect(m(0, 0)).toEqual({ start: 0, end: 2, mounted: 3 });
    expect(m(-50, 100).start).toBe(0);
    expect(m(0, 100, 0)).toEqual({ start: 0, end: -1, mounted: 0 });
    expect(mountedRows(0, 100, 0, 10)).toEqual({ start: 0, end: -1, mounted: 0 });
  });
  it("promptTitle", () => {
    expect(promptTitle("x".repeat(500))).toHaveLength(400);
    expect(promptTitle("short")).toBe("short");
    expect(promptTitle("")).toBe("");
  });
});
