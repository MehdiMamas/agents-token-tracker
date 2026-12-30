import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authForKey, keyTable, resetAuthCaches, sha256Hex } from "../src/lib/auth";
import { ensureSchema, setTestDb } from "../src/lib/db";
import { counts, int, optInt, str } from "../src/lib/validate";

const KEY = "dummy-key-for-tests";

describe("keyTable", () => {
  it("parses like the old app, including an entry without a colon", () => {
    const h = sha256Hex(KEY);
    expect(keyTable(`ci:${h.toUpperCase()}, nocolon`)).toEqual([["ci", h], ["nocolo", "nocolon"]]);
  });
});

describe("authForKey", () => {
  let db: PGlite;
  beforeEach(async () => {
    process.env.DATABASE_URL = "postgres://dummy";
    process.env.TRACKER_KEYS = `mehdi:${sha256Hex(KEY)}`;
    db = new PGlite();
    await ensureSchema(db);
    setTestDb(db);
    resetAuthCaches();
  });
  afterEach(() => {
    setTestDb(null);
    delete process.env.TRACKER_KEYS;
    delete process.env.DATABASE_URL;
  });

  it("seeds an empty table from TRACKER_KEYS and signs the key in", async () => {
    expect(await authForKey(KEY)).toMatchObject({ id: "mehdi", role: "admin" });
    expect(await authForKey("wrong")).toBeNull();
    expect(await authForKey("")).toBeNull();
  });

  it("a revoked row beats the env key", async () => {
    await authForKey(KEY);
    await db.query("update people set revoked_at = now()");
    resetAuthCaches();
    expect(await authForKey(KEY)).toBeNull();
  });
});

describe("authForKey while the database cannot be reached", () => {
  let db: PGlite, now = 0;
  const FRIEND = "dummy-key-friend";
  const down = () => setTestDb({ query: () => Promise.reject(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })) });
  const later = () => { now += 61_000; }; // past the key cache
  beforeEach(async () => {
    process.env.DATABASE_URL = "postgres://dummy";
    process.env.TRACKER_KEYS = `mehdi:${sha256Hex(KEY)},friend:${sha256Hex(FRIEND)}`;
    now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    db = new PGlite();
    await ensureSchema(db);
    setTestDb(db);
    resetAuthCaches();
    await authForKey(KEY); // fills the people table
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setTestDb(null);
    delete process.env.TRACKER_KEYS;
    delete process.env.DATABASE_URL;
  });

  it("a limited person keeps the limit, and the owner stays admin", async () => {
    await db.query("update people set scope = 'own' where id = 'friend'");
    expect(await authForKey(FRIEND)).toMatchObject({ id: "friend", scope: "own" });
    down();
    later();
    expect(await authForKey(FRIEND)).toMatchObject({ id: "friend", scope: "own" });
    expect(await authForKey(KEY)).toMatchObject({ id: "mehdi", role: "admin", scope: "all" });
  });
  it("a revoked person stays out, during and after", async () => {
    await db.query("update people set revoked_at = now() where id = 'friend'");
    expect(await authForKey(FRIEND)).toBeNull();
    down();
    later();
    expect(await authForKey(FRIEND)).toBeNull();
    setTestDb(db);
    expect(await authForKey(FRIEND)).toBeNull();
  });
  it("a key not seen before gets the least rights, and its own the moment the database is back", async () => {
    resetAuthCaches();
    down();
    for (const k of [KEY, FRIEND]) expect(await authForKey(k)).toMatchObject({ role: "member", scope: "own" });
    expect(await authForKey("wrong")).toBeNull();
    setTestDb(db);
    expect(await authForKey(KEY)).toMatchObject({ role: "admin", scope: "all" });
    await db.query("update people set revoked_at = now() where id = 'friend'");
    expect(await authForKey(FRIEND)).toBeNull();
  });
});

describe("validate", () => {
  it("clamps like the plugin contract", () => {
    expect(str("x".repeat(500))).toHaveLength(200);
    expect(str("")).toBeNull();
    expect(int(-3)).toBe(0);
    expect(int(4.9)).toBe(4);
    expect(optInt(undefined)).toBeNull();
    expect(optInt(1e9)).toBe(100_000);
    expect(counts({ a: 2, b: 0 })).toEqual({ a: 2 });
  });
});
