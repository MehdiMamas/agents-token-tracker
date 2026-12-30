// HB8 and HB9: every row and worked example of src/lib/limit-math.ts.
import { TIERS } from "../../src/lib/tiers";
import { describe, expect, it } from "vitest";
import * as L from "../../src/lib/limit-math";

const H = 3600_000, MIN = 60_000, D = 86400_000;
const snap = (o: Partial<L.Snapshot> = {}): L.Snapshot => ({ account: "a", person: "p", pc: "pc1", window_name: "seven_day", used_pct: 50, resets_at: "2026-11-10T00:00:00Z", captured_at: "2026-11-05T00:00:00Z", ...o });

describe("freshestSnapshot, countdown, ago", () => {
  it("freshest", () => {
    const a = snap({ captured_at: "2026-11-01T00:00:00Z", pc: "x" }), b = snap({ captured_at: "2026-11-01T00:00:00Z", pc: "y" });
    expect(L.freshestSnapshot([a, b], "seven_day")?.pc).toBe("x");
    expect(L.freshestSnapshot([a, snap({ captured_at: "2026-11-02T00:00:00Z", pc: "z" })], "seven_day")?.pc).toBe("z");
    expect(L.freshestSnapshot([a], "five_hour")).toBeNull();
    expect(L.freshestSnapshot([], "seven_day")).toBeNull();
  });
  it.each([[0, "now"], [-5, "now"], [59_999, "<1m"], [60_000, "1m"], [3_599_999, "59m"], [3_600_000, "1h 00m"], [3_900_000, "1h 05m"], [86_399_999, "23h 59m"], [86_400_000, "1d 0h"], [104_400_000, "1d 5h"]])("countdown %s", (ms, s) => expect(L.countdown(ms)).toBe(s));
  it.each([[-1, "just now"], [59_999, "just now"], [60_000, "1 min ago"], [3_599_999, "59 min ago"], [3_600_000, "1 h ago"], [172_799_999, "47 h ago"], [172_800_000, "2 days ago"]])("ago %s", (ms, s) => expect(L.ago(ms)).toBe(s));
});
describe("paceAlert, allocate, roundShares", () => {
  it("paceAlert", () => {
    expect(L.RESERVE_PCT).toBe(10);
    expect(L.paceAlert(null)).toBe("none"); expect(L.paceAlert(89)).toBe("none"); expect(L.paceAlert(90)).toBe("reserve"); expect(L.paceAlert(99.9)).toBe("reserve"); expect(L.paceAlert(100)).toBe("runs_out");
    expect(L.paceAlert(80, 20)).toBe("reserve");
  });
  it("allocate", () => {
    expect(L.allocate(10, [1, 3])).toEqual([2.5, 7.5]);
    for (const c of [[0, 0], [], [-1, -2]]) expect(L.allocate(10, c).every((x) => x === 0)).toBe(true);
    expect(L.allocate(10, [-1, 2])).toEqual([-10, 20]);
  });
  it("roundShares", () => {
    expect(L.roundShares([6.4, 12.6])).toEqual([6, 13]); expect(L.roundShares([0.5, 0.5])).toEqual([1, 0]); expect(L.roundShares([1.5, 1.5, 1.5, 1.5])).toEqual([2, 2, 1, 1]);
    expect(L.roundShares([33.33, 33.33, 33.34])).toEqual([33, 33, 34]); expect(L.roundShares([])).toEqual([]);
  });
});
describe("projection and runsOutAt", () => {
  it("length 100 examples", () => {
    const p = (el: number, pct: number) => L.projection(0, 100, pct, el);
    expect(p(9, 50).atResetPct).toBeNull(); expect(p(10, 50).atResetPct).toBe(500); expect(p(50, 0).atResetPct).toBeNull(); expect(p(200, 50)).toEqual({ elapsed: 1, atResetPct: 50 });
    expect(p(50, 150).atResetPct).toBe(300); expect(p(-5, 10).elapsed).toBe(0);
    expect(L.projection(5, 5, 10, 5).elapsed).toBe(0);
  });
  it("runsOutAt", () => expect(L.runsOutAt(0, H, 50)).toBe(new Date(2 * H).toISOString()));
});
describe("buildAccountWindow and buildPastWindow", () => {
  const now = new Date("2026-11-08T00:00:00Z");
  const rows = [
    { person: "a", pc: "p1", tier: "sonnet", cost: 3 }, { person: "a", pc: "p2", tier: "opus", cost: 1 }, { person: "b", pc: "p3", tier: "haiku", cost: 5, ci: true },
    { person: "z", pc: "p", tier: "opus", cost: 0 }, { person: "z", pc: "p", tier: "opus", cost: -2 },
  ];
  it("none and expired", () => {
    const n = L.buildAccountWindow("seven_day", null, rows, now);
    expect(n).toMatchObject({ status: "none", pct: null, start: null, resetsAt: null, people: [], alert: "none", ciPct: 0 });
    const e = L.buildAccountWindow("seven_day", snap({ resets_at: now.toISOString() }), rows, now);
    expect(e).toMatchObject({ status: "expired", pct: null, people: [] }); expect(e.start).toBe("2026-11-01T00:00:00.000Z");
  });
  it("live: shares, order, ci", () => {
    const w = L.buildAccountWindow("seven_day", snap({ used_pct: 40, resets_at: "2026-11-10T00:00:00Z" }), rows, now);
    expect(w.status).toBe("live"); expect(w.elapsed).toBeCloseTo(5 / 7, 6); expect(w.atResetPct).toBeCloseTo(56, 6); expect(w.alert).toBe("none");
    expect(w.people.map((p) => p.person)).toEqual(["b", "a"]);
    expect(w.people.map((p) => p.pct)).toEqual([40 * 5 / 9, 40 * 4 / 9]);
    expect(w.people[1].models.map((m) => m.key)).toEqual(["opus", "sonnet"]);
    expect(w.people[1].pcs.map((m) => m.key)).toEqual(["p1", "p2"]);
    expect(w.people[1].pcs.map((m) => m.pct)).toEqual([40 * 4 / 9 * 0.75, 40 * 4 / 9 * 0.25]);
    expect(w.totalCost).toBe(9); expect(w.ciCost).toBe(5); expect(w.ciPct).toBeCloseTo(40 * 5 / 9, 9);
    expect(L.buildAccountWindow("seven_day", snap({ used_pct: 20 }), [], now).atResetPct).toBeCloseTo(28, 6);
    const full = L.buildAccountWindow("seven_day", snap({ used_pct: 100 }), [], now);
    expect(full.atResetPct).toBeCloseTo(140, 6); expect(full.alert).toBe("runs_out"); expect(full.runsOutAt).toBeNull(); expect(full.ciPct).toBe(0);
  });
  it("runsOutAt only below 100 and startIso rules", () => {
    expect(L.buildAccountWindow("seven_day", snap({ used_pct: 80 }), [], now).runsOutAt).not.toBeNull();
    const late = L.buildAccountWindow("seven_day", snap({ used_pct: 10 }), [], now, "2026-11-12T00:00:00Z");
    expect(late.start).toBe("2026-11-10T00:00:00.000Z"); expect(late.elapsed).toBe(0); expect(late.atResetPct).toBeNull();
    expect(L.buildAccountWindow("seven_day", snap({ used_pct: 10 }), [], now, "2026-10-01T00:00:00Z").start).toBe("2026-11-03T00:00:00.000Z");
    expect(L.buildAccountWindow("five_hour", snap({ window_name: "five_hour", resets_at: "2026-11-08T03:00:00Z" }), [], now).start).toBe("2026-11-07T22:00:00.000Z");
  });
  it("past window", () => {
    const w = L.buildPastWindow("seven_day", snap({ used_pct: 70 }), rows);
    expect(w).toMatchObject({ status: "ended", alert: "none", runsOutAt: null }); expect(w.people).toHaveLength(2);
    expect(L.buildPastWindow("seven_day", snap(), [], "2026-11-02T00:00:00Z").start).toBe("2026-11-02T00:00:00Z");
  });
});
describe("groupWindowInstances and endedEarlySeen", () => {
  const now = new Date("2026-11-20T00:00:00Z");
  const r = (resets_at: string, captured_at: string, used_pct = 10, o: object = {}) => ({ resets_at, captured_at, used_pct, pc: "p", peak: used_pct, ...o });
  it("jitter and grouping", () => {
    const a = L.groupWindowInstances([r("2026-11-10T00:00:29Z", "2026-11-09T00:00:00Z"), r("2026-11-10T00:00:00Z", "2026-11-09T05:00:00Z", 30)], "seven_day", now);
    expect(a).toHaveLength(1); expect(a[0]).toMatchObject({ usedPct: 30, resetsAt: "2026-11-10T00:00:00.000Z", start: "2026-11-03T00:00:00.000Z" });
    expect(L.groupWindowInstances([r("2026-11-10T00:00:00Z", "2026-11-09T00:00:00Z"), r("2026-11-10T00:00:31Z", "2026-11-09T00:00:00Z")], "seven_day", now)).toHaveLength(2);
    expect(L.groupWindowInstances([r("2026-11-10T00:00:00Z", "2026-11-09T00:00:00Z", 10, { start: "2026-11-05T00:00:00Z" }), r("2026-11-10T00:00:00Z", "2026-11-09T00:00:00Z")], "seven_day", now)).toHaveLength(2);
    expect(L.groupWindowInstances([], "seven_day", now)).toEqual([]);
  });
  it("live dropped, boundary, peak, order", () => {
    const t = (s: string) => new Date(s);
    expect(L.groupWindowInstances([r("2026-11-10T00:00:20Z", "2026-11-09T00:00:00Z")], "seven_day", t("2026-11-10T00:00:00Z"))).toHaveLength(1);
    expect(L.groupWindowInstances([r("2026-11-10T00:00:40Z", "2026-11-09T00:00:00Z")], "seven_day", t("2026-11-10T00:00:00Z"))).toHaveLength(0);
    const g = L.groupWindowInstances([r("2026-11-10T00:00:00Z", "2026-11-09T00:00:00Z", 10, { peak: 90 }), r("2026-11-17T00:00:00Z", "2026-11-16T00:00:00Z")], "seven_day", now);
    expect(g.map((x) => x.resetsAt)).toEqual(["2026-11-17T00:00:00.000Z", "2026-11-10T00:00:00.000Z"]); expect(g[1].peak).toBe(90);
  });
  it("endedEarlySeen", () => {
    const i = (w: L.LimitWindowName, early: number) => ({ window: w, start: "", resetsAt: "2026-11-10T00:00:00Z", usedPct: 1, capturedAt: new Date(Date.parse("2026-11-10T00:00:00Z") - early).toISOString(), pc: "p", peak: 1 });
    expect(L.endedEarlySeen(i("seven_day", 16 * H + 48 * MIN))).toBe(false); expect(L.endedEarlySeen(i("seven_day", 16 * H + 48 * MIN + 1000))).toBe(true);
    expect(L.endedEarlySeen(i("five_hour", 31 * MIN))).toBe(true); expect(L.endedEarlySeen(i("five_hour", 29 * MIN))).toBe(false);
  });
});
describe("plans", () => {
  it.each([["ultra", "Ultra", 20], ["Claude Max 20x", "Ultra", 20], ["max 20", "Ultra", 20], ["20 x", "Ultra", 20], ["max-5", "Max 5x", 5], ["Max 5x", "Max 5x", 5], ["5x", "Max 5x", 5], ["PRO plan", "Pro", 1]])("%s", (t, label, m) => expect(L.parsePlan(t)).toEqual({ label, multiplier: m }));
  it.each(["Team", "Professional", "max 50", "", null, undefined])("%s -> null", (t) => expect(L.parsePlan(t)).toBeNull());
  it("five-hour helpers", () => {
    expect(L.hasFiveHourLimit("Ultra")).toBe(false); expect(L.hasFiveHourLimit("ultra")).toBe(true); expect(L.hasFiveHourLimit(null)).toBe(true);
    expect(L.anyFiveHourLimit([])).toBe(false); expect(L.anyFiveHourLimit(["Ultra", null])).toBe(true); expect(L.anyFiveHourLimit(["Ultra"])).toBe(false);
    expect(L.windowsFor([]).map((w) => w.name)).toEqual(["seven_day"]); expect(L.windowsFor(["Pro"]).map((w) => w.name)).toEqual(["five_hour", "seven_day"].sort((a, b) => L.windowsFor(["Pro"]).findIndex((w) => w.name === a) - L.windowsFor(["Pro"]).findIndex((w) => w.name === b)));
    expect(L.windowsFor(["Ultra"]).map((w) => w.name)).toEqual(["seven_day"]);
  });
});
describe("capacity helpers", () => {
  it("median, capSample, dollarsPerPct", () => {
    expect(L.median([])).toBeNull(); expect(L.median([1, 3])).toBe(2); expect(L.median([4, 1, 2, 3])).toBe(2.5); expect(L.median([5])).toBe(5);
    expect(L.capSample(10, 9.99)).toBeNull(); expect(L.capSample(10, 10)).toBe(100); expect(L.capSample(0, 50)).toBeNull(); expect(L.capSample(-1, 50)).toBeNull();
    expect(L.dollarsPerPct(10, 10)).toBe(1); expect(L.dollarsPerPct(10, 5)).toBeNull();
  });
  it("dollarsPerPctNote", () => {
    const w = (o: object) => ({ name: "seven_day", status: "live", pct: 50, totalCost: 74, ...o }) as never;
    expect(L.dollarsPerPctNote(w({}))).toBe(" ≈ $1 per 1% at API prices."); expect(L.dollarsPerPctNote(w({ totalCost: 75 }))).toBe(" ≈ $2 per 1% at API prices.");
    expect(L.dollarsPerPctNote(w({ pct: 9 }))).toBeNull(); expect(L.dollarsPerPctNote(w({ name: "five_hour" }))).toBeNull(); expect(L.dollarsPerPctNote(w({ status: "expired" }))).toBeNull();
    expect(L.dollarsPerPctNote(w({ totalCost: 10 }))).toBeNull();
  });
  const cur = (spend: number, pct = 10, status = "live") => ({ status, pct, totalCost: spend }) as never;
  const inp = (o: object) => ({ account: "a", label: "A", plan: null, samples: [], current: cur(0), ...o }) as never;
  it("combineWindow", () => {
    expect(L.combineWindow("seven_day", [inp({ samples: [100, 300, 200] })]).accounts[0]).toMatchObject({ capUsd: 200, basis: "measured" });
    const c = L.combineWindow("seven_day", [inp({ samples: [100, 300, 200, 400], plan: { label: "Pro", multiplier: 1 } }), inp({ account: "b", label: "B", samples: [1], plan: { label: "Max 5x", multiplier: 5 } })]);
    expect(c.accounts[0].capUsd).toBe(250); expect(c.accounts[1]).toMatchObject({ capUsd: 1250, basis: "plan" }); expect(c.reference?.account).toBe("b");
    expect(L.combineWindow("seven_day", [inp({ samples: [1, 2, 3, 4, 5, 6, 7, 8, 1000, 1000] })]).accounts[0].capUsd).toBe(4.5);
    expect(L.combineWindow("seven_day", [inp({ samples: [1, 2] })])).toMatchObject({ pct: null, reason: "capacity unknown: too few past windows and no plan to compare with" });
    const blocked = L.combineWindow("seven_day", [inp({ samples: [10, 10, 10] }), inp({ account: "b", label: "B", current: cur(5) }), inp({ account: "c", label: "C", current: cur(1) })]);
    expect(blocked).toMatchObject({ pct: null, reason: "capacity unknown for B, C", capUsd: 10 });
    expect(L.combineWindow("seven_day", [inp({ samples: [10, 10, 10], current: cur(505) })]).pct).toBe(5050);
    expect(L.combineWindow("seven_day", [inp({ samples: [10, 10, 10], current: cur(505, 10, "expired") })]).spendUsd).toBe(0);
    const five = L.combineWindow("five_hour", [inp({ plan: { label: "Ultra", multiplier: 20 }, samples: [1, 1, 1] }), inp({ account: "b", samples: [2, 2, 2] })]);
    expect(five.accounts.map((a) => a.account)).toEqual(["b"]);
    expect(L.combineWindow("seven_day", [inp({ plan: { label: "Ultra", multiplier: 20 }, samples: [1, 1, 1] })]).accounts).toHaveLength(1);
  });
});

