import { describe, expect, it } from "vitest";
import { ciCell, partialText, reworkCell, sampleLines, sparkPoints } from "@/lib/quality-view";

const w = (v: number | null) => ({ first_try_ci: v, rework_rate: v, escalation_rate: null, cost_per_good: v });
describe("quality view", () => {
  it("spark line spans only weeks with values, flat at the bottom", () => {
    expect(sparkPoints([w(null), w(0.5), w(0.5)], "rework")).toBe("50,28 100,28");
    expect(sparkPoints([w(null), w(1)], "escalation")).toBeNull();
    expect(sparkPoints([w(0), w(1)], "first_try_ci")).toBe("0,28 100,4");
  });
  it("sample lines read like the old card", () => {
    const l = sampleLines({ merged: 17, good: 17, reworked: 0, reverted: 0, ci_known: 17, ci_pass: 13, tasks: 0, escalations: 0, rework_pending: 17 });
    expect(l.cost_per_good).toBe("17 of 17 merged PRs good · 95% 82%–100% · too few to tell");
    expect(l.escalation).toBe("0 of 0 tasks escalated · too few to tell");
  });
  it("cells", () => {
    expect(reworkCell({ status: "good" })).toBe("No");
    expect(reworkCell({ status: "reverted" })).toBe("Yes");
    expect(reworkCell({ status: "open" })).toBe("-");
    expect(ciCell(null)).toBe("-");
  });
  it("partial scan text", () => {
    expect(partialText({ planned: 118, ok: Array(117).fill("r"), partial: true })).toBe(" Partial data: 1 repo missing.");
    expect(partialText({ planned: 1, ok: ["r"], partial: false })).toBe("");
  });
});
