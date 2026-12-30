// DB-backed read loaders on PGlite with seeded rows: stats, sessions, chat paging, pcs, limit windows, accounts, viewer, api-cache, gate.
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureSchema, query, setTestDb } from "../../src/lib/db";
import { loadBreakdowns, loadChatPage, loadPcs, loadSessionDetail, loadSessions, loadTotals } from "../../src/lib/stats";
import { freshWeekly, limitWindows, limitsData, listResets, weeklyStart } from "../../src/lib/limits";
import { listAccounts, resolveAccountParam } from "../../src/lib/accounts";
import { viewerOf } from "../../src/lib/viewer";
import { cachedJson } from "../../src/lib/api-cache";
import { inHeavy, runHeavy } from "../../src/lib/gate";

let db: PGlite;
beforeEach(async () => { db = new PGlite(); await ensureSchema(db); setTestDb(db); await seed(); });
afterEach(() => setTestDb(null));

const F = { from: "2026-11-01T00:00:00Z", to: "2026-11-30T00:00:00Z" };
const msg = (pc: string, id: string, person: string, sid: string, ts: string, o: { cost?: number; model?: string; tier?: string; project?: string; account?: string | null; category?: string } = {}) =>
  query(
    `insert into messages (pc, message_id, person, session_id, ts, model, model_tier, project, category, account, input_tokens, output_tokens, cost_usd)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,10,5,$11)`,
    [pc, id, person, sid, ts, o.model ?? "claude-opus-4", o.tier ?? "opus", o.project ?? "proj-a", o.category ?? "build", o.account === undefined ? "acc1" : o.account, o.cost ?? 1]);

async function seed() {
  await query("insert into pcs (pc, person) values ('pc1','ann'), ('pc2','bob'), ('ci:x','ann')");
  await query("insert into accounts (account, email) values ('acc1','a@x.io')");
  await msg("pc1", "m1", "ann", "s1", "2026-11-05T10:00:00Z", { cost: 3 });
  await msg("pc1", "m2", "ann", "s1", "2026-11-05T10:05:00Z", { cost: 1, model: "claude-sonnet-4", tier: "sonnet", project: "proj-b" });
  await msg("pc1", "m3", "ann", "s1/sub", "2026-11-05T10:06:00Z", { cost: 2, category: "review" });
  await msg("pc2", "m4", "bob", "s2", "2026-11-06T09:00:00Z", { cost: 5, account: null });
  await query("insert into chat_turns (pc, session_id, turn, person, ts, items, chars) select 'pc1', 's1', g, 'ann', now(), '[]'::jsonb, 1 from generate_series(1,5) g");
}

describe("stats loaders", () => {
  it("totals and breakdowns aggregate in SQL", async () => {
    const t = await loadTotals(F);
    expect(t.cost).toBeCloseTo(11);
    expect(t.messages).toBe(4);
    const b = await loadBreakdowns(F);
    expect(b.model.map((r) => r.key).sort()).toEqual(["claude-opus-4", "claude-sonnet-4"]);
    expect(b.pc.find((r) => r.key === "pc2")?.cost).toBeCloseTo(5);
    expect(b.account.map((r) => r.key)).toContain("acc1");
  });
  it("session list rolls subagents into their root and detail finds them", async () => {
    const top = await loadSessions(F, "top");
    expect(top.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(top[0].cost).toBeCloseTo(6);
    expect(top[0].subagents).toBe(1);
    const d = await loadSessionDetail("s1", {});
    expect(d?.cost).toBeCloseTo(6);
    expect(d?.byModel.length).toBe(3); // opus, opus helper, sonnet
    expect(await loadSessionDetail("nope", {})).toBeNull();
  });
  it("chat pages use limit+1 and only the owner reads", async () => {
    const p = await loadChatPage("s1", "ann", 0, 3);
    expect(p?.turns.map((t) => t.turn)).toEqual([1, 2, 3]);
    expect(p?.next).toBe(3);
    expect((await loadChatPage("s1", "ann", 3, 3))?.next).toBeNull();
    expect(await loadChatPage("s1", "bob", -1, 3)).toBeNull();
  });
  it("pcs skip ci: computers", async () => {
    expect((await loadPcs(null, null)).map((p) => p.pc).sort()).toEqual(["pc1", "pc2"]);
  });
});

describe("limit read side", () => {
  const NOW = new Date("2026-11-09T12:00:00Z");
  const snap = (pct: number, cap: string) => query(
    "insert into limit_snapshots (account, person, pc, window_name, used_pct, resets_at, captured_at) values ('acc1','ann','pc1','seven_day',$1,'2026-11-12T00:00:00Z',$2)", [pct, cap]);
  it("weekly start is clipped by an early reset; windows list resets and the bank", async () => {
    await snap(10, "2026-11-08T00:00:00Z");
    await snap(40, "2026-11-09T11:00:00Z");
    await query("insert into limit_resets (account, at, source) values ('acc1','2026-11-07T00:00:00Z','early')");
    await query("insert into limit_banks (account, available) values ('acc1', 2)");
    expect((await freshWeekly("acc1", NOW))?.used_pct).toBe(40);
    expect(await weeklyStart("acc1", "2026-11-12T00:00:00Z", "2026-11-09T11:00:00Z")).toBe("2026-11-07T00:00:00.000Z");
    expect((await listResets("acc1", NOW)).length).toBe(1);
    const w = await limitWindows("acc1", NOW);
    expect(w.banked).toBe(2);
    expect(w.windows[0].live).toBe(true);
    expect(w.current?.pct).toBe(40);
    const d = await limitsData("acc1", NOW);
    expect(d.find((x) => x.name === "seven_day")?.status).toBe("live");
  });
  it("no readings gives an empty answer", async () => {
    expect((await limitWindows("none", NOW)).windows).toEqual([]);
  });
});

describe("accounts, viewer, cache, gate", () => {
  it("lists accounts with an unknown entry and resolves the param", async () => {
    const l = await listAccounts(null);
    expect(l.map((a) => a.account)).toEqual(expect.arrayContaining(["acc1", "unknown"]));
    expect(await resolveAccountParam("acc1", null)).toBe("acc1");
  });
  it("own-mode viewers number other people", async () => {
    const v = await viewerOf({ id: "ann", scope: "own" });
    expect(v?.mode).toBe("own");
    expect(v?.accounts).toContain("acc1");
    expect(await viewerOf({ id: "ann", scope: "all" })).toBeNull();
  });
  it("etag gives 304 on a match", async () => {
    const first = cachedJson({ a: 1 }, { etag: true });
    const again = cachedJson({ a: 1 }, { etag: true, req: new Request("http://x", { headers: { "if-none-match": first.headers.get("etag")! } }) });
    expect(again.status).toBe(304);
  });
  it("heavy gate runs at most two at once and marks the context", async () => {
    let live = 0, peak = 0;
    const job = () => runHeavy(async () => { live++; peak = Math.max(peak, live); expect(inHeavy()).toBe(true); await new Promise((r) => setTimeout(r, 10)); live--; });
    await Promise.all([job(), job(), job(), job()]);
    expect(peak).toBe(2);
    expect(inHeavy()).toBe(false);
  });
});
