// DB-backed M3 rules on PGlite: reset recording, removal, the bank, detection from stored snapshots, warm claim, departments.
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureSchema, query, setTestDb } from "../../src/lib/db";
import { backfillResets, detectResets, getBank, prevWeekly, recentResets, recordReset, removeReset, setBank } from "../../src/lib/limits";
import { WARM_KEY, WARM_MAX_CARDS, warmHotCards } from "../../src/lib/card-warm";
import { refreshDepartments } from "../../src/lib/ingest";

let db: PGlite;
beforeEach(async () => { db = new PGlite(); await ensureSchema(db); setTestDb(db); });
afterEach(() => setTestDb(null));

const A = "acct";
const snap = (pct: number, cap: string, resets = "2026-11-10T00:00:00Z") => ({ account: A, person: "p", pc: "x", window_name: "seven_day", used_pct: pct, resets_at: resets, captured_at: cap });
const store = (s: ReturnType<typeof snap>) => query(`insert into limit_snapshots (account, person, pc, window_name, used_pct, resets_at, captured_at) values ($1,$2,$3,$4,$5,$6,$7)`, [s.account, s.person, s.pc, s.window_name, s.used_pct, s.resets_at, s.captured_at]);
const NOW = new Date("2026-11-09T12:00:00Z");

describe("resets and the bank (HB8)", () => {
  it("an early reset takes one from the bank; a scheduled one does not; same reset within 10 min is kept", async () => {
    await setBank(A, 3, "t");
    expect(await recordReset(A, { at: "2026-11-09T10:00:00Z", source: "early" })).toBe("inserted");
    expect(await getBank(A)).toBe(2);
    expect(await recordReset(A, { at: "2026-11-09T10:05:00Z", source: "early" })).toBe("kept");
    expect(await recordReset(A, { at: "2026-11-09T11:00:00Z", source: "scheduled" })).toBe("inserted");
    expect(await getBank(A)).toBe(2);
    expect((await recentResets(A, NOW)).map((r) => r.source)).toEqual(["early", "scheduled"]);
  });
  it("a reset marked at bank 0 took nothing, so removing it gives nothing back", async () => {
    await recordReset(A, { at: "2026-11-09T10:00:00Z", source: "manual" });
    expect((await recentResets(A, NOW))[0].tookBank).toBe(false);
    await setBank(A, 3, "t");
    await removeReset(A, "2026-11-09T10:00:00Z");
    expect(await getBank(A)).toBe(3);
  });
  it("the bank never goes below 0, and removal gives it back, at most 9", async () => {
    await setBank(A, 1, "t");
    expect(await recordReset(A, { at: "2026-11-09T10:00:00Z", source: "manual" })).toBe("inserted");
    expect(await getBank(A)).toBe(0);
    expect(await removeReset(A, "2026-11-09T10:00:00Z")).toEqual({ status: "removed", source: "manual" });
    expect(await getBank(A)).toBe(1);
    expect(await removeReset(A, "2026-11-09T10:00:00Z")).toEqual({ status: "not_found" });
    await recordReset(A, { at: "2026-11-09T11:00:00Z", source: "scheduled" });
    expect(await removeReset(A, "2026-11-09T11:00:00Z")).toEqual({ status: "not_removable", source: "scheduled" });
    await setBank(A, 5, "t"); await recordReset(A, { at: "2026-11-09T07:00:00Z", source: "early" });
    await setBank(A, 9, "t"); await removeReset(A, "2026-11-09T07:00:00Z");
    expect(await getBank(A)).toBe(9);
  });
  it("an early claim on a scheduled row upgrades it; removing it reverts to scheduled", async () => {
    await setBank(A, 2, "t");
    await recordReset(A, { at: "2026-11-09T10:00:00Z", source: "scheduled" });
    expect(await recordReset(A, { at: "2026-11-09T10:03:00Z", source: "early" })).toBe("upgraded");
    expect(await getBank(A)).toBe(1);
    expect(await removeReset(A, "2026-11-09T10:00:00Z")).toEqual({ status: "reverted", source: "early" });
    expect(await getBank(A)).toBe(2);
    expect((await recentResets(A, NOW))[0].source).toBe("scheduled");
  });
  it("a removed reset stays dismissed so a rebuild does not bring it back", async () => {
    await store(snap(60, "2026-11-09T00:00:00Z")); await store(snap(2, "2026-11-09T01:00:00Z"));
    expect(await backfillResets(A)).toBe(1);
    const [r] = await recentResets(A, NOW); expect(r.source).toBe("early");
    await removeReset(A, r.at);
    expect(await recentResets(A, NOW)).toEqual([]);
    await backfillResets(A, true);
    expect(await recentResets(A, NOW)).toEqual([]);
    expect((await query<{ n: number }>("select count(*)::int as n from limit_resets where dismissed"))[0].n).toBe(1);
  });
});