describe("reset detection (HB9)", () => {
  const S = (used_pct: number, resets_at: string, captured_at: string, o: Partial<L.Snapshot> = {}) => snap({ used_pct, resets_at, captured_at, ...o });
  it("constants", () => {
    expect([L.RESET_JITTER_MS, L.RESET_DROP_PTS, L.RESET_DROP_TO_PCT, L.FAR_FUTURE_MS, L.RESET_MERGE_MS, L.RESET_MANUAL_MERGE_MS, L.CONFIRM_FLOOR_PCT, L.CONFIRM_RISE_PTS, L.CONFIRM_WINDOW_MS, L.BANK_MAX])
      .toEqual([H, 15, 5, 8 * D, 10 * MIN, H, 30, 10, 12 * H, 9]);
  });
  it("detectReset shifts", () => {
    const prev = S(50, "2026-11-10T00:00:00Z", "2026-11-09T00:00:00Z");
    expect(L.detectReset(null, prev)).toBeNull();
    expect(L.detectReset(prev, S(5, "2026-11-17T00:00:00Z", "2026-11-09T23:55:00Z"))).toEqual({ at: "2026-11-10T00:00:00.000Z", source: "scheduled" });
    expect(L.detectReset(prev, S(5, "2026-11-17T00:00:00Z", "2026-11-09T23:54:59Z"))).toEqual({ at: "2026-11-09T23:54:59.000Z", source: "early" });
    expect(L.detectReset(prev, S(5, "2026-11-09T22:59:00Z", "2026-11-09T05:00:00Z"))).toBeNull();
    // early: at = min(next.captured, max(prev.captured, next.resets - 7d))
    expect(L.detectReset(prev, S(5, "2026-11-14T00:00:00Z", "2026-11-09T12:00:00Z"))).toEqual({ at: "2026-11-09T00:00:00.000Z", source: "early" }); // resets-7d is before prev.captured
    expect(L.detectReset(prev, S(5, "2026-11-16T12:00:00Z", "2026-11-09T18:00:00Z"))).toEqual({ at: "2026-11-09T12:00:00.000Z", source: "early" }); // resets-7d inside
    expect(L.detectReset(prev, S(5, "2026-11-16T12:00:00Z", "2026-11-09T06:00:00Z"))).toEqual({ at: "2026-11-09T06:00:00.000Z", source: "early" }); // capped at next.captured
  });
  it("detectReset same resets_at claims", () => {
    const p = (pct: number) => S(pct, "2026-11-10T00:00:00Z", "2026-11-09T00:00:00Z");
    const n = (pct: number, at = "2026-11-09T01:00:00Z") => S(pct, "2026-11-10T00:00:00Z", at);
    expect(L.detectReset(p(60), n(5))).toMatchObject({ source: "early", at: "2026-11-09T01:00:00.000Z" });
    expect(L.detectReset(p(60), n(6))).toBeNull(); expect(L.detectReset(p(60), n(45))).toBeNull(); expect(L.detectReset(p(20), n(4))).not.toBeNull();
    expect(L.detectReset(p(60), n(5, "2026-11-09T00:00:00Z"))).toBeNull(); expect(L.detectReset(p(60), n(5, "2026-11-08T00:00:00Z"))).toBeNull();
    expect(L.detectReset(p(60), S(5, "2026-11-10T00:59:00Z", "2026-11-09T01:00:00Z"))).not.toBeNull();
  });
  it("isStaleReading", () => {
    const p = S(1, "2026-11-10T00:00:00Z", "2026-11-09T00:00:00Z");
    expect(L.isStaleReading(p, S(1, "2026-11-09T23:00:00Z", "x"))).toBe(false); expect(L.isStaleReading(p, S(1, "2026-11-09T22:59:59Z", "x"))).toBe(true);
  });
  it("walkResets", () => {
    const rows = [S(60, "2026-11-10T00:00:00Z", "2026-11-09T00:00:00Z"), S(3, "2026-11-17T00:00:00Z", "2026-11-10T00:10:00Z", { pc: "pc2" })];
    expect(L.walkResets(null, rows)).toEqual([{ at: "2026-11-10T00:00:00.000Z", source: "scheduled", old_resets_at: "2026-11-10T00:00:00Z", new_resets_at: "2026-11-17T00:00:00Z", pc: "pc2" }]);
    expect(L.walkResets(null, [...rows].reverse())).toHaveLength(1);
    expect(L.walkResets(null, [rows[0], S(1, "2026-11-03T00:00:00Z", "2026-11-09T01:00:00Z"), S(60, "2026-11-10T00:00:00Z", "2026-11-09T02:00:00Z")])).toEqual([]);
    expect(L.walkResets(null, [rows[0], S(3, "2026-11-30T00:00:00Z", "2026-11-09T05:00:00Z")])).toEqual([]);
    expect(L.walkResets(null, [{ ...rows[1], window_name: "five_hour" }])).toEqual([]);
    expect(L.walkResets(rows[0], [rows[1]])).toHaveLength(1);
  });
  describe("walkConfirmedDrops", () => {
    const R = "2026-11-10T00:00:00Z";
    const s = (pct: number, minutes: number, o: Partial<L.Snapshot> = {}) => S(pct, R, new Date(Date.parse("2026-11-09T00:00:00Z") + minutes * MIN).toISOString(), o);
    const base = [s(60, 0), s(60, 5)];
    it("needs a confirming reading", () => {
      expect(L.walkConfirmedDrops([...base, s(30, 10)])).toEqual([]);
      const out = L.walkConfirmedDrops([...base, s(30, 10), s(30, 12)]);
      expect(out).toEqual([{ at: "2026-11-09T00:10:00.000Z", source: "early", old_resets_at: R, new_resets_at: R, pc: "pc1" }]);
      expect(L.walkConfirmedDrops([...base, s(30, 10), s(30, 10.5)])).toEqual([]);
    });
    it("thresholds", () => {
      expect(L.walkConfirmedDrops([...base, s(31, 10), s(31, 12)])).toEqual([]);
      expect(L.walkConfirmedDrops([s(40, 0), s(40, 5), s(26, 10), s(26, 12)])).toEqual([]);
      expect(L.walkConfirmedDrops([s(40, 0), s(40, 5), s(25, 10), s(25, 12)])).toHaveLength(1);
    });
    it("cancel and rise", () => {
      expect(L.walkConfirmedDrops([...base, s(20, 10), s(30, 12)])).toHaveLength(1);
      expect(L.walkConfirmedDrops([...base, s(20, 10), s(31, 12)])).toEqual([]);
      expect(L.walkConfirmedDrops([...base, s(20, 10), s(45, 11, { pc: "pc2" }), s(20, 13)])).toEqual([]);
    });
    it("other resets_at confirming is ignored, prev joins", () => {
      expect(L.walkConfirmedDrops([...base, s(30, 10), S(30, "2026-11-17T00:00:00Z", "2026-11-09T00:12:00Z")])).toEqual([]);
      expect(L.walkConfirmedDrops([s(60, 5), s(30, 10), s(30, 12)], s(60, 0))).toHaveLength(1);
    });
  });
});
describe("foldReset and bankAfter", () => {
  const e = (at: string, source: L.ResetSource, marked?: boolean): L.ResetEvent => ({ at, source, ...(marked ? { marked } : {}) });
  const t0 = "2026-11-10T00:00:00Z", at = (m: number) => new Date(Date.parse(t0) + m * MIN).toISOString();
  const f = (events: L.ResetEvent[], ev: L.ResetEvent) => L.foldReset(events, ev);
  it("insert, upgrade, keep", () => {
    expect(f([], e(t0, "early")).change).toBe("inserted");
    expect(f([e(t0, "scheduled")], e(at(9.99), "early")).change).toBe("upgraded");
    expect(f([e(t0, "scheduled")], e(at(9.99), "early")).events[0].source).toBe("early");
    expect(f([e(t0, "scheduled")], e(at(10.02), "early")).change).toBe("inserted");
    expect(f([e(t0, "early")], e(at(5), "early")).change).toBe("kept");
    expect(f([e(t0, "scheduled")], e(at(5), "manual")).change).toBe("kept");
    expect(f([e(t0, "manual")], e(at(5), "manual")).change).toBe("kept");
    expect(f([e(t0, "manual")], e(at(5), "scheduled")).change).toBe("kept");
  });
  it("manual and early merge", () => {
    const m = f([e(t0, "early")], e(at(30), "manual"));
    expect(m.change).toBe("merged"); expect(m.events[0]).toMatchObject({ source: "early", marked: true });
    expect(f([e(t0, "early", true)], e(at(30), "manual")).change).toBe("inserted");
    expect(f([e(t0, "early")], e(at(60.02), "manual")).change).toBe("inserted");
    const m2 = f([e(t0, "manual")], e(at(30), "early"));
    expect(m2.change).toBe("merged"); expect(m2.events[0]).toMatchObject({ source: "early", marked: true });
    expect(f([e(t0, "manual")], e(at(-61), "early")).change).toBe("inserted");
    expect(f([e(t0, "early", true)], e(at(40), "early")).change).toBe("kept");
    expect(f([e(t0, "early", true)], e(at(60.02), "early")).change).toBe("inserted");
  });
  it("insert keeps time order", () => {
    expect(f([e(at(100), "early")], e(t0, "early")).events.map((x) => x.at)).toEqual([t0, at(100)]);
  });
  it("bankAfter", () => {
    expect(L.bankAfter(3, e(t0, "scheduled"), "inserted")).toBe(3);
    expect(L.bankAfter(3, e(t0, "early"), "inserted")).toBe(2); expect(L.bankAfter(3, e(t0, "manual"), "upgraded")).toBe(2);
    expect(L.bankAfter(3, e(t0, "early"), "kept")).toBe(3); expect(L.bankAfter(3, e(t0, "manual"), "merged")).toBe(3);
    expect(L.bankAfter(0, e(t0, "early"), "inserted")).toBe(0);
  });
});
describe("outlook", () => {
  const win = (pct: number) => ({ pct, start: "2026-11-03T00:00:00Z", resetsAt: "2026-11-10T00:00:00Z" });
  const now = new Date("2026-11-08T00:00:00Z");
  it("worked examples", () => {
    const a = L.outlook(win(40), 0, now); expect(a.atResetPct).toBeCloseTo(56, 6); expect(a.runsOutAt).toBeNull();
    const b = L.outlook(win(80), 0, now); expect(b.atResetPct).toBeCloseTo(112, 6); expect(b.runsOutAt).toBe("2026-11-09T06:00:00.000Z");
    expect(L.outlook(win(80), 2, now).lastsUntil).toBe("2026-11-21T18:00:00.000Z");
    expect(L.outlook(win(80), 9, now).lastsUntil).toBe("2027-01-04T12:00:00.000Z");
    const c = L.outlook(win(100), 0, now); expect(c).toMatchObject({ pctLeft: 0, runsOutAt: null }); expect(c.atResetPct).toBeCloseTo(140, 6);
    expect(L.outlook(win(0), 0, now)).toMatchObject({ pctLeft: 100, atResetPct: null, tooEarly: false });
    expect(L.outlook(win(120), 0, now).pctLeft).toBe(0);
    expect(L.outlook(win(40), 0, new Date("2026-11-12T00:00:00Z"))).toMatchObject({ timeLeftMs: 0 });
  });
  it("tooEarly at 10%", () => {
    const start = "2026-11-03T00:00:00Z", resetsAt = "2026-11-10T00:00:00Z";
    expect(L.outlook({ pct: 5, start, resetsAt }, 0, new Date(Date.parse(start) + 16 * H + 48 * MIN)).tooEarly).toBe(false);
    expect(L.outlook({ pct: 5, start, resetsAt }, 0, new Date(Date.parse(start) + 16 * H + 47 * MIN)).tooEarly).toBe(true);
  });
  it("sentences", () => {
    const when = (i: string) => `<${i.slice(5, 10)}>`, R = "2026-11-10T00:00:00Z";
    const o = (pct: number, banked = 0) => L.outlook(win(pct), banked, now);
    expect(L.outlookSentence(o(100), 1, when, R)).toBe("The limit is used up until the reset (<11-10>). A reset in the bank starts a new window now.");
    expect(L.outlookSentence(o(100), 0, when, R)).toBe("The limit is used up until the reset (<11-10>).");
    expect(L.outlookSentence(L.outlook(win(5), 0, new Date("2026-11-03T06:00:00Z")), 0, when, R)).toBe("Too early in the window to project a pace (needs 10% of it gone).");
    expect(L.outlookSentence(o(80), 0, when, R)).toBe("At this pace you hit 100% on <11-09>.");
    expect(L.outlookSentence(o(80, 1), 1, when, R)).toBe("With 1 reset".replace("With", "At this pace you hit 100% on <11-09>; with") + " in the bank you last until <11-15>.");
    expect(L.outlookSentence(o(80, 2), 2, when, R)).toContain("with 2 resets in the bank");
    expect(L.outlookSentence(o(40), 0, when, R)).toBe("At this pace you end at about 56% at the reset (<11-10>).");
    expect(L.outlookSentence({ ...o(40), atResetPct: 56.5 }, 0, when, R)).toContain("about 57%");
    expect(L.outlookSentence({ ...o(40), atResetPct: 56.4 }, 0, when, R)).toContain("about 56%");
    expect(L.outlookSentence(o(0), 0, when, R)).toBe("No pace yet: nothing used so far.");
  });
});
describe("windowBounds and finishWindow", () => {
  const now = new Date("2026-11-20T00:00:00Z");
  const ev = (at: string, source: L.ResetSource = "early"): L.ResetEvent => ({ at, source });
  it("no events, not live", () => {
    expect(L.windowBounds([], null, null, now)).toEqual([]);
    expect(L.windowBounds([], null, "2026-11-01T00:00:00Z", now)).toEqual([{ start: "2026-11-01T00:00:00.000Z", end: "2026-11-20T00:00:00.000Z", kind: "scheduled", live: false }]);
  });
  it("live window gets its scheduled start unless an event is within 1 h", () => {
    const live = "2026-11-24T00:00:00Z";
    const a = L.windowBounds([ev("2026-11-18T00:00:00Z")], live, null, now);
    expect(a.map((w) => [w.start, w.kind, w.live])).toEqual([["2026-11-18T00:00:00.000Z", "early", true], ["2026-11-17T00:00:00.000Z", "scheduled", false]].reverse().length ? [["2026-11-18T00:00:00.000Z", "early", true], ["2026-11-17T00:00:00.000Z", "scheduled", false]] : []);
    expect(L.windowBounds([ev("2026-11-17T01:00:00Z")], live, null, now)).toHaveLength(1);
    expect(L.windowBounds([ev("2026-11-17T01:00:01Z")], live, null, now)).toHaveLength(2);
    expect(L.windowBounds([ev("2026-11-21T00:00:00Z")], live, null, now)).toHaveLength(1);
  });
  it("end, live, cut", () => {
    const w = L.windowBounds([ev("2026-11-10T00:00:00Z"), ev("2026-11-15T00:00:00Z")], "2026-11-24T00:00:00Z", null, now);
    expect(w[0]).toMatchObject({ start: "2026-11-17T00:00:00.000Z", end: "2026-11-20T00:00:00.000Z", live: true });
    expect(w).toHaveLength(3); expect(w[2].end).toBe("2026-11-15T00:00:00.000Z");
    expect(L.windowBounds([ev("2026-11-10T00:00:00Z"), ev("2026-11-15T00:00:00Z")], "2026-11-24T00:00:00Z", null, now, 2)).toHaveLength(2);
    expect(L.windowBounds([ev("2026-11-10T00:00:00Z")], "2026-11-20T00:00:00Z", null, now)[0].live).toBe(false);
    expect(L.windowBounds([ev("2026-11-10T00:00:00Z")], "2026-11-19T00:00:00Z", null, now)[0]).toMatchObject({ live: false, end: "2026-11-19T00:00:00.000Z" });
  });
  it("finishWindow worked example", () => {
    const b = { start: "a", end: "b", kind: "early" as const, live: false };
    const f = L.finishWindow(b, { byTier: { opus: 6, sonnet: 2, haiku: 1, fable: 1, mythos: 3, foo: 1 }, peak: 50, last: 40, merged: 4 });
    expect(f.total).toBe(14); expect(f.tiers.other).toBe(4); expect(f.perPct).toBe(0.28); expect(f.perPr).toBe(3.5); expect(f.pctPerPr).toBe(12.5);
    const z = L.finishWindow(b, { byTier: {}, peak: 0, last: null, merged: 0 });
    expect(z).toMatchObject({ total: 0, perPct: null, perPr: null, pctPerPr: null }); expect(Object.keys(z.tiers)).toEqual([...TIERS]);
    expect(L.finishWindow(b, { byTier: {}, peak: null, last: null, merged: 2 }).pctPerPr).toBeNull();
  });
});
