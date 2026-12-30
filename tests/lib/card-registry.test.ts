import { beforeEach, describe, expect, it } from "vitest";
import { ensureSeeded, resetSeed, sha256Hex } from "@/lib/auth";
import { cardKey } from "@/lib/card-cache";
import { warmHotCards } from "@/lib/card-warm";
import "@/lib/card-registry";
import { statsCounts, registry } from "@/lib/card-registry";
import { query } from "@/lib/db";
import { freshDb, msg, session } from "./helpers-seed";

beforeEach(async () => {
  process.env.TRACKER_KEYS = `mehdi:${sha256Hex("k")}`;
  resetSeed();
  await freshDb();
  await ensureSeeded();
});

describe("card registry", () => {
  it("one warm run refreshes every stale hot card of a known person and skips an unknown route", async () => {
    const stale = (route: string, input: string) => query("insert into card_cache (key, route, person, input, body, computed_at, read_at) values ($1,$2,'mehdi',$3,'{}', now() - interval '10 days', now())", [cardKey(route, "mehdi", input), route, input]);
    await stale("tier-outcomes", ""); await stale("spend-trends", ""); await stale("power", "tz=UTC"); await stale("nope", "");
    expect(await warmHotCards()).toBe(3);
    const rows = await query<{ route: string; body: string }>("select route, body from card_cache where route in ('tier-outcomes','spend-trends','power')");
    expect(rows.every((r) => r.body !== "{}")).toBe(true);
    expect(Object.keys(registry)).toContain("dashboard");
  });
  it("statsCounts counts per pc and project, limited to the viewer's accounts", async () => {
    await query("insert into pcs (pc, person) values ('pc1','ann')");
    await session("s1");
    await msg({ id: "1", sid: "s1", ts: "2026-11-10T10:00:00Z", account: "a".repeat(32), project: "p", cost: 1.234 });
    await msg({ id: "2", sid: "s1", ts: "2026-11-10T11:00:00Z", account: "b".repeat(32), project: "p" });
    const all = await statsCounts(null);
    expect(all.perPc).toEqual([{ pc: "pc1", project: "p", messages: 2, sessions: 1, cost_usd: 2.23 }]);
    expect(all.totals).toEqual({ messages: 2, sessions: 1, turns: 0, pcs: 1 });
    const own = await statsCounts({ id: "ann", mode: "own", accounts: ["a".repeat(32)], unknown: {} });
    expect(own.perPc[0].messages).toBe(1);
    expect(own.totals.pcs).toBe(1);
  });
});
