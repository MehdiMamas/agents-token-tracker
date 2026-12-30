import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RecentRuns } from "../src/components/spend/cost-source";

const run = { repo: "a/b", workflow: "ci.yml", job: "j", run_id: "1234567890", attempt: 1, run_url: "https://github.com/a/b/actions/runs/1234567890", started_at: "2026-11-20T10:00:00Z", duration_ms: 90_000, usage_known: true, conclusion: "success", tokens: { opus: 1500, haiku: 500 } };

describe("RecentRuns", () => {
  it("lists link, duration, conclusion, tokens and a tier bar", () => {
    const out = renderToString(h(RecentRuns, { runs: [run], tz: "UTC" }));
    for (const t of ["Recent runs", "567890", "2 min", "success", "2K", "tier-bar"]) expect(out).toContain(t);
  });
  it("says usage unknown and draws no bar when usage is unknown", () => {
    const out = renderToString(h(RecentRuns, { runs: [{ ...run, usage_known: false, tokens: {} }], tz: "UTC" }));
    expect(out).toContain("usage unknown");
    expect(out).not.toContain("tier-bar");
  });
});
