import { describe, expect, it } from "vitest";
import { deltaText, elapsedPct, lastSeen, paceChip, shareText, whenShort } from "@/lib/limit-view";
import { usd } from "@/lib/format";

describe("limit view wording", () => {
  it("formats shares", () => {
    expect(shareText(38)).toBe("~38.0%");
    expect(shareText(0.04)).toBe("<0.1%");
    expect(shareText(0)).toBe("~0.0%");
  });
  it("formats times in the given zone", () => {
    expect(whenShort("2026-11-28T10:00:00Z", "UTC")).toBe("Sat 10:00 AM");
    expect(lastSeen("2026-11-27T09:46:03Z", new Date("2026-11-27T12:00:00Z"), "UTC")).toBe("09:46");
    expect(lastSeen("2026-11-25T20:22:00Z", new Date("2026-11-27T12:00:00Z"), "UTC")).toBe("Nov 25 20:22");
  });
  it("clamps elapsed time", () => {
    expect(elapsedPct("2026-11-20T00:00:00Z", "2026-11-30T00:00:00Z", Date.parse("2026-11-25T00:00:00Z"))).toBe(50);
    expect(elapsedPct("2026-11-20T00:00:00Z", "2026-11-30T00:00:00Z", Date.parse("2026-12-25T00:00:00Z"))).toBe(100);
  });
  it("words the pace chip", () => {
    expect(paceChip(61.7, null, "UTC")).toBe("~62% at the reset");
    expect(paceChip(120, "2026-11-28T10:00:00Z", "UTC")).toBe("Hits 100% around Sat 10:00 AM");
    expect(paceChip(null, null, "UTC")).toBeNull();
  });
  it("words the scorecard deltas", () => {
    const d = (change: number | null, tone: "better" | "worse" | "same" | null) => ({ cur: 0, prev: 0, change, tone });
    expect(deltaText("first_try_ci", d(-0.1325, "worse"), "last week", usd)).toBe("-13 pts vs last week");
    expect(deltaText("cost_per_good", d(0.14, "worse"), "last week", usd)).toBe("+$0.14 vs last week");
    expect(deltaText("corrections", d(0.22, "worse"), "last week", usd)).toBe("+0.22 vs last week");
    expect(deltaText("rework", d(0, "same"), "last week", usd)).toBe("same as last week");
  });
});
