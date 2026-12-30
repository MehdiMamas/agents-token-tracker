import { describe, expect, it } from "vitest";
import { groupBy, roleBars } from "../src/lib/mechanical-view";

describe("mechanical-view", () => {
  it("groups cost by key, biggest first, stacked by tier", () => {
    const rows = [{ model: "claude-opus-4", cost_usd: 3, k: "a" }, { model: "claude-haiku-4", cost_usd: 1, k: "a" }, { model: "claude-sonnet-4", cost_usd: 5, k: "b" }, { model: "gpt", cost_usd: 9, k: "c" }];
    const out = groupBy(rows, (r) => r.k);
    expect(out.map((o) => [o.key, o.value])).toEqual([["b", 5], ["a", 4]]);
    expect(out[1].segments.map((s) => s.tier)).toEqual(["opus", "haiku"]);
  });
  it("orders roles main, worker, subagent and labels the change", () => {
    const out = roleBars([{ role: "worker", tier: "opus", cost_usd: 6, prev_cost_usd: 4 }, { role: "main", tier: "haiku", cost_usd: 1, prev_cost_usd: 0 }], true);
    expect(out.map((o) => o.label)).toEqual(["Main", "Worker (+50% vs prev, same point)"]);
  });
});
