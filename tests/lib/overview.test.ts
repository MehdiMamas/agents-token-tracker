import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { limitText, reportedAt, selectedLimits } from "@/components/usage/limits";
import { DeviceSync, RecentSessions } from "@/components/usage/links";
import { cachedInput, ModelMix, OverviewTotals, totalsByModel } from "@/components/usage/summary";
import { amount, usageSeries } from "@/components/usage/series";
import type { DashboardResponse, DashboardWindow, SeriesPoint, Totals } from "@/lib/dashboard-types";
import { CODEX } from "@/lib/tools";
import { sessionBounds } from "@/lib/buckets";
import { normalizeRange, resolveRange, shiftRange } from "@/lib/filters";

vi.mock("@/components/dashboard/state", () => ({ useDash: () => ({ tool: CODEX, tz: "UTC", account: "sample" }) }));

const totals = { tokens: 125, input: 25, cache_read: 60, cache_write: 15, output: 25, cost: 2, messages: 5, sessions: 2 } as Totals;
const point: SeriesPoint = {
  t: "2026-10-01", cost: {}, tokens: {}, totalCost: 2, totalTokens: 125, cacheHit: null, sessions: 2, activeMinutes: 0,
  models: { "gpt-6.3-astra": { tokens: 125, cost: 2 } },
};
const d = {
  totals, prevTotals: { ...totals, tokens: 100, cost: 1, sessions: 4 },
  series: [point],
  accountDays: { days: [{ day: "2026-10-01", tokens: 850, logged: 125 }] },
} as DashboardResponse;
const render = (patch: Partial<DashboardResponse> = {}) =>
  renderToStaticMarkup(createElement(OverviewTotals, { d: { ...d, ...patch }, name: "7 days" }));

it("compares the logged totals to the right baseline and counts cache reads once", () => {
  expect(cachedInput(totals)).toBe(60);
  expect(cachedInput({ ...totals, input: 0, cache_read: 0, cache_write: 0 })).toBeNull();
  const html = render();
  for (const s of ["Total tokens", ">125<", "API equivalent", "$2.00", "Sessions", "Cached input", "60%", "25.0%", "50.0%"]) expect(html).toContain(s);
  expect(html.match(/vs. prior 7d/g)).toHaveLength(2);
  expect(html).not.toContain("850");
  expect(render({ prevFullTotals: totals })).toContain("same point");
  expect(render({ prevTotals: { ...totals, tokens: 0 } })).toContain("No comparison");
});

it("keeps unpriced tokens visible without displaying a zero API price", () => {
  const series = [{ ...point, totalCost: 0, models: { unlisted: { tokens: 125, cost: 0 } } }];
  const html = render({ totals: { ...totals, cost: 0 }, series });
  expect(html).toContain("no price");
  expect(html).not.toContain("$0");
  const mix = renderToStaticMarkup(createElement(ModelMix, { series, tool: CODEX }));
  for (const s of ["unlisted", "125", "no price"]) expect(mix).toContain(s);
  expect(mix).not.toContain("$0");
  const partial = render({ series: [...d.series, ...series], totals: { ...totals, tokens: 250 } });
  expect(partial).toContain("125 tokens have no price");
  expect(partial).toContain("$2.00");
});

it("keeps the original peak and exact model names when switching to running totals", () => {
  const series = [8, 3, 0].map((n, i) => ({
    ...point, t: "2026-10-0" + (i + 1), models: { "demo.1": { tokens: n, cost: 0 }, demo_1: { tokens: 1, cost: 0 } },
  }));
  const now = Date.parse("2026-10-02T12:00Z");
  const { rows, peak } = usageSeries(series, "tokens", true, now, "UTC");
  expect(rows.map((r) => r.total)).toEqual([9, 13, null]);
  expect(peak).toMatchObject({ t: "2026-10-01", total: 9 });
  expect(amount(rows[1], "demo.1")).toBe(11);
  expect(amount(rows[1], "demo_1")).toBe(2);
  expect(totalsByModel(series.slice(0, 2))).toEqual([["demo.1", 11], ["demo_1", 2]]);
  expect(usageSeries(series, "cost", true, now, "UTC").rows[1].unknown).toBeTruthy();
});

it("keeps account limits separate from the selected historical window", () => {
  const live = { status: "live", pct: 10, name: "seven_day" } as DashboardWindow;
  const f = { ...d, limits: [live], limitPast: {}, generatedAt: "2026-10-10T00:00Z",
    range: { ...d.range, from: "2026-10-01", to: "2026-10-07", tz: "UTC" } };
  const range = { preset: "week", shift: -1 } as const;
  expect(selectedLimits(f, range)[0].pct).toBeNull();
  const past = { ...live, status: "ended" as const, pct: 33 };
  expect(selectedLimits({ ...f, limitPast: { seven_day: past } }, range)[0].pct).toBe(33);
  expect(selectedLimits(f, { preset: "14" })[0].pct).toBe(10);
  expect(limitText(10, true)).toBe("90% left");
  expect(limitText(10, false)).toBe("10% used");
  expect(limitText(0, true)).toBe("100% left");
});

