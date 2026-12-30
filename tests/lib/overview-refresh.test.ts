import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Home from "@/app/(dash)/page";
import { useDash } from "@/components/dashboard/state";
import { CODEX } from "@/lib/tools";

vi.mock("@/components/dashboard/state", () => ({ useDash: vi.fn() }));
vi.mock("@/components/usage/chart", () => ({ UsageChart: () => "Chart" }));
vi.mock("@/components/usage/limits", () => ({ AccountLimits: () => null }));
vi.mock("@/components/usage/links", () => ({ DeviceSync: () => null, RecentSessions: () => null }));

it("keeps the previous totals during a failed update and offers a full retry without a result", () => {
  const state = { range: { preset: "7" }, tool: CODEX, tz: "UTC", error: "Refresh failed", loading: false };
  const totals = { cost: 1, tokens: 303, sessions: 1, input: 202, cache_read: 0, cache_write: 0, output: 101 };
  const data = { series: [], totals, prevTotals: totals };
  const render = (d: typeof data | null) => {
    vi.mocked(useDash).mockReturnValue({ ...state, data: d } as unknown as ReturnType<typeof useDash>);
    return renderToStaticMarkup(createElement(Home));
  };
  const last = render(data);
  expect(last).toContain("303");
  expect(last).toContain("Chart");
  expect(last).not.toContain("Could not load");
  const empty = render(null);
  expect(empty).toContain("Could not load the dashboard");
  expect(empty).toContain("Retry");
  expect(empty).not.toContain("Chart");
});
