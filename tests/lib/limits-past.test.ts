import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { ensureSchema, query, setTestDb } from "@/lib/db";
import { limitHistory, limitWindows, limitsData, pastWindowDetail, weekResets } from "@/lib/limits";
import type { Viewer } from "@/lib/scope";

const now = new Date("2026-11-26T12:00:00Z");
const own: Viewer = { id: "ann", mode: "own", accounts: ["acc1"], unknown: { bob: 1 } };

beforeEach(async () => {
  const db = new PGlite();
  setTestDb(db);
  await ensureSchema(db);
  await query(`insert into limit_snapshots (account, person, pc, window_name, used_pct, resets_at, captured_at) values
    ('acc1','ann','pc1','seven_day',40,'2026-11-23T10:00:00Z','2026-11-20T10:00:00Z'),
    ('acc1','ann','pc1','seven_day',70,'2026-11-23T10:00:00Z','2026-11-22T10:00:00Z'),
    ('acc1','bob','pc2','seven_day',20,'2026-11-30T10:00:00Z','2026-11-26T11:00:00Z')`);
  await query(`insert into limit_resets (account, at, source) values ('acc1','2026-11-21T09:00:00Z','early'),('acc1','2026-11-10T09:00:00Z','scheduled')`);
  await query(`insert into messages (pc, message_id, person, session_id, account, ts, model, model_tier, cost_usd) values
    ('pc1','m1','ann','s1','acc1','2026-11-22T00:00:00Z','x','opus',3),('pc2','m2','bob','s2','acc1','2026-11-22T01:00:00Z','x','sonnet',2)`);
});

describe("past windows", () => {
  it("history groups the reports of one window, newest report and peak", async () => {
    const h = await limitHistory("acc1", "seven_day", "2026-11-01T00:00:00Z", "2026-12-31T00:00:00Z", now);
    // the early reset on 11-21 splits the report taken before it from the one after
    expect(h).toHaveLength(2);
    expect(h[0]).toMatchObject({ usedPct: 70, peak: 70, start: "2026-11-21T09:00:00.000Z" });
  });
  it("past detail takes the newest report near the end, null when none", async () => {
    const d = await pastWindowDetail("acc1", "seven_day", "2026-11-23T10:00:00Z", null, now);
    expect(d).toMatchObject({ status: "ended", pct: 70 });
    expect(await pastWindowDetail("acc1", "seven_day", "2026-10-01T00:00:00Z", null, now)).toBeNull();
  });
  it("week resets lists only early and manual ones", async () => {
    expect(await weekResets("acc1", "2026-11-01T00:00:00Z", "2026-11-30T00:00:00Z")).toEqual(["2026-11-21T09:00:00.000Z"]);
  });
  it("own mode masks other people and pcs in window spend", async () => {
    const d = await pastWindowDetail("acc1", "seven_day", "2026-11-23T10:00:00Z", own, now);
    const names = d!.people.map((p) => p.person);
    expect(names).not.toContain("bob");
    expect(JSON.stringify(d)).not.toContain("pc2");
    const lim = await limitsData("acc1", now, own);
    expect(JSON.stringify(lim)).not.toContain("bob");
  });
  it("a scoped viewer's merged PRs match their router events by url suffix", async () => {
    await query(`insert into pr_outcomes (repo, number, merged_at) values ('o/r',12,'2026-11-22T05:00:00Z'),('o/r',13,'2026-11-22T06:00:00Z')`);
    await query(`insert into router_events (pc, session_id, kind, person, ts, pr_url) values ('pc1','s1','pr','ann','2026-11-22T04:00:00Z','https://github.com/o/r/pull/12')`);
    const w = await limitWindows("acc1", now, own);
    const all = await limitWindows("acc1", now, null);
    const sum = (x: typeof w) => x.windows.reduce((a, b) => a + (b.merged ?? 0), 0);
    expect(sum(all)).toBeGreaterThanOrEqual(sum(w));
    expect(sum(w)).toBe(1);
  });
});