it("resolves two weeks of local days, with a preceding period of the same length", () => {
  const now = new Date("2026-11-05T00:30Z");
  const range = normalizeRange({ preset: "14" });
  expect(resolveRange(range, now, null, "America/New_York")).toEqual({ from: "2026-10-22", to: "2026-11-04" });
  expect(shiftRange(range, -1, now, null, "America/New_York")).toEqual({ from: "2026-10-08", to: "2026-10-21" });
});

it("clips days and individual UTC hours at the selected boundaries, including a repeated local hour", () => {
  const bounds = (key: string) => sessionBounds("2026-10-31T18", "2026-11-02T13", "America/New_York", key);
  expect(bounds("2026-10-31")).toEqual(["2026-10-31T18:00:00.000Z", "2026-11-01T04:00:00.000Z"]);
  expect(bounds("2026-11-01")).toEqual(["2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"]);
  expect(bounds("2026-11-02")).toEqual(["2026-11-02T05:00:00.000Z", "2026-11-02T13:00:00.000Z"]);
  expect(bounds("2026-11-01T05:00:00Z")?.[1]).toBe(bounds("2026-11-01T06:00:00Z")?.[0]);
  for (const v of ["2026-11-02T13:00:00Z", "2026-11-03", "2026-11-02T01", "2026-11-31", "2026-85-01", "bad"]) {
    expect(bounds(v)).toBeNull();
  }
});

it("opens only recent session summaries, without previews or ids in links", () => {
  const latest = Array.from({ length: 5 }, (_, i) => ({
    project: "Example " + i, pc: "Laptop", session_id: "private-" + i, tokens: 50, cost: 0,
    models: ["unpriced"], first_prompt: "hidden prompt", started: null, last_active: "2026-10-01T11:00:00Z",
  })) as DashboardResponse["sessions"]["latest"];
  const html = renderToStaticMarkup(createElement(RecentSessions, { d: { ...d, sessions: { latest, top: [] } } }));
  expect(html.match(/<button/g)).toHaveLength(4);
  expect(html).toContain("Example 0");
  expect(html).toContain("/history?accounts=sample");
  expect(html).not.toMatch(/Example 4|hidden prompt|private-|\$0/);
});

it("uses device upload times for computers in the selection and avoids claiming connectivity", () => {
  const pcs = [{ pc: "Laptop", last_upload_at: "2026-10-01T11:00:00Z" }, { pc: "Other" }] as DashboardResponse["pcs"];
  const pcUsage = ["Laptop", "Workstation"].map((pc) => ({ pc, tokens: 100, active_minutes: 2 }));
  const html = renderToStaticMarkup(createElement(DeviceSync, { d: { ...d, pcs, pcUsage } }));
  for (const s of ["Laptop", "Workstation", "Oct 1 11:00", "Unknown", "accounts=sample"]) expect(html).toContain(s);
  expect(html).not.toMatch(/Online|Synced|Other/);
});

it("folds the smaller models at seven, keeping every segment and the exact sum", () => {
  const renderMix = (n: number) => {
    const models = Object.fromEntries(Array.from({ length: n }, (_, i) => ["model-" + i, { tokens: n - i, cost: 0 }]));
    return renderToStaticMarkup(createElement(ModelMix, { series: [{ models }], tool: CODEX }));
  };
  expect(renderMix(6).match(/<li /g)).toHaveLength(6);
  expect(renderMix(6)).not.toContain("more models");
  const html = renderMix(7);
  expect(html.match(/<li /g)).toHaveLength(4);
  expect(html.match(/<i /g)).toHaveLength(7);
  expect(html).toContain("3 more models");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('title="6">6<');
  expect(html).toContain(">21%<");
});

it("shows a phone-readable age after five minutes and dates past readings", () => {
  const capturedAt = "2026-11-16T09:00:00Z", now = Date.parse(capturedAt);
  const w = { status: "live", capturedAt, pct: 0 } as DashboardWindow;
  expect(reportedAt(w, now + 299_999, "UTC")).toBeNull();
  expect(reportedAt(w, now + 300_000, "UTC")).toBe("5 min ago");
  expect(reportedAt(w, now + 7_200_000, "UTC")).toBe("2 h ago");
  const checked = { ...w, checkedAt: "2026-11-16T11:00:00Z" };
  expect(reportedAt(checked, now + 7_320_000, "UTC")).toBe("2 min ago");
  expect(reportedAt(checked, now + 14_400_000, "UTC")).toBe("2 h ago");
  expect(reportedAt({ ...checked, status: "ended" }, now, "UTC")).toBe("Nov 16 09:00");
  expect(reportedAt({ ...w, status: "ended" }, now, "UTC")).toBe("Nov 16 09:00");
  expect(reportedAt({ ...w, capturedAt: null }, now, "UTC")).toBeNull();
  expect(reportedAt({ ...w, pct: null }, now, "UTC")).toBeNull();
});