describe("detection at ingest (prevWeekly, detectResets)", () => {
  it("first batch rebuilds history; later batches detect incrementally and take from the bank", async () => {
    await setBank(A, 2, "t");
    const first = [snap(60, "2026-11-09T00:00:00Z")];
    for (const s of first) await store(s);
    expect(await detectResets(A, await prevWeekly(A, first), first)).toBe(0);
    const prev = await prevWeekly(A, [snap(3, "2026-11-09T01:00:00Z")]);
    expect(prev?.used_pct).toBe(60);
    const next = [snap(3, "2026-11-09T01:00:00Z")]; for (const s of next) await store(s);
    expect(await detectResets(A, prev, next)).toBe(1);
    expect(await getBank(A)).toBe(1);
  });
  it("no weekly row, nothing detected; a drop to 20 percent from 60 is not a reset", async () => {
    expect(await detectResets(A, null, [{ ...snap(1, "2026-11-09T00:00:00Z"), window_name: "five_hour" }])).toBe(0);
    await store(snap(60, "2026-11-09T00:00:00Z")); await backfillResets(A);
    const next = [snap(20, "2026-11-09T01:00:00Z")]; await store(next[0]);
    expect(await detectResets(A, await prevWeekly(A, next), next)).toBe(0);
  });
});

describe("warm claim and departments", () => {
  it("one warm run at a time, refreshes recently read cards, prunes old ones", async () => {
    await query(`insert into card_cache (key, route, person, input, body, computed_at, read_at) values ('a','r','p','i','x',now(),now()),('b','r','p','j','x',now(),now() - interval '4 days')`, [], "cache");
    const seen: string[] = [];
    expect(await warmHotCards(async (c) => { seen.push(c.key); return true; })).toBe(1);
    expect(seen).toEqual(["a"]);
    expect(await warmHotCards(async () => true)).toBe(0);
    const keys = (await query<{ key: string }>("select key from card_cache order by key", [], "cache")).map((r) => r.key);
    expect(keys).toEqual(["__warm__", "a"]);
    expect(WARM_KEY).toBe("__warm__");
  });
  it("warms only cards read in the last 2 hours, at most WARM_MAX_CARDS a run", async () => {
    for (let i = 0; i < WARM_MAX_CARDS + 3; i++) await query(`insert into card_cache (key, route, person, input, body, computed_at, read_at) values ($1,'r','p',$1,'x',now(),now())`, [`k${i}`], "cache");
    await query(`insert into card_cache (key, route, person, input, body, computed_at, read_at) values ('old','r','p','o','x',now(),now() - interval '3 hours')`, [], "cache");
    const seen: string[] = [];
    expect(await warmHotCards(async (c) => { seen.push(c.key); return true; })).toBe(WARM_MAX_CARDS);
    expect(seen).not.toContain("old");
  });
  it("a refresher that throws does not stop the run", async () => {
    await query(`insert into card_cache (key, route, person, input, body, computed_at, read_at) values ('a','r','p','i','x',now(),now())`, [], "cache");
    expect(await warmHotCards(async () => { throw new Error("x"); })).toBe(0);
  });
  it("worker_count and worker_models follow the children, and a second run changes nothing", async () => {
    const ins = (id: string, parent: string | null, model: string | null) => query(`insert into sessions (pc, session_id, person, sm_parent, sm_model) values ('x',$1,'p',$2,$3)`, [id, parent, model]);
    await ins("boss", null, null); await ins("w1", "boss", "opus"); await ins("w2", "boss", "haiku"); await ins("w3", "boss", "opus");
    expect(await refreshDepartments()).toBe(1);
    const [b] = await query<{ worker_count: number; worker_models: string[] }>("select worker_count, worker_models from sessions where session_id = 'boss'");
    expect(b.worker_count).toBe(3); expect([...b.worker_models].sort()).toEqual(["haiku", "opus"]);
    expect(await refreshDepartments()).toBe(0);
    expect((await query<{ worker_count: number }>("select worker_count from sessions where session_id = 'w1'"))[0].worker_count).toBe(0);
  });
});
