import { beforeEach, describe, expect, it } from "vitest";
import { query } from "@/lib/db";
import { loadMechanicalSpend } from "@/lib/mechanical";
import { loadTierOutcomes, outcomesSql } from "@/lib/tier-outcomes";
import { freshDb, msg } from "./helpers-seed";

beforeEach(async () => { await freshDb(); });

describe("loadMechanicalSpend", () => {
  beforeEach(async () => {
    await msg({ id: "1", sid: "s1", ts: "2026-11-10T10:00:00Z", cost: 10, category: "tests", input: 1_000_000 });
    await msg({ id: "2", sid: "s1", ts: "2026-11-10T11:00:00Z", model: "claude-haiku-5-5", cost: 0.5, category: "tests" });
    await msg({ id: "3", sid: "s2/a1", ts: "2026-11-10T12:00:00Z", model: "claude-sonnet-5-5", cost: 3, category: "lookup" });
    await msg({ id: "4", sid: "s1", ts: "2026-11-10T13:00:00Z", cost: 5, category: "feature" });
    await msg({ id: "5", sid: "s1", ts: "2026-11-09T13:00:00Z", cost: 4, category: "tests" });
    await msg({ id: "6", sid: "s9", ts: "2026-11-10T13:00:00Z", cost: 99, category: "tests", account: "acc2" });
  });
  it("prices only the mechanical categories, compares with the day before and folds subagents into their session", async () => {
    const r = await loadMechanicalSpend({ from: "2026-11-10", to: "2026-11-10", tz: "UTC" }, "acc1", null);
    expect(r.totals).toMatchObject({ opus_usd: 10, sonnet_usd: 3, haiku_usd: 0.5 });
    expect(r.totals.saved_if_haiku_usd).toBeGreaterThan(0);
    expect(r.previous).toMatchObject({ opus_usd: 4, sonnet_usd: 0 });
    expect(r.roles.map((x) => `${x.role}/${x.tier}`)).toEqual(["main/opus", "main/haiku", "subagent/sonnet"]);
    expect(r.haiku.current).toMatchObject({ haiku_usd: 0.5, total_usd: 18.5, helper_jobs: 1 });
    expect(r.hourly).toHaveLength(3);
    expect(r.sessions.map((s) => [s.session_id, s.cost_usd])).toEqual([["s1", 10.5], ["s2", 3]]);
  });
  it("hourly rows are left out for a range over two days", async () => {
    expect((await loadMechanicalSpend({ from: "2026-11-08", to: "2026-11-10", tz: "UTC" }, "acc1", null)).hourly).toBeNull();
  });
});

describe("loadTierOutcomes", () => {
  const ev = (kind: string, sid: string, ts: string, o: Record<string, unknown>) => query(
    `insert into router_events (pc, session_id, ts, kind, person, account, turn, model, job_id, child_session, state, end_state, tool_calls, esc_rule, esc_to)
     values ('pc1',$1,$2,$3,'ann','acc1',$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [sid, ts, kind, o.turn ?? 1, o.model ?? null, o.job ?? null, o.child ?? null, o.state ?? null, o.end ?? null, o.tools ?? null, o.rule ?? null, o.to ?? null]);
  beforeEach(async () => {
    await ev("worker", "sa", "2026-11-25T00:00:00Z", { job: "j1", model: "claude-haiku-5-5", child: "sx" });
    await ev("outcome", "sa", "2026-11-25T01:00:00Z", { job: "j1", end: "done", tools: 10 });
    await ev("worker", "sa", "2026-11-25T02:00:00Z", { job: "j2", model: "claude-sonnet-5-5", turn: 2 });
    await ev("outcome", "sa", "2026-11-25T03:00:00Z", { job: "j2", state: "failed" });
    await ev("escalation", "sa", "2026-11-25T04:00:00Z", { job: "j2", turn: 2, rule: "r1", to: "claude-opus-5-5" });
    await ev("agent", "sb", "2026-11-25T05:00:00Z", { job: "j3", model: "claude-opus-5-5" });
    await ev("worker", "sc", "2026-11-25T06:00:00Z", { job: "j4", model: "gpt-x" });
    await msg({ id: "x1", sid: "sx", ts: "2026-11-25T00:30:00Z", cost: 0.5 });
  });
  it("matches jobs to outcomes, escalations and the cost of their session", async () => {
    const o = await loadTierOutcomes("acc1", null, new Date("2026-11-26T12:00:00Z"));
    const t = Object.fromEntries(o.this_week.tiers.map((x) => [x.tier, x]));
    expect(t.haiku).toMatchObject({ jobs: 1, success_rate: 100, costed_jobs: 1, cost_usd: 0.5, avg_tool_calls: 10, escalated: 0 });
    expect(t.sonnet).toMatchObject({ jobs: 1, escalated: 1, escalation_rate: 100, opus_share: 100, success_rate: 0, cost_usd: null });
    expect(t.opus).toMatchObject({ jobs: 1, success_rate: null });
    expect(o.this_week.top_rules).toEqual([{ rule: "r1", count: 1 }]);
    expect(o.last_week.tiers.every((x) => x.jobs === 0)).toBe(true);
  });
  it("plans an index or sequence scan on the seeded rows (EXPLAIN runs)", async () => {
    const rows = await query<Record<string, string>>(`explain ${outcomesSql("true", "")}`, ["2026-11-19T00:00:00Z", "2026-11-26T00:00:00Z"]);
    expect(rows.length).toBeGreaterThan(3);
  });
});
