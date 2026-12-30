import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SessionExportAccess } from "@/components/spend/session-export";
import { Sessions } from "@/components/spend/sessions";
import type { DashboardResponse } from "@/lib/dashboard-types";

vi.mock("@/components/dashboard/state", () => ({ useDash: () => ({ tz: "UTC" }) }));

it("keeps session export hidden without an explicit local owner grant", () => {
  const row = { session_id: "fixture", pc: "sample", person: "sample", project: "example", otherProjects: 0, started: null, last_active: null, tokens: 1 };
  const d = { sessions: { top: [row] }, names: {} } as unknown as DashboardResponse;
  const children = createElement(Sessions, { d, onOpen: () => {} });
  expect(renderToStaticMarkup(children)).not.toContain("CSV");
  for (const allowed of [false, true]) {
    const html = renderToStaticMarkup(createElement(SessionExportAccess, { allowed }, children));
    expect(html.includes("CSV")).toBe(allowed);
  }
});
