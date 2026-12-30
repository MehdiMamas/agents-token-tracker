// HB5: percent.ts, rate.ts, honest.ts.
import { describe, expect, it } from "vitest";
import { addBreakdownPct, addSeriesPct, addSessionPct, bucketMid, calibrate, effectiveRate, fmtPct, pickRate, usdToPct } from "../../src/lib/percent";
import { changeTone, costPerActiveHour, costPerMessage, costPerMillionSplit, costPerMillionTokens, mtokPerActiveHour, savedByRouting, tokensPerActiveHour } from "../../src/lib/rate";
import { bootstrapMedianCi, clearlyDifferent, coverageOf, isSettling, median, sampleOf, settledGood, settlingNote, tooFew, wilson } from "../../src/lib/honest";

describe("calibrate", () => {
  it("needs 3% and spend", () => {
    expect(calibrate(1, 2, 12, 40)?.usdPer100).toBe(30);
    expect(calibrate(1, 2, 12, 3)?.usdPer100).toBe(400);
    for (const [s, u] of [[12, 2.99], [12, NaN], [0, 10], [-1, 10], [NaN, 10]]) expect(calibrate(1, 2, s, u)).toBeNull();
  });
});
describe("pickRate", () => {
  const c = (start: number, end: number, r: number) => ({ start, end, usdPer100: r });
  it("distance rules", () => {
    expect(pickRate([], 5)).toBeNull();
    const cs = [c(100, 200, 1), c(300, 400, 2)];
    expect(pickRate(cs, 100)).toBe(1); expect(pickRate(cs, 200)).toBe(1);
    expect(pickRate(cs, 250)).toBe(2); expect(pickRate(cs, 249)).toBe(1); expect(pickRate(cs, 251)).toBe(2);
    expect(pickRate(cs, 0)).toBe(1); expect(pickRate(cs, 1e9)).toBe(2);
    expect(pickRate([c(100, 200, 1), c(150, 300, 2)], 160)).toBe(2);
  });
});
describe("usdToPct and bucketMid", () => {
  it("usdToPct", () => {
    expect(usdToPct(5, 10)).toBe(50); expect(usdToPct(0, 10)).toBe(0); expect(usdToPct(-5, 10)).toBe(-50);
    for (const r of [null, 0, -1, NaN]) expect(usdToPct(5, r)).toBeNull();
  });
  it("bucketMid", () => {
    expect(bucketMid("2026-10-14")).toBe(Date.parse("2026-10-14T12:00:00Z"));
    expect(bucketMid("2026-10-14T05:00:00Z")).toBe(Date.parse("2026-10-14T05:30:00Z"));
  });
});
describe("series and rates", () => {
  const rate = [{ start: 0, end: 9e15, usdPer100: 10 }];
  it("addSeriesPct", () => {
    const out = addSeriesPct([{ t: "2026-10-14", cost: { opus: 5, sonnet: 2 }, foo: 1 } as never], rate);
    expect(out[0]).toMatchObject({ pct: { opus: 50, sonnet: 20 }, totalPct: 70, foo: 1 });
    expect(addSeriesPct([{ t: "2026-10-14", cost: { opus: 5 } } as never], [])[0]).toMatchObject({ pct: {}, totalPct: 0 });
    expect(addSeriesPct([], rate)).toEqual([]);
  });
  it("effectiveRate", () => {
    expect(effectiveRate([{ totalPct: 70, totalCost: 7 }, { totalPct: 0, totalCost: 3 }, { totalCost: 2 }] as never)).toBe(10);
    expect(effectiveRate([])).toBeNull();
    expect(effectiveRate([{ totalPct: 0, totalCost: 3 }] as never)).toBeNull();
    expect(effectiveRate([{ totalPct: -5, totalCost: 3 }, { totalPct: 10, totalCost: 1 }] as never)).toBe(20);
  });
  it("breakdown and sessions", () => {
    const rows = [{ key: "a", cost: 5, byTier: [{ tier: "opus", cost: 2 }] }, { key: "b", cost: 1 }] as never[];
    const out = addBreakdownPct(rows, 10) as never as { pct: number; byTier?: { pct: number }[] }[];
    expect(out[0].pct).toBe(50); expect(out[0].byTier?.[0].pct).toBe(20); expect(out[1].byTier).toBeUndefined();
    expect((addBreakdownPct(rows, null) as never as { pct: null }[])[0].pct).toBeNull();
    const ses = addSessionPct([{ last_active: "2026-10-14T00:00:00Z", cost: 5, byTier: [] }, { last_active: null, cost: 5, byTier: [] }] as never, [{ start: 0, end: 9e15, usdPer100: 10 }]) as never as { pct: number | null }[];
    expect(ses[0].pct).toBe(50); expect(ses[1].pct).toBe(50);
    expect((addSessionPct([{ last_active: "2026-10-14T00:00:00Z", cost: 5, byTier: [] }] as never, []) as never as { pct: null }[])[0].pct).toBeNull();
  });
});
describe("fmtPct", () => {
  it.each([[100.4, "100%"], [999.5, "1,000%"], [1234.5, "1,235%"], [99.94, "99.9%"], [99.95, "100.0%"], [99.99, "100.0%"], [10, "10.0%"], [0.004, "0.00%"], [0.005, "0.01%"], [9.999, "10.00%"], [0, "0%"], [-3, "0%"], [NaN, "0%"]])("%s -> %s", (v, s) => expect(fmtPct(v)).toBe(s));
});
describe("rate", () => {
  it("per-hour and per-million", () => {
    expect(tokensPerActiveHour({ tokens: 6e6, active_minutes: 120 })).toBe(3e6);
    expect(costPerActiveHour({ cost: 30, active_minutes: 120 })).toBe(15);
    expect(costPerMillionTokens({ cost: 30, tokens: 6e6 })).toBe(5);
    expect(mtokPerActiveHour({ tokens: 6e6, active_minutes: 120 })).toBe(3);
    for (const m of [0, -5]) { expect(tokensPerActiveHour({ tokens: 1, active_minutes: m })).toBeNull(); expect(costPerActiveHour({ cost: 1, active_minutes: m })).toBeNull(); expect(mtokPerActiveHour({ tokens: 1, active_minutes: m })).toBeNull(); }
    expect(costPerMillionTokens({ cost: 1, tokens: 0 })).toBeNull();
  });
  it("changeTone", () => {
    expect(changeTone(0, true)).toBe("same"); expect(changeTone(-1, true)).toBe("better"); expect(changeTone(1, true)).toBe("worse");
    expect(changeTone(-1, false)).toBe("worse"); expect(changeTone(NaN, true)).toBe("worse"); expect(changeTone(NaN, false)).toBe("better");
  });
  it("costPerMessage and savedByRouting", () => {
    expect(costPerMessage({ cost: 30, messages: 4 })).toBe(7.5); expect(costPerMessage({ cost: 30, messages: 0 })).toBeNull(); expect(costPerMessage({ cost: 30, messages: -1 })).toBeNull();
    for (const o of [0, -1, NaN]) expect(savedByRouting({ cost: 1, opus_cost: o })).toBeNull();
    expect(savedByRouting({ cost: 120, opus_cost: 100 })).toEqual({ opus: 100, saved: -20, pct: -20 });
    expect(savedByRouting({ cost: 0, opus_cost: 10 })?.pct).toBe(100);
  });
  it("costPerMillionSplit sums to the headline", () => {
    expect(costPerMillionSplit({ tokens: 0, cost: 10 }, [])).toBeNull();
    expect(costPerMillionSplit({ tokens: 1e6, cost: 0 }, [])).toBeNull();
    const tier = (o: object) => ({ tier: "opus", model: "claude-opus-5-5", input: 0, output: 0, cache_read: 0, cache_write: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });
    const a = costPerMillionSplit({ tokens: 1e6, cost: 10 }, [tier({ input: 1e6 }) as never]);
    expect(a).toMatchObject({ input: 10 });
    const b = costPerMillionSplit({ tokens: 1e6, cost: 10 }, [tier({ cache_write: 1e6 }) as never]);
    expect(b).toMatchObject({ cache_write: 10 });
    expect(costPerMillionSplit({ tokens: 1e6, cost: 10 }, [tier({ tier: "other", input: 1 }) as never])).toBeNull();
  });
});
describe("honest", () => {
  it("wilson", () => {
    expect(wilson(1, 0)).toBeNull(); expect(wilson(1, NaN)).toBeNull();
    expect(wilson(15, 10)).toEqual(wilson(10, 10));
    const z = wilson(0, 10)!; expect(z.lo).toBe(0); expect(z.hi).toBeCloseTo(0.2775, 3);
    const w = wilson(12, 40)!; expect(w.lo).toBeCloseTo(0.1807, 3); expect(w.hi).toBeCloseTo(0.4543, 3);
    expect(wilson(10, 10)!.lo).toBeCloseTo(0.722, 3); expect(wilson(10, 10)!.hi).toBe(1);
    expect(wilson(-3, 10)!.hi).toBeCloseTo(0.2775, 3);
    expect(Number.isNaN(wilson(NaN, 10)!.lo)).toBe(true);
  });
  it("tooFew and sampleOf", () => {
    expect(tooFew(29)).toBe(true); expect(tooFew(30)).toBe(false); expect(tooFew(0)).toBe(true); expect(tooFew(NaN)).toBe(true);
    expect(sampleOf(12, 40, "PRs").text).toBe("12 of 40 PRs · 95% 18%–45%");
    expect(sampleOf(3, 10).text).toBe("3 of 10 · 95% 11%–60% · too few to tell");
    expect(sampleOf(0, 0).text).toBe("0 of 0 · too few to tell");
    expect(sampleOf(30, 30, "x").text).toBe("30 of 30 x · 95% 89%–100%");
  });
  it("clearlyDifferent", () => {
    const s = (k: number, n: number) => sampleOf(k, n);
    expect(clearlyDifferent(s(5, 100), s(60, 100))).toBe(true); expect(clearlyDifferent(s(60, 100), s(5, 100))).toBe(true); expect(clearlyDifferent(s(5, 100), s(50, 100))).toBe(true);
    expect(clearlyDifferent(s(5, 100), s(5, 10))).toBe(false); expect(clearlyDifferent(s(5, 100), s(0, 0))).toBe(false);
    expect(clearlyDifferent({ ...s(5, 100), ci: { lo: 0, hi: 0.5 } }, { ...s(5, 100), ci: { lo: 0.5, hi: 1 } })).toBe(false);
  });
  it("settling", () => {
    for (const n of [0, -1, NaN]) expect(settlingNote(n, 10)).toBeNull();
    expect(settlingNote(3, 10)).toBe("3 of 10 PRs still settling (the 7-day window): the number can still move");
    expect(settlingNote(1, 1, "sessions", "a week")).toBe("1 of 1 sessions still settling (a week): the number can still move");
    expect(settledGood({ good: 7, rework_pending: 3 })).toBe(4); expect(settledGood({ good: 2, rework_pending: 5 })).toBe(0);
    expect(isSettling({ merged: 0, rework_pending: 0 })).toBe(false); expect(isSettling({ merged: 10, rework_pending: 5 })).toBe(false);
    expect(isSettling({ merged: 10, rework_pending: 6 })).toBe(true); expect(isSettling({ merged: 1, rework_pending: 1 })).toBe(true);
  });
  it("coverageOf", () => {
    const row = (o: object) => ({ run_id: "r", planned: ["a/b", "c/d"], ok: ["a/b", "c/d"], failed: [], finished: true, updated_at: "x", ...o });
    expect(coverageOf(row({}) as never).partial).toBe(false);
    expect(coverageOf(row({ finished: false }) as never).partial).toBe(true);
    const c = coverageOf(row({ ok: ["a/b"], failed: [] }) as never);
    expect(c.partial).toBe(true); expect(c.cut).toEqual(["c/d"]);
    expect(coverageOf(row({ ok: ["a/b", "c/d", "z/z"] }) as never).cut).toEqual([]);
    expect(coverageOf(row({ ok: ["a/b"], failed: [{ repo: "c/d", reason: "x" }] }) as never).partial).toBe(true);
  });
  it("median and bootstrap", () => {
    expect(median([])).toBeNull(); expect(median([1, 2, 3, 4])).toBe(2.5); expect(median([-1, -3])).toBe(-2); expect(median([7])).toBe(7);
    const xs = [3, 1, 2]; median(xs); expect(xs).toEqual([3, 1, 2]);
    expect(bootstrapMedianCi([1])).toBeNull(); expect(bootstrapMedianCi([4, 4, 4])).toEqual({ lo: 4, hi: 4 });
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(bootstrapMedianCi(ten)).toEqual({ lo: 3, hi: 8 }); expect(bootstrapMedianCi(ten)).toEqual(bootstrapMedianCi(ten));
    expect(bootstrapMedianCi([1, 2], 10)).toEqual({ lo: 1, hi: 2 });
  });
});
