import { expect, it } from "vitest";
import { CODEX_NOT_RECORDED } from "@/lib/accounts-shared";
import { dashboardAccountDays } from "@/lib/codex-estimates";
import { query } from "@/lib/db";
import { clearFilters } from "@/lib/filters";
import { monthUnpricedTokens } from "@/lib/tool-logs";
import { accountOf, CODEX } from "@/lib/tools";
import { freshDb, msg } from "./helpers-seed";

const account = accountOf(CODEX, "a".repeat(64)), other = accountOf(CODEX, "b".repeat(64));
const day = (n: number) => "2026-04-" + String(n).padStart(2, "0");
const at = (n: number, time = "00:00") => day(n) + "T" + time + ":00Z";
const now = new Date(at(30, "17:00"));
const report = async (from: number, to = from) =>
  (await dashboardAccountDays(account, at(from), at(to + 1), now, null, clearFilters()))!.days;
const total = (n: number, tokens: number, id = account) =>
  query("insert into codex_days (account, day, tokens) values ($1,$2,$3)", [id, day(n), tokens]);
const sol = "gpt-6.2-sol", astra = "gpt-6.3-astra";

it("uses the local 15 UTC days around each gap, including both edges and all token kinds", async () => {
  await freshDb();
  await total(8, 1_000);
  await total(24, 1_000);
  await msg({ account, id: "early", sid: "one", ts: at(1), model: sol, input: 10, output: 20, read: 30, write: 40, cost: 1 });
  await msg({ account, id: "end", sid: "two", ts: at(15, "23:59"), model: astra, input: 40, output: 10, cost: 3 });
  await msg({ account, id: "late", sid: "three", ts: at(17), model: astra, input: 50, output: 50, cost: 9 });
  await msg({ account, id: "unknown", sid: "four", ts: at(7), model: "unlisted", input: 100_000, cost: 0 });
  await msg({ account: other, id: "different", sid: "five", ts: at(8), model: astra, input: 50_000, cost: 500 });
  const days = await report(8, 24);
  expect(days).toHaveLength(2); // No made-up rows for missing totals.
  expect(days[0].estimate).toEqual({ usd: expect.closeTo(1_000 * 4 / 150, 9), likelyModel: sol, weak: false });
  expect(days[1].estimate).toEqual({ usd: 90, likelyModel: astra, weak: false });
  expect(await report(8)).toEqual([days[0]]); // Both samples lie outside this selection.
});

it("falls back to the nearest priced UTC day, including both sides on a tie, with no invented winner", async () => {
  await freshDb();
  for (const n of [13, 14, 15]) await total(n, 100);
  await msg({ account, id: "early", sid: "a", ts: at(4), model: sol, input: 60, output: 0, cost: 1 });
  await msg({ account, id: "also", sid: "b", ts: at(4, "23:59"), model: sol + "-20260101", input: 40, output: 0, cost: 1 });
  await msg({ account, id: "after", sid: "c", ts: at(24), model: astra, input: 100, output: 0, cost: 6 });
  await msg({ account, id: "far", sid: "d", ts: at(25), model: astra, input: 500, cost: 500 });
  const days = await report(13, 15);
  expect(days.map((d) => d.estimate)).toEqual([
    { usd: 2, likelyModel: sol, weak: true }, { usd: 4, likelyModel: null, weak: true }, { usd: 6, likelyModel: astra, weak: true },
  ]);
});

it("uses no other account, leaves unpriced usage unknown and keeps plan totals independent", async () => {
  await freshDb();
  await total(12, 500);
  await msg({ account: other, id: "other", sid: "other", ts: at(12), model: astra, cost: 5 });
  expect((await report(12))[0].estimate).toBeNull();
  await msg({ account, id: "unpriced", sid: "local", ts: at(12), model: "future", cost: 0 });
  expect((await report(12))[0]).toMatchObject({ logged: 150, estimate: null });
  await msg({ account, id: "priced", sid: "local", ts: at(13), model: sol, cost: 3 });
  await total(13, 75);
  await total(14, 0);
  const [gap, higher, zero] = await report(12, 14);
  expect(gap.estimate?.usd).toBeCloseTo(7);
  expect(higher.logged).toBe(150);
  expect(higher).not.toHaveProperty("estimate");
  expect(zero).not.toHaveProperty("estimate");
  expect(await monthUnpricedTokens(account, now)).toBe(350);
});

it("returns no out-of-scope data and omits estimates for filters and unrecorded accounts", async () => {
  await freshDb();
  const viewer = { id: "demo", mode: "account" as const, accounts: [other], unknown: {} };
  await total(12, 500);
  await total(12, 500, CODEX_NOT_RECORDED);
  await msg({ account, id: "a", sid: "a", ts: at(12), model: sol, cost: 3 });
  expect(await dashboardAccountDays(account, at(12), at(13), now, viewer, clearFilters())).toBeUndefined();
  const filtered = await dashboardAccountDays(account, at(12), at(13), now, null, { ...clearFilters(), pc: ["one"] });
  const unknown = await dashboardAccountDays(CODEX_NOT_RECORDED, at(12), at(13), now, null, clearFilters());
  for (const r of [filtered, unknown]) expect(r?.days[0]).not.toHaveProperty("estimate");
});
