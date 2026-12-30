import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Recorded, recordedPath } from "@/components/usage/recorded";
import { sameWindow } from "@/components/usage/series";
import type { DashboardResponse, LimitReading } from "@/lib/dashboard-types";
import { CODEX } from "@/lib/tools";

vi.mock("@/components/dashboard/state", () => ({ useDash: () => ({ tool: CODEX }) }));

const at = "2026-11-02T03:16:00Z";
const d = {
  range: { by: "day", tz: "UTC" }, generatedAt: at,
  series: [1, 2, 3].map((i) => ({ t: "2026-11-0" + i })),
  limitReadings: [{ name: "min_120", t: "2026-11-02", capturedAt: at, resetsAt: "2026-11-02T04:00:00Z", used: 0, peak: 91 }],
} as DashboardResponse;
const render = (patch: Partial<DashboardResponse> = {}) => renderToStaticMarkup(createElement(Recorded, { select: vi.fn(), index: null, open: vi.fn(), d: { ...d, ...patch }, table: true }));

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

const reading = (used: number, driftSeconds = 0, elapsedMinutes = 0): LimitReading => ({
  name: "five_hour", t: "2026-11-02", used, peak: used,
  capturedAt: new Date(Date.parse(at) + elapsedMinutes * 60_000).toISOString(),
  resetsAt: new Date(Date.parse(at) + (5 * 3600 + driftSeconds) * 1000).toISOString(),
});

it.each([
  [10, 12, 90, true],
  [10, 12, -300, true],
  [10, 12, 300, true],
  [10, 12, 301, false],
  [10, 12, 5 * 3600, false],
  [0, 0, 3600, true],
  [0, 3, 3600, false],
  [10, 8, 0, false],
] as const)("connects %i%% to %i%% with %i seconds of reset drift only in the same window", (a, b, drift, expected) => {
  expect(sameWindow(reading(a), reading(b, drift, 60))).toBe(expected);
});

it("breaks at a missing bucket, window change or the earlier reset, even while unused", () => {
  const a = reading(0);
  expect(sameWindow(undefined, a)).toBe(false);
  expect(sameWindow(a, undefined)).toBe(false);
  expect(sameWindow(a, { ...a, name: "seven_day" })).toBe(false);
  expect(sameWindow(a, reading(0, 3600, 300))).toBe(false);
  expect(sameWindow(a, reading(1, 120, 301))).toBe(false);
});

it("inverts Codex on the same axis and leaves breaks at resets and gaps", () => {
  const readings = [reading(10), reading(12, 30, 60), undefined, reading(5), reading(4)];
  expect(recordedPath(readings, false)).toBe("M0.5 90h1V88");
  expect(recordedPath(readings, true)).toBe("M0.5 10h1V12");
});
