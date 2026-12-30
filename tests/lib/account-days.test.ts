import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AccountDays } from "@/components/usage/account-days";
import { CODEX_NOT_RECORDED, UNKNOWN_ACCOUNT } from "@/lib/accounts-shared";
import { accountDates, rangeIso } from "@/lib/buckets";
import type { DashboardResponse, FilterState } from "@/lib/dashboard-types";
import { clearFilters } from "@/lib/filters";
import { accountOf, CODEX } from "@/lib/tools";

const acct = accountOf(CODEX, "a".repeat(64));
const day = (n: number) => "2026-04-0" + n;
const d = {
  account: { account: acct, email: null, displayName: null },
  generatedAt: day(7) + "T03:15:00Z",
  range: { from: day(1), to: day(8), by: "day", tz: "UTC", note: null },
  accountDays: { since: day(2), days: [
    { day: day(2), tokens: 0, logged: 0 },
    { day: day(3), tokens: 1500, logged: 0 },
    { day: day(4), tokens: 2450, logged: 1500 },
    { day: day(5), tokens: 300, logged: 900 },
    { day: day(7), tokens: 100, logged: 40 },
  ] },
} as DashboardResponse;
const render = (patch: Partial<DashboardResponse> = {}, account: string | null = acct, filters: Partial<FilterState> = {}) =>
  renderToStaticMarkup(createElement(AccountDays, { d: { ...d, ...patch }, account, filters: { ...clearFilters(), ...filters } }));
const row = (html: string, n: number) => html.split('<time dateTime="' + day(n) + '">')[1]?.split("</li>")[0];

it("shows the exact local and OpenAI counts, with a nonnegative remainder and no invented model or price", () => {
  const html = render();
  expect(html).toContain("Cloud or other devices");
  expect(html).toContain("no known model or price");
  expect(html).not.toContain("$");
  expect(row(html, 3)?.match(/>1,500</g)).toHaveLength(2);
  expect(row(html, 3)).toContain(">0<");
  for (const count of ["2,450", "1,500", "950"]) expect(row(html, 4)).toContain(">" + count + "<");
  for (const count of ["300", "900", "0", "Above total"]) expect(row(html, 5)).toContain(">" + count + "<");
  expect(row(html, 5)).not.toContain("-600");
  expect(html).toContain("2.51K outside local logs");
});

it("distinguishes reported zero, missing, before reporting, partial and future UTC days", () => {
  const html = render();
  expect(html).toContain("5 of 7 UTC days reported");
  expect(row(html, 1)).toContain("Before first total on Apr 2, 2026");
  expect(row(html, 2)?.match(/>0</g)).toHaveLength(3);
  expect(row(html, 6)).toContain("Total not reported");
  expect(row(html, 6)).not.toContain(">0<");
  expect(row(html, 7)).toContain("Today · partial");
  expect(row(html, 8)).toBeUndefined();
  const past = render({ accountDays: { since: "2026-05-01", days: [] } });
  expect(past).toContain("0 of 7 UTC days reported");
  expect(row(past, 3)).toContain("Before first total");
});

it("shows only the selected, recorded Codex account without filters", () => {
  for (const account of ["b".repeat(32), UNKNOWN_ACCOUNT, CODEX_NOT_RECORDED]) {
    expect(render({ account: { account, email: null, displayName: null } }, account)).toBe("");
  }
  expect(render({}, null)).toBe("");
  expect(render({}, accountOf(CODEX, "c".repeat(64)))).toBe("");
  expect(render({ multi: {} })).toBe("");
  expect(render({ accountDays: { since: null, days: [] } })).toBe("");
  expect(render({ accountDays: undefined })).toBe("");
  for (const facet of ["pc", "project", "model", "person", "kind", "category"]) {
    expect(render({}, acct, { [facet]: ["sample"] })).toBe("");
  }
});

it("uses the same UTC day boundaries for shifted weeks, local dates and a running partial window", () => {
  const now = Date.parse(d.generatedAt);
  expect(accountDates(...rangeIso(day(1), day(2), "Pacific/Auckland"), now)).toEqual(["2026-03-31", day(1)]);
  expect(accountDates(...rangeIso(day(1) + "T15", day(4) + "T15"), now)).toEqual([day(2), day(3), day(4)]);
  expect(accountDates(...rangeIso(day(5) + "T17", day(5) + "T22"), now)).toEqual([]);
  expect(accountDates(...rangeIso(day(7) + "T03", day(7) + "T08"), now)).toEqual([day(7)]);
  expect(accountDates(...rangeIso(day(8), day(9)), now)).toEqual([]);
});
