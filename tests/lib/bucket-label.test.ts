import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BucketLabel } from "../../src/components/dashboard/main-chart";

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
