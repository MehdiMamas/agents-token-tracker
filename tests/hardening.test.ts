// Review fixes on PR 343: open redirect after login, body cap, bank-neutral reset rebuild.
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { ensureSchema, setTestDb } from "../src/lib/db";
import { backfillResets, getBank, recentResets, setBank } from "../src/lib/limits";
import { MAX_BODY_BYTES, readJson, safeNext } from "../src/lib/route";
import { query } from "../src/lib/db";

describe("safeNext", () => {
  const site = "https://app.example", req = new Request(`${site}/api/login`, { method: "POST" });
  it.each([["/\\evil.com"], ["//evil.com"], ["https://evil.com"], ["evil.com"], ["javascript:alert(1)"], [""]])("%s goes to the front page", (n) => expect(safeNext(req, n)).toBe(`${site}/`));
  it.each([["/.//evil.com"], ["/x/..//evil.com"], ["/.\\/evil.com"]])("%s stays on this site", (n) => expect(safeNext(req, n)).toBe(`${site}//evil.com`));
  it("keeps path, query and hash", () => expect(safeNext(req, "/spend?range=7d#x")).toBe(`${site}/spend?range=7d#x`));
  it("uses the address the person opened, also through two proxies", () => {
    const via = (h: Record<string, string>) => safeNext(new Request("http://localhost:47654/api/login", { headers: h }), "/spend");
    expect(via({ host: "127.0.0.1:47654", "x-forwarded-host": "127.0.0.1:47654", "x-forwarded-proto": "http" })).toBe("http://127.0.0.1:47654/spend");
    expect(via({ host: "localhost:47654", "x-forwarded-host": "pc.example, inner", "x-forwarded-proto": "https, http" })).toBe("https://pc.example/spend");
  });
});

describe("readJson cap", () => {
  const post = (body: string, h: Record<string, string> = {}) => new Request("http://x/", { method: "POST", body, headers: h });
  it("parses a normal body", async () => expect(await readJson(post('{"a":1}'))).toEqual({ body: { a: 1 } }));
  it("413 on a big content-length", async () => {
    const r = await readJson(post("{}", { "content-length": String(MAX_BODY_BYTES + 1) }));
    expect("response" in r && r.response.status).toBe(413);
  });
  it("413 on big bytes with no content-length", async () => {
    const r = await readJson(post(JSON.stringify({ a: "x".repeat(MAX_BODY_BYTES) })));
    expect("response" in r && r.response.status).toBe(413);
  });
  it("accepts the plugin's largest chunk", async () => expect("body" in (await readJson(post(JSON.stringify({ a: "x".repeat(3_500_000) }))))).toBe(true));
});

describe("rebuild is bank-neutral", () => {
  const A = "acct";
  const s = (pct: number, cap: string) => query(`insert into limit_snapshots (account, person, pc, window_name, used_pct, resets_at, captured_at) values ($1,'p','x','seven_day',$2,'2026-11-10T00:00:00Z',$3)`, [A, pct, cap]);
  it("an early reset that took one keeps it after a rebuild", async () => {
    const db = new PGlite(); await ensureSchema(db); setTestDb(db);
    try {
      await s(60, "2026-11-09T00:00:00Z"); await s(2, "2026-11-09T01:00:00Z");
      await setBank(A, 3, "t");
      await backfillResets(A);
      await query("update limit_resets set took_bank = true where account = $1", [A]);
      await setBank(A, 2, "t");
      await backfillResets(A, true);
      expect(await getBank(A)).toBe(2);
      expect((await recentResets(A, new Date("2026-11-09T12:00:00Z"))).map((r) => r.tookBank)).toEqual([true]);
      await query("delete from limit_snapshots");
      await backfillResets(A, true);
      expect(await getBank(A)).toBe(3);
    } finally { setTestDb(null); }
  });
});
