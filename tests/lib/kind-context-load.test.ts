import { beforeEach, describe, expect, it } from "vitest";
import { contextSpend, loadOverhead, loadRows as ctxRows, loadSwitches, loadWorkerStart } from "@/lib/context-spend";
import { query } from "@/lib/db";
import { kindSpend, loadBaselines, loadOpusWorkers, loadRows } from "@/lib/kind-spend";
import { freshDb, msg, session } from "./helpers-seed";

const range = { from: "2026-11-10", to: "2026-11-10", tz: "UTC" };

beforeEach(async () => {
  await freshDb();
  await msg({ id: "a", sid: "s1", ts: "2026-11-10T10:00:00Z", cost: 6, read: 1000 });
  await msg({ id: "b", sid: "s1", ts: "2026-11-10T11:00:00Z", model: "claude-sonnet-5-5", cost: 1, write: 1000, read: 500 });
  await msg({ id: "c", sid: "s2", ts: "2026-11-10T10:30:00Z", cost: 2, kind: "worker", read: 200_000, input: 10 });
  await msg({ id: "d", sid: "s3", ts: "2026-11-10T10:40:00Z", cost: 9, account: "acc2" });
  await msg({ id: "e", sid: "s1", ts: "2026-11-09T10:00:00Z", cost: 4 });
  await session("s2", { kind: "worker" });
  await query("insert into baselines (account, name, from_day, to_day, snapshot) values ('acc1','a','2026-11-01','2026-11-02','{}'),('acc1','b','2026-11-01','2026-11-02','{}')");
});

describe("kind-spend loaders", () => {
  it("loadRows groups by day, tier and kind for the account", async () => {
    const rows = await loadRows(range, "acc1", null);
    expect(rows.map((r) => `${r.tier}/${r.kind}/${r.calls}/${r.cost_usd}`)).toEqual(["opus/main/1/6", "opus/worker/1/2", "sonnet/main/1/1"]);
    expect(rows[0].tokens).toBe(100 + 50 + 1000);
  });
  it("loadOpusWorkers lists worker sessions by Opus cost", async () => {
    expect(await loadOpusWorkers(range, "acc1", null)).toEqual([{ pc: "pc1", session_id: "s2", person: "ann", cost_usd: 2, calls: 1, last_ts: "2026-11-10T10:30:00.000Z" }]);
  });
  it("loadBaselines is newest first", async () => {
    expect((await loadBaselines("acc1") as { name: string }[]).map((b) => b.name)).toEqual(["b", "a"]);
  });
  it("kindSpend: Opus shares, previous day, baselines left to their own route", async () => {
    const k = await kindSpend(range, "acc1", null, undefined);
    expect(k.opus_by_kind.main).toMatchObject({ usd: 6, share: 0.75 });
    expect(k.opus_by_kind.worker).toMatchObject({ usd: 2, share: 0.25 });
    expect(k.previous.opus_by_kind.main.usd).toBe(4);
    expect(k.baselines).toEqual([]);
    expect(k.since_routing?.from).toBe("2026-10-15");
    expect(k.opus_workers).toHaveLength(1);
  });
});

describe("context-spend loaders", () => {
  it("loadRows counts calls and dollars above each step", async () => {
    const [opus] = (await ctxRows(range, "acc1", null)).filter((r) => r.tier === "opus");
    expect(opus).toMatchObject({ calls: 2, calls_150k: 1, calls_300k: 0, usd: 8, usd_150k: 2, cache_read_tokens: 201_000 });
  });
  it("loadWorkerStart takes each worker session's first call", async () => {
    expect(await loadWorkerStart(range, "acc1", null)).toEqual({ median: 200_010, sessions: 1, by_day: [{ day: "2026-11-10", median: 200_010, sessions: 1 }] });
    expect((await loadWorkerStart({ from: "2026-01-01", to: "2026-01-02" }, "acc1", null)).median).toBeNull();
  });
  it("loadOverhead uses the first call of main sessions only", async () => {
    const o = await loadOverhead(range, "acc1", null);
    expect(o.sessions).toBe(1);
    expect(o.median).toBe(1100);
    expect(o.by_tier[0]).toMatchObject({ tier: "opus", sessions: 1, median: 1100 });
  });
  it("loadSwitches prices the cache written again after a model change", async () => {
    const [s] = await loadSwitches(range, "acc1", null);
    expect(s).toMatchObject({ tier: "sonnet", calls: 1, write_tokens: 1000 });
    expect(s.recache_usd).toBeGreaterThan(s.extra_usd);
    expect(s.extra_usd).toBeGreaterThan(0);
  });
  it("contextSpend bundles them and totals the rows", async () => {
    const c = await contextSpend(range, "acc1", null);
    expect(c.totals.opus.calls).toBe(2);
    expect(c.switches).toHaveLength(1);
  });
});
