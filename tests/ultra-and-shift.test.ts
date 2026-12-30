import { describe, expect, it } from "vitest";
import { effectivePctWindow, loadPersisted, normalizePersisted, savePersisted, defaultPersisted } from "@/lib/filters";
import { shownWindows, showPctWindow } from "@/lib/limit-math";

const ultra = { plan: "Max 20x" }, max = { plan: "Max 5x" }, pro = { organization: "Pro" };
const wins = [{ name: "five_hour" }, { name: "seven_day" }];
const names = (w: { name: string }[]) => w.map((x) => x.name);

describe("Ultra has no 5-hour limit", () => {
  it("Ultra only: no five_hour block, no % window toggle, windows resolve to seven_day", () => {
    expect(names(shownWindows(wins, ultra, false))).toEqual(["seven_day"]);
    expect(showPctWindow(ultra, null)).toBe(false);
    expect(showPctWindow(ultra, [ultra])).toBe(false);
    expect(effectivePctWindow("five_hour", "Ultra")).toBe("seven_day");
  });
  it("a past 5-hour window on show keeps its block", () => {
    expect(names(shownWindows(wins, ultra, true))).toEqual(["five_hour", "seven_day"]);
  });
  it("Max, Pro and no plan keep the 5-hour pieces", () => {
    for (const a of [max, pro, null]) { expect(names(shownWindows(wins, a, false))).toEqual(["five_hour", "seven_day"]); expect(showPctWindow(a, null)).toBe(true); }
  });
  it("mixed Ultra plus Max selection keeps the toggle and the 5-hour block", () => {
    expect(showPctWindow(ultra, [ultra, max])).toBe(true);
    expect(names(shownWindows(wins, max, false))).toEqual(["five_hour", "seven_day"]);
  });
});

describe("the page opens on the current window", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
  it("loadPersisted drops shift but keeps the preset (week and 5h)", () => {
    for (const preset of ["week", "5h"] as const) {
      const s = mem();
      savePersisted({ ...defaultPersisted(), range: { preset, shift: -2 } }, s);
      expect(loadPersisted(s).range).toEqual({ preset });
    }
  });
  it("keeps other presets and a custom range; a picked limit window goes with its week", () => {
    expect(normalizePersisted({ range: { preset: "30" } }).range).toEqual({ preset: "30" });
    expect(normalizePersisted({ range: { from: "2026-01-01", to: "2026-01-09" } }).range).toEqual({ from: "2026-01-01", to: "2026-01-09" });
    expect(normalizePersisted({ range: { preset: "week", shift: -1, period: 1 } }).range).toEqual({ preset: "week" });
  });
});
