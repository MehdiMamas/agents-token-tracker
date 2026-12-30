import { beforeEach, describe, expect, it } from "vitest";
import { loadDashboard } from "@/lib/dashboard";
import { DEFAULT_FILTERS } from "@/lib/dashboard-types";
import { query } from "@/lib/db";
import { codexWeeks, walkResets, windowBounds, type Snapshot } from "@/lib/limit-math";
import { backfillResets, limitHistory } from "@/lib/limits";
import { modelColor, modelKey, modelName, NO_MODEL, sortModels } from "@/lib/model-names";
import { freshDb, msg } from "./helpers-seed";

const A = `c0dec0dec0dec0de${"1".repeat(48)}`, NOW = new Date("2026-12-30T12:00:00Z");
// Made-up readings in the shape Codex gives: an unused window is always "now + 7 days".
const READ: [string, number, string][] = [
  ["2026-12-14T03:00:00Z", 5, "2026-12-20T09:00:00Z"], // first use Dec 13 09:00
  ["2026-12-15T20:00:00Z", 40, "2026-12-20T09:00:00Z"],
  ["2026-12-17T10:30:00Z", 3, "2026-12-24T10:00:00Z"], // reset early, used again from Dec 17 10:00
  ["2026-12-23T10:00:00Z", 50, "2026-12-24T10:00:00Z"],
  ["2026-12-29T10:00:00Z", 13, "2027-01-05T09:00:00Z"],
  ["2026-12-30T01:49:00Z", 0, "2027-01-06T01:49:00Z"], // the reset
  ["2026-12-30T03:22:00Z", 0, "2027-01-06T03:22:00Z"], // still unused: only the clock moved
  ["2026-12-30T07:50:00Z", 1, "2027-01-06T07:45:00Z"], // first use
];
const snap = ([captured_at, used_pct, resets_at]: [string, number, string]): Snapshot => ({ account: A, person: "ann", pc: "pc1", window_name: "seven_day", used_pct, resets_at, captured_at });

describe("Codex weeks", () => {
  beforeEach(async () => {
    await freshDb();
    await query(`insert into pcs (pc, person, account) values ('pc1','ann','${A}')`);
    for (const r of READ) await query("insert into limit_snapshots (account, person, pc, window_name, used_pct, resets_at, captured_at) values ($1,'ann','pc1','seven_day',$2,$3,$4)", [A, r[1], r[2], r[0]]);
    await msg({ id: "1", account: A, sid: "s", ts: "2026-12-14T02:00:00Z", model: "gpt-6.2-astra", cost: 1 });
    await msg({ id: "2", account: A, sid: "s", ts: "2026-12-17T11:00:00Z", model: "gpt-6.3-astra", cost: 2 });
    await msg({ id: "3", account: A, sid: "s", ts: "2026-12-30T07:46:00Z", model: "gpt-6.3-astra", cost: 4 });
    await backfillResets(A, true);
  });
  const resets = async () => (await query<{ at: Date }>("select at from limit_resets where account = $1 order by at", [A])).map((r) => new Date(r.at).toISOString().slice(0, 16));

  it("an unused window whose reset time moves with the clock is not a reset", async () => {
    expect(walkResets(null, READ.map(snap)).filter((e) => e.idle)).toHaveLength(2);
    expect(await resets()).toEqual(["2026-12-17T10:00", "2026-12-24T10:00", "2026-12-30T01:49"]);
  });
  it("a reset after a window with 0% but real use in the logs is kept", async () => {
    await msg({ id: "4", account: A, sid: "s", ts: "2026-12-30T02:30:00Z", model: "gpt-6.3-astra", cost: 1 });
    await backfillResets(A, true);
    expect((await resets()).at(-1)).toBe("2026-12-30T03:22");
  });
  it("a past week shows all its days, lists its limit windows and opens each one", async () => {
    const load = (range: object) => loadDashboard({ filters: { ...DEFAULT_FILTERS }, range, by: "hour", metric: "cost", pctWindow: "seven_day", account: A, tz: "UTC" } as never, null, null, NOW) as Promise<Record<string, never>>;
    const all = await load({ preset: "week", shift: -2 }) as never as { range: { from: string; to: string }; totals: { cost: number }; series: unknown[]; resetPeriods: { selected: number; periods: { cost: number }[] }; limitPast: { seven_day: unknown } };
    expect([all.range.from, all.range.to, all.totals.cost, all.series.length]).toEqual(["2026-12-16T08", "2026-12-23T08", 2, 168]);
    expect(all.resetPeriods).toMatchObject({ selected: -1, periods: [{ cost: 0 }, { cost: 2 }] });
    const part = await load({ preset: "week", shift: -2, period: 0 }) as never as typeof all;
    expect([part.range.to, part.totals.cost]).toEqual(["2026-12-17T10", 0]);
    const old = await load({ preset: "week", shift: -3 }) as never as typeof all;
    expect([old.range.from, old.totals.cost]).toEqual(["2026-12-09T08", 1]);
  });
  it("past weeks end at the reset that came first, at once, and leave unused windows out", async () => {
    const h = await limitHistory(A, "seven_day", "2026-11-01T00:00:00Z", NOW.toISOString(), NOW);
    expect(h.map((w) => [w.start.slice(0, 13), w.resetsAt.slice(0, 13), w.usedPct, w.early])).toEqual([
      ["2026-12-29T09", "2026-12-30T01", 13, true], ["2026-12-17T10", "2026-12-24T10", 50, false], ["2026-12-13T09", "2026-12-17T10", 40, true],
    ]);
    expect(codexWeeks([], [], "2026-11-01T00:00:00Z", NOW)).toEqual([]);
  });
  it("the first use after a reset does not start one more window", () => {
    const ev = [{ at: "2026-12-30T01:49:00Z", source: "early" as const }];
    expect(windowBounds(ev, "2027-01-06T07:45:00Z", null, NOW, 8, true)).toHaveLength(1);
    expect(windowBounds(ev, "2027-01-06T07:45:00Z", null, NOW)).toHaveLength(2);
  });
});

describe("exact model names", () => {
  it("names", () => {
    expect(["gpt-6.3-astra", "gpt-5.3-codex", "gpt-5.5", "claude-opus-5-6", "claude-haiku-4-5-20251001", "claude-3-5-haiku", "codex-auto-review", "astra", NO_MODEL].map(modelName))
      .toEqual(["GPT-6.3 Astra", "GPT-5.3 Codex", "GPT-5.5", "Opus 5.6", "Haiku 4.5", "Haiku 3.5", "codex-auto-review", "Astra", "Not named in the log"]);
    expect([modelKey(null), modelKey(""), modelKey("claude-haiku-4-5-20251001"), modelKey("claude-opus-5-6[1m]")]).toEqual([NO_MODEL, NO_MODEL, "claude-haiku-4-5", "claude-opus-5-6"]);
  });
  it("order and shades: newest first, each model of a family its own colour", () => {
    expect(sortModels(["codex-auto-review", "gpt-6.2-astra", "gpt-6.3-astra", "claude-opus-5-6"])).toEqual(["claude-opus-5-6", "gpt-6.3-astra", "gpt-6.2-astra", "codex-auto-review"]);
    expect(modelColor("gpt-6.3-astra")).toBe("var(--tier-astra)");
    expect(new Set(["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6-astra"].map(modelColor)).size).toBe(3);
  });
});
