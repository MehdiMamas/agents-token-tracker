import { expect, it } from "vitest";
import { failedReport } from "@/lib/use-report";

const key = "/api/machine-tools:";
const previous = { key, data: [{ pc: "Desktop", tool: "codex" }] };

it("keeps device activity on temporary failures and leaves a first failure empty", () => {
  const offline = failedReport(previous, key);
  expect(offline).toEqual({ ...previous, failed: true });
  expect(failedReport(offline, key, 503).data).toBe(previous.data);
  expect(failedReport(undefined, key, 503).data).toBeUndefined();
});

it("clears the last activity after a denial, even when the next retry fails", () => {
  for (const status of [400, 401, 403]) {
    const denied = failedReport(previous, key, status);
    expect(denied.data).toBeUndefined();
    expect(failedReport(denied, key, 503).data).toBeUndefined();
  }
});

it("retains the same History result but never another account, search or page", () => {
  const search = { account: "A", query: "Atlas", page: 0 };
  const key = JSON.stringify(search);
  const previous = { key, data: { rows: [], tokens: 0 } };
  expect(failedReport(previous, key, 503).data).toBe(previous.data);
  for (const change of [{ account: "B" }, { query: "Studio" }, { page: 1 }]) {
    expect(failedReport(previous, JSON.stringify({ ...search, ...change }), 503).data).toBeUndefined();
  }
});
