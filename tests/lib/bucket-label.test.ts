import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BucketLabel } from "@/components/usage/chart";
import { displayRows } from "@/components/usage/series";

const render = (t: string, onZoom?: (day: string) => void) =>
  renderToStaticMarkup(createElement(BucketLabel, { t, tz: "UTC", onZoom }));

it("offers a native button with the full date for a zoomable day", () => {
  const html = render("2026-01-02", () => {});
  expect(html).toContain('<button type="button"');
  expect(html).toContain('aria-label="Fri 2, 2026-01-02, show hours"');
});

it("keeps hours and unavailable days as plain text", () => {
  expect(render("2026-01-02")).toBe("Fri 2");
  expect(render("2026-01-02T08:00:00Z", () => {})).not.toContain("<button");
});

it("shows the same running values for the plot and table with a gap for future days", () => {
  const base = [2, 3, 0].map((value, i) => ({ t: "2026-01-0" + (i + 1), total: value, top: null, "m:demo": value }));
  const now = Date.parse("2026-01-02T01:00Z");
  const rows = displayRows(base, ["demo"], true, now, "UTC");
  expect(rows.map((r) => [r["m:demo"], r.total])).toEqual([[2, 2], [5, 5], [null, null]]);
  expect(displayRows(base, ["demo"], false, now, "UTC").map((r) => r.total)).toEqual([2, 3, null]);
  expect(base[2].total).toBe(0);
});
