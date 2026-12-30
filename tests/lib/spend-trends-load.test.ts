import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { ensureSchema, query, setTestDb } from "@/lib/db";
import { loadSpendTrends } from "@/lib/spend-trends";

const now = new Date("2026-11-26T12:00:00Z");

beforeEach(async () => {
  const db = new PGlite();
  setTestDb(db);
  await ensureSchema(db);
  const msg = (id: string, sid: string, ts: string, tier: string, cost: number, acct: string | null, extra = "") => query(
    `insert into messages (pc, message_id, person, session_id, ts, model, model_tier, branch, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, account)
     values ('pc1',$1,'ann',$2,$3,'m',$4,'fix-7',100,50,${extra || "200"},0,$5,$6)`, [id, sid, ts, tier, cost, acct]);
  await msg("a", "s1", "2026-11-25T10:00:00Z", "opus", 4, "acc1");
  await msg("b", "s1", "2026-11-25T11:00:00Z", "sonnet", 1, "acc1");
  await msg("c", "s2", "2026-11-18T10:00:00Z", "sonnet", 2, "acc2");
  await query(`insert into sessions (pc, session_id, person, first_prompt) values ('pc1','s1','ann','fix #7')`);
  await query(`insert into pr_outcomes (repo, number, merged_at) values ('o/r', 7, '2026-11-25T12:00:00Z')`);
  await query(`insert into limit_snapshots values ('acc1','ann','pc1','seven_day',30,'2026-11-27T10:00:00Z','2026-11-25T10:00:00Z'),('acc1','ann','pc1','seven_day',40,'2026-11-27T10:00:00Z','2026-11-25T12:00:00Z')`);
});

describe("loadSpendTrends", () => {
  it("builds eight weeks with usage, merged PRs and the latest weekly limit reading", async () => {
    const t = await loadSpendTrends("all", null, now);
    expect(t.weeks).toHaveLength(8);
    const cur = t.weeks[7], prev = t.weeks[6];
    expect(cur).toMatchObject({ week: "2026-11-23", calls: 2, cost_usd: 5, merged: 1, limit_pct: 40 });
    expect(cur.opus_share).toBeCloseTo(0.8);
    expect(cur.limit_per_pr).toBe(40);
    expect(prev).toMatchObject({ week: "2026-11-16", cost_usd: 2 });
    expect(t.active_weeks).toBe(2);
  });
  it("an account spec narrows the usage", async () => {
    const t = await loadSpendTrends("acc2", null, now);
    expect(t.weeks[7].cost_usd).toBe(0);
    expect(t.weeks[6].cost_usd).toBe(2);
  });
});
