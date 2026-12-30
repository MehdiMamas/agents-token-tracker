import { afterEach, expect, it, vi } from "vitest";
import { isSessionBucket } from "@/lib/buckets";
import { clearFilters } from "@/lib/filters";
import { rangeCaption } from "@/lib/range-pick";
import { forgetSelections, restoreSelection, saveSelection, selectionKey, storedSelection } from "@/lib/tab-selection";
import { currentTab, TABS, tabHref } from "@/lib/tabs";

afterEach(() => vi.unstubAllGlobals());

it("preserves the chosen account while navigating between sections", () => {
  expect(TABS.map((t) => t.label)).toEqual(["Overview", "History", "Devices", "Sources"]);
  expect(currentTab("/quality").href).toBe("/");
  for (const t of TABS) {
    expect(currentTab(t.href)).toBe(t);
    expect(tabHref(t.href, "?accounts=sample")).toBe(t.href + "?accounts=sample");
    expect(tabHref(t.href, "")).toBe(t.href);
  }
  expect(currentTab("/spend/detail").href).toBe("/history");
  expect(currentTab("/machines").href).toBe("/devices");
  expect(currentTab("/sources").label).toBe("Sources");
  expect(currentTab("/unrelated").label).toBe("Overview");
});

it("carries only a valid day or UTC hour through an old session link", () => {
  for (const b of ["2026-12-01", "2026-12-01T23:00:00Z"]) expect(isSessionBucket(b)).toBe(true);
  for (const b of ["2026-12-01T23", "2026-12-01T24:00:00Z", "2026-12-42", ["2026-12-01"], "private", null]) {
    expect(isSessionBucket(b)).toBe(false);
  }
});

it("keeps a week, its period and the filters in this tab for this viewer and account only", () => {
  const store: Record<string, string> = { theme: "dark" };
  vi.stubGlobal("sessionStorage", Object.assign(store, {
    getItem: (k: string) => store[k], setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
  }));
  const key = selectionKey("member", "a");
  const range = { preset: "week", shift: -2, period: 1 } as const;
  const filters = { ...clearFilters(), pc: ["Laptop"], model: ["sample"] };
  saveSelection(key, range, filters);
  expect(restoreSelection(storedSelection(key), { preset: "week" })).toEqual({ range, filters });
  expect(storedSelection(selectionKey("member", "b"))).toBe("");
  expect(storedSelection(selectionKey("viewer", "a"))).toBe("");
  expect(storedSelection(selectionKey("member", null))).toBe("");
  expect(restoreSelection(storedSelection(key), { preset: "5h" }).range).toEqual({ preset: "5h" });
  const calendar = { from: "2026-04-01", to: "2026-04-15" };
  expect(restoreSelection(storedSelection(key), calendar)).toEqual({ range: calendar, filters });
  forgetSelections();
  expect(storedSelection(key)).toBe("");
  expect(store.theme).toBe("dark");
});

it("validates tab state and keeps filters usable with storage disabled", () => {
  vi.stubGlobal("sessionStorage", undefined);
  const range = { preset: "week" } as const;
  const key = selectionKey("viewer", null);
  const filters = { ...clearFilters(), pc: ["Laptop"] };
  const raw = saveSelection(key, range, filters);
  expect(storedSelection(key)).toBe("");
  expect(restoreSelection(raw, range)).toEqual({ range, filters });
  for (const bad of ["", "[", "null", "{}"]) expect(restoreSelection(bad, range)).toEqual({ range, filters: null });
  const invalid = JSON.stringify({ range: { preset: "week", shift: -999 }, filters: { pc: [" Laptop  ", 1, "Laptop"] } });
  expect(restoreSelection(invalid, range)).toEqual({ range, filters });
  expect(() => forgetSelections()).not.toThrow();
});

it("shows day bounds as local dates and the exclusive hour at the end of each window", () => {
  const tz = "America/New_York";
  expect(rangeCaption({ from: "2026-02-07", to: "2026-02-07", tz })).toBe("Feb 7, 2026 · EST");
  expect(rangeCaption({ from: "2026-03-03", to: "2026-03-09", tz })).toBe("Mar 3 – 9, 2026 · America/New_York");
  expect(rangeCaption({ from: "2025-12-31", to: "2026-01-03", tz })).toBe("Dec 31, 2025 – Jan 3, 2026 · EST");
  expect(rangeCaption({ from: "2026-03-08T06", to: "2026-03-09T04", tz })).toBe("Mar 8 01:00 EST – Mar 8 24:00 · EDT");
});
