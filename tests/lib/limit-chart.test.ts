import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { LimitChart } from "@/components/dashboard/limit-chart";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { CODEX } from "@/lib/tools";

vi.mock("@/components/dashboard/state", () => ({ useDash: () => ({ tool: CODEX }) }));

const at = "2026-11-02T03:16:00Z";
const d = {
  range: { by: "day", tz: "UTC" }, generatedAt: at,
  series: [1, 2, 3].map((i) => ({ t: "2026-11-0" + i })),
  limitReadings: [{ name: "min_120", t: "2026-11-02", capturedAt: at, resetsAt: "2026-11-02T04:00:00Z", used: 0, peak: 91 }],
} as DashboardResponse;
const render = (patch: Partial<DashboardResponse> = {}) => renderToStaticMarkup(createElement(LimitChart, { d: { ...d, ...patch }, table: true }));

it("shows a named provider window, reported zero, earlier peak, missing and upcoming buckets", () => {
  const html = render();
  for (const s of ["2-hour window", "0% used", "100% left", "91%", "No reading", "Upcoming"]) expect(html).toContain(s);
  expect(html).not.toContain("Weekly window");
});

it("does not substitute a blended or estimated quota for missing readings", () => {
  expect(render({ multi: {} })).toBe("");
  expect(render({ limitReadings: [] })).toContain("No limit readings");
  expect(render({ limitReadings: null })).toContain("up to seven days");
});
