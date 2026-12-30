// The npm package's mode: the built-in database left on globalThis, and no sign-in on the owner's own PC.
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";
import { authFromRequest, localOwner, resetAuthCaches, sha256Hex } from "../src/lib/auth";
import { dbConfigured, query, withTx } from "../src/lib/db";
import { skipsSignIn } from "../src/lib/local";
import { POST as login } from "../src/app/api/login/route";
import { GET as listPeople, POST as addPerson } from "../src/app/api/people/route";
import { DELETE as revokePerson, PATCH as editPerson } from "../src/app/api/people/[id]/route";

const g = globalThis as { __cttLocalDb?: unknown };
let db: PGlite;
beforeAll(async () => { db = new PGlite(); await db.waitReady; g.__cttLocalDb = db; });
afterAll(async () => { delete g.__cttLocalDb; await db.close(); });
beforeEach(() => { vi.stubEnv("CTT_SOLO", "1"); vi.stubEnv("TRACKER_KEYS", `bob:${sha256Hex("bobs-key")}`); resetAuthCaches(); });
afterEach(() => vi.unstubAllEnvs());

const ME = "127.0.0.1:47654";
const h = (o: Record<string, string>) => new Headers({ host: ME, ...o });

describe("skipping the sign-in", () => {
  it("only on this PC's own address", () => {
    for (const host of [ME, "localhost:47654", "localhost"]) expect(skipsSignIn(h({ host }), "GET", true), host).toBe(true);
    for (const host of ["evil.test:47654", "pc.tail1.ts.net", "127.0.0.1.evil.test", "localhost.evil.test", "192.168.1.5:47654", ""]) expect(skipsSignIn(h({ host }), "GET", false), host).toBe(false);
  });
  it("never for a visitor a proxy brings in, whatever Host they send", () => {
    for (const from of ["100.64.0.7", "127.0.0.1, 100.64.0.7", "100.64.0.7, 127.0.0.1", "fd7a::1", ""]) for (const strict of [true, false]) expect(skipsSignIn(h({ "x-forwarded-for": from }), "GET", strict), from).toBe(false);
    for (const from of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(skipsSignIn(h({ "x-forwarded-for": from }), "GET", true), from).toBe(true);
  });
  it("API routes refuse other sites, other localhost apps and writes without an Origin", () => {
    expect(skipsSignIn(h({ origin: `http://${ME}` }), "POST", true)).toBe(true);
    for (const origin of ["https://evil.test", "http://127.0.0.1:3000", "http://localhost:47654", "null"]) expect(skipsSignIn(h({ origin }), "POST", true), origin).toBe(false);
    expect(skipsSignIn(h({}), "POST", true)).toBe(false);
    expect(skipsSignIn(h({ "sec-fetch-site": "same-site" }), "GET", true)).toBe(false);
    expect(skipsSignIn(h({ "sec-fetch-site": "cross-site" }), "GET", true)).toBe(false);
    expect(skipsSignIn(h({ "sec-fetch-site": "same-origin" }), "GET", true)).toBe(true);
  });
  it("never once other PCs send here, or on the hosted site", async () => {
    vi.stubEnv("CTT_SOLO", "");
    expect(skipsSignIn(h({}), "GET", false)).toBe(false);
    expect(await localOwner(h({}))).toBeNull();
  });
  it("signs in the owner as admin; a key still works from elsewhere", async () => {
    expect(await authFromRequest(new Request(`http://${ME}/api/stats`, { headers: h({}) }))).toMatchObject({ id: "bob", name: "Bob", role: "admin" });
    const away = (key: string) => new Request("http://x/", { headers: { host: "pc.ts.net", authorization: `Bearer ${key}` } });
    expect(await authFromRequest(away("bobs-key"))).toMatchObject({ id: "bob" });
    expect(await authFromRequest(away("wrong"))).toBeNull();
  });
});

describe("other pages", () => {
  it("cannot show the npm package in a frame; the hosted site sends what it always sent", async () => {
    expect(await nextConfig.headers?.()).toEqual([]);
    vi.stubEnv("CTT_STANDALONE", "1");
    expect(await nextConfig.headers?.()).toEqual([{ source: "/:path*", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] }]);
  });
});

describe("the key cookie", () => {
  const cookie = async (proto?: string) => {
    const res = await login(new Request("http://localhost/api/login", { method: "POST", headers: proto ? { "x-forwarded-proto": proto } : {}, body: new URLSearchParams({ key: "bobs-key" }) }));
    return res.headers.get("set-cookie") ?? "";
  };
  it("is Secure at the shared https address, not at http://127.0.0.1", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CTT_LOCAL", "1");
    for (const proto of ["https", "https,http"]) expect(await cookie(proto), proto).toMatch(/^ctt_key=bobs-key;.*; Secure/);
    for (const proto of ["http", undefined]) expect(await cookie(proto), proto).toMatch(/^ctt_key=bobs-key;(?!.*Secure)/);
  });
  it("is always Secure on the hosted site", async () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const proto of ["https", "http", undefined]) expect(await cookie(proto), proto).toContain("; Secure");
  });
});

describe("people", () => {
  it("stay one owner: no program on this PC can add a key, take the owner's or end it", async () => {
    vi.stubEnv("CTT_LOCAL", "1");
    const req = (method: string, body?: unknown) => new Request(`http://${ME}/api/people`, { method, headers: h({ origin: `http://${ME}` }), body: body ? JSON.stringify(body) : undefined });
    const bob = { params: Promise.resolve({ id: "bob" }) };
    const answers = [await addPerson(req("POST", { name: "Eve", role: "admin", scope: "all" })), await editPerson(req("PATCH", { regenerateKey: true }), bob), await revokePerson(req("DELETE"), bob)];
    expect(answers.map((r) => r.status)).toEqual([403, 403, 403]);
    expect((await answers[0].json()).error).toContain("one owner");
    expect((await (await listPeople(req("GET"))).json()).people).toMatchObject([{ id: "bob", revoked_at: null }]);
    expect(await authFromRequest(new Request("http://x/", { headers: { authorization: "Bearer bobs-key" } }))).toMatchObject({ id: "bob" });
  });
});

describe("the built-in database", () => {
  it("creates its tables on first use", async () => {
    expect(dbConfigured()).toBe(true);
    expect(await query("select count(*)::int as n from messages")).toEqual([{ n: 0 }]);
  });
  it("a rolled-back transaction takes no other request's write with it", async () => {
    await query("create table t (who text)");
    let other: Promise<unknown> = Promise.resolve();
    await expect(withTx(async (q) => {
      await q("insert into t values ('mine')");
      other = query("insert into t values ('theirs')");
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("stop");
    })).rejects.toThrow("stop");
    await other;
    expect(await query("select who from t")).toEqual([{ who: "theirs" }]);
  });
});
