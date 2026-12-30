import { beforeEach, describe, expect, it } from "vitest";
import { backfillLinks } from "@/lib/backfill-links";
import { query } from "@/lib/db";
import { pulseVersion } from "@/lib/pulse";
import { costSql, recomputeCosts, recomputePage } from "@/lib/recompute";
import { loadTasks } from "@/lib/tasks";
import { freshDb, msg, session } from "./helpers-seed";

const range = { from: "2026-11-10", to: "2026-11-10", tz: "UTC" };
beforeEach(async () => { await freshDb(); });

describe("loadTasks", () => {
  it("joins sessions to their issue, counts the prompt once and keeps unattributed spend apart", async () => {
    await session("s1", { kind: "worker", prompt: "please fix o/r#12 today" });
    await msg({ id: "a", sid: "s1", ts: "2026-11-10T10:00:00Z", cost: 3, branch: "issue-12" });
    await msg({ id: "b", sid: "s1", ts: "2026-11-10T10:05:00Z", model: "claude-haiku-5-5", cost: 1, branch: "issue-12" });
    await msg({ id: "c", sid: "s2", ts: "2026-11-10T11:00:00Z", cost: 2 });
    await msg({ id: "d", sid: "s3", ts: "2026-11-10T11:00:00Z", cost: 50, account: "acc2" });
    const t = await loadTasks(range, "acc1", null);
    expect(t.tasks).toHaveLength(1);
    expect(t.tasks[0]).toMatchObject({ key: "o/r#12", cost_usd: 4, calls: 2, workers: 1, sessions: 1, tiers: { opus: 3, haiku: 1 } });
    expect(t.totals).toMatchObject({ tasks: 1, unattributed_usd: 2, unattributed_sessions: 1 });
  });
  it("hides other people's pc, session and prompt from a masked viewer", async () => {
    await session("s1", { person: "bob", prompt: "fix o/r#9" });
    await msg({ id: "a", sid: "s1", ts: "2026-11-10T10:00:00Z", cost: 3, person: "bob" });
    const t = await loadTasks(range, "acc1", { id: "ann", mode: "own", accounts: ["acc1"], unknown: {} });
    expect(t.tasks).toHaveLength(0); // own mode narrows to the viewer's person
  });
});

describe("pulseVersion", () => {
  beforeEach(async () => {
    await query("insert into pcs (pc, person, account, last_upload_at) values ('p1','ann','a1','2026-11-10T10:00:00Z'),('p2','ann','a2','2026-11-11T10:00:00Z'),('p3','ann',null,'2026-11-12T10:00:00Z')");
  });
  it("is the newest upload of the selected accounts, to the microsecond, or null", async () => {
    expect(await pulseVersion(null, "all")).toBe("2026-11-12T10:00:00.000000Z");
    expect(await pulseVersion(null, "a1")).toBe("2026-11-10T10:00:00.000000Z");
    expect(await pulseVersion(null, "a1,a2")).toBe("2026-11-11T10:00:00.000000Z");
    expect(await pulseVersion(null, "unknown")).toBe("2026-11-12T10:00:00.000000Z");
    expect(await pulseVersion(null, "nope")).toBeNull();
    expect(await pulseVersion({ id: "x", mode: "account", accounts: ["a2"], unknown: {} }, "all")).toBe("2026-11-11T10:00:00.000000Z");
  });
});

describe("recompute and backfill", () => {
  it("reprices each model once and counts what changed", async () => {
    await msg({ id: "a", sid: "s", ts: "2026-11-10T10:00:00Z", cost: 0, input: 1_000_000, output: 0 });
    await msg({ id: "b", sid: "s", ts: "2026-11-10T10:01:00Z", cost: 0, input: 1_000_000, output: 0 });
    await msg({ id: "c", sid: "s", ts: "2026-11-10T10:02:00Z", model: "mystery", cost: 7 });
    expect(await recomputeCosts()).toEqual({ models: 2, messages: 3 });
    const rows = await query<{ message_id: string; cost_usd: number }>("select message_id, cost_usd from messages order by message_id");
    expect(rows[0].cost_usd).toBeGreaterThan(0);
    expect(rows[2].cost_usd).toBe(0);
    expect(costSql("mystery")).toBe("0");
  });
  it("pages through accounts five at a time", async () => {
    for (let i = 1; i <= 6; i++) await query("insert into accounts (account) values ($1)", [`a${i}`]);
    const first = await recomputePage(null, true);
    expect(first.next).toBe("/api/recompute?cursor=a5&rebuild=1");
    const second = await recomputePage("a5", true);
    expect(second.next).toBeNull();
    expect(second.costs).toBeNull();
  });
  it("backfillLinks fills the issue from the first prompt and recounts workers", async () => {
    await session("s1", { kind: "worker", prompt: "see o/r#3" });
    await session("s2", { prompt: "no link" });
    expect(await backfillLinks()).toMatchObject({ ok: true, issues_filled: 1, with_issue: 1, workers: 1 });
    expect((await backfillLinks()).issues_filled).toBe(0);
  });
});
