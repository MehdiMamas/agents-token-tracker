import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { ensureSchema, query, setTestDb } from "@/lib/db";
import { buildQuality, type PrOutcome } from "@/lib/pr-outcomes";
import { loadQuality } from "@/lib/quality";
import type { TaskSession } from "@/lib/tasks";

const now = new Date("2026-11-26T12:00:00Z");
const pr = (n: number, o: Partial<PrOutcome> = {}): PrOutcome => ({
  repo: "o/r", number: n, title: `t${n}`, branch: `b${n}`, files: ["a.ts"], first_ci_pass: true, reverted: false, follow_up_fix: false,
  created_at: "2026-11-20T00:00:00Z", merged_at: "2026-11-24T00:00:00Z", closed_at: null, closes: [], review_comments: null, ...o,
});

describe("buildQuality", () => {
  it("frame example: 10 merged, 1 reverted, 2 reworked, 3 pending, cost 21", () => {
    const prs = [
      ...Array.from({ length: 4 }, (_, i) => pr(i + 1, { merged_at: "2026-11-10T00:00:00Z" })),
      pr(5, { reverted: true, merged_at: "2026-11-10T00:00:00Z" }),
      pr(6, { follow_up_fix: true, merged_at: "2026-11-10T00:00:00Z" }), pr(7, { follow_up_fix: true, merged_at: "2026-11-10T00:00:00Z" }),
      ...[8, 9, 10].map((n) => pr(n, { merged_at: "2026-11-25T00:00:00Z" })),
    ];
    const slices = prs.map((p, i) => ({ branch: p.branch, project: "r", first_prompt: null, cost: i === 0 ? 12 : 1 }));
    const q = buildQuality(prs, new Map(), now, null, [], { range: { from: "2026-11-01", to: "2026-11-15" }, cur: { sessions: [], corrections: { corrections: 6, sessions: 4 } }, prev: { sessions: [], corrections: { corrections: 0, sessions: 0 } } }, slices);
    expect(q.cur).toMatchObject({ merged: 10 - 3, good: 4 });
    const all = buildQuality(prs, new Map(), now, null, [], { range: { from: "2026-11-01", to: "2026-11-30" }, cur: { sessions: [], corrections: { corrections: 6, sessions: 4 } }, prev: { sessions: [], corrections: { corrections: 0, sessions: 0 } } }, slices);
    expect(all.cur).toMatchObject({ merged: 10, good: 7, reverted: 1, reworked: 2, rework_pending: 3, pr_cost_usd: 21 });
    expect(all.cur.rework_rate).toBeCloseTo(0.3);
    expect(all.cur.cost_per_merged).toBeCloseTo(2.1);
    expect(all.cur.cost_per_good).toBeCloseTo(3);
    expect(all.corrections).toEqual({ cur: 1.5, prev: null, change: null, tone: null });
    expect(all.compare_label).toBe("previous 30d");
    expect(all.reworked).toHaveLength(3);
    expect(all.totals).toEqual({ prs: 10, merged: 10, costed: 10 });
  });
  it("weekly mode compares the last two weeks and caps the list at 40", () => {
    const prs = Array.from({ length: 45 }, (_, i) => pr(i + 1, { merged_at: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T00:00:00Z` }));
    const q = buildQuality(prs, new Map<string, TaskSession[]>(), now, "x", [{ week: "2026-11-23", corrections: 2, sessions: 4 }], null, []);
    expect(q.compare_label).toBe("last week");
    expect(q.prs).toHaveLength(40);
    expect(q.prs[0].files).toEqual([]);
    expect(q.corrections).toMatchObject({ cur: 0.5, prev: null });
    expect(q.weeks).toHaveLength(8);
  });
});

describe("loadQuality", () => {
  beforeEach(async () => {
    const db = new PGlite();
    setTestDb(db);
    await ensureSchema(db);
    const msg = (id: string, sid: string, ts: string, cost: number, account: string | null) => query(
      `insert into messages (pc, message_id, person, session_id, ts, model, model_tier, branch, project, cost_usd, account) values ('pc1',$1,'ann',$2,$3,'m','opus','b1','r',$4,$5)`, [id, sid, ts, cost, account]);
    await msg("a", "s1", "2026-11-20T10:00:00Z", 3, "acc1");
    await msg("b", "s1", "2026-11-24T10:00:00Z", 2, "acc1");
    await msg("c", "s2", "2026-11-24T10:00:00Z", 7, "acc2");
    await query(`insert into sessions (pc, session_id, person, first_ts, corrections) values ('pc1','s1','ann','2026-11-20T10:00:00Z',3),('pc1','s2','ann','2026-11-24T10:00:00Z',9)`);
    await query(`insert into pr_outcomes (repo, number, branch, created_at, merged_at, first_ci_pass) values ('o/r',1,'b1','2026-11-19T00:00:00Z','2026-11-25T00:00:00Z',true)`);
    await query(`insert into pr_scan_coverage (id, run_id, finished, planned, ok, failed) values (1,'r1',true,'["o/r"]','["o/r"]','[]')`);
  });
  it("weekly: costs the PR from its branch spend across accounts, corrections only of the account", async () => {
    const q = await loadQuality("acc1", null, now);
    expect(q.cur.merged).toBe(1);
    expect(q.prs[0].cost_usd).toBe(12);
    expect(q.scanned_at).not.toBeNull();
    expect(q.coverage).toMatchObject({ planned: 1, ok: ["o/r"], partial: false });
    expect(q.corrections.cur).toBe(null);
    expect(q.corrections.prev).toBe(3);
  });
  it("range: the period folds its own sessions", async () => {
    const q = await loadQuality("acc1", null, now, { from: "2026-11-22", to: "2026-11-26" });
    expect(q.compare_label).toBe("previous 5d");
    expect(q.corrections).toMatchObject({ cur: null, prev: 3 });
  });
  it("rejects a bad time zone", async () => {
    await expect(loadQuality("all", null, now, { from: "2026-11-22", to: "2026-11-26", tz: "Nope/Zone" })).rejects.toThrow("invalid tz");
  });
});
