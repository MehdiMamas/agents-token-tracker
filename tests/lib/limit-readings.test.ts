import { expect, it } from "vitest";
import { query } from "@/lib/db";
import { fitsLimitChart, loadLimitReadings } from "@/lib/limit-readings";
import { loadDashboard } from "@/lib/dashboard";
import { DEFAULT_FILTERS } from "@/lib/dashboard-types";
import { freshDb, msg } from "./helpers-seed";

const a = "a".repeat(32), b = "c0dec0dec0dec0de" + "b".repeat(48);
const range = { from: "2026-11-01", to: "2026-11-07", by: "hour", note: null, tz: "America/New_York" } as const;
const now = new Date("2026-11-08T08:00:00Z");

it("accepts a past seven-day window through fall-back but skips larger ranges", () => {
  expect(fitsLimitChart(range)).toBe(true);
  expect(fitsLimitChart({ ...range, to: "2026-11-08" })).toBe(false);
  const h = { ...range, from: "2026-11-01T06", to: "2026-11-08T06" };
  expect(fitsLimitChart(h)).toBe(true);
  expect(fitsLimitChart({ ...h, to: "2026-11-08T07" })).toBe(false);
});

it("keeps observations separate across repeated hours, windows, accounts, resets and gaps", async () => {
  await freshDb();
  const add = (at: string, value: number, account = a, name = "seven_day", reset = "2026-11-01T05:30Z") =>
    query(`insert into limit_snapshots (account, person, pc, window_name, used_pct, captured_at, resets_at)
      values ($1, 'sample', 'fixture', $2, $3, $4, $5)`, [account, name, value, at, reset]);
  await add("2026-11-01T03:59Z", 95);
  await add("2026-11-01T05:05Z", 92);
  await add("2026-11-01T05:44Z", 0, a, "seven_day", "2026-11-08T05:30Z");
  await add("2026-11-01T05:45Z", 99, b);
  await add("2026-11-01T06:01Z", 7, a, "seven_day", "2026-11-08T05:30Z");
  await add("2026-11-02T01:30Z", 30, a, "five_hour", "2026-11-02T03:30Z");
  await add("2026-11-08T05:00Z", 100);
  const rows = await loadLimitReadings(a, range, null, now);
  expect(rows).toEqual([
    { t: "2026-11-02T01:00:00Z", name: "five_hour", used: 30, peak: 30, capturedAt: "2026-11-02T01:30:00.000Z", resetsAt: "2026-11-02T03:30:00.000Z" },
    { t: "2026-11-01T05:00:00Z", name: "seven_day", used: 0, peak: 92, capturedAt: "2026-11-01T05:44:00.000Z", resetsAt: "2026-11-08T05:30:00.000Z" },
    { t: "2026-11-01T06:00:00Z", name: "seven_day", used: 7, peak: 7, capturedAt: "2026-11-01T06:01:00.000Z", resetsAt: "2026-11-08T05:30:00.000Z" },
  ]);
  expect(await loadLimitReadings(a, range, null, new Date("2026-11-01T05:18Z"))).toMatchObject([{ used: 92 }]);
  expect(await loadLimitReadings(a, range, { mode: "own", id: "sample", accounts: [b], unknown: {} }, now)).toEqual([]);
  expect(await loadLimitReadings(a, { ...range, by: "day" }, null, now)).toMatchObject([
    { t: "2026-11-01", name: "five_hour", used: 30 }, { t: "2026-11-01", name: "seven_day", used: 7, peak: 92 },
  ]);
  expect(await loadLimitReadings(a, { ...range, to: "2026-11-12" }, null, now)).toBeNull();

  await msg({ id: "1", sid: "1", ts: "2026-11-01T05:10Z", account: b });
  const d = await loadDashboard({ filters: DEFAULT_FILTERS, range, tz: range.tz, account: b, metric: "tokens", by: "hour", pctWindow: "seven_day" }, null, null, now);
  expect(d.limitReadings).toMatchObject([{ used: 99, peak: 99 }]);
});
