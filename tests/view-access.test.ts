import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { POST as dashboard } from "@/app/api/dashboard/route";
import { POST as exportSessions } from "@/app/api/session-export/route";
import { POST as search } from "@/app/api/session-search/route";
import { POST as login } from "@/app/api/login/route";
import { POST as logout } from "@/app/api/logout/route";
import { GET as detail } from "@/app/api/session/[id]/route";
import { GET as status, POST as create, DELETE as revoke } from "@/app/api/view-key/route";
import { GET as who } from "@/app/api/whoami/route";
import { GET as open } from "@/app/auth/open/route";
import { COOKIE, authForKey, ensureSeeded, resetAuthCaches, sha256Hex } from "@/lib/auth";
import { DbUnavailable, query, setTestDb } from "@/lib/db";
import { addPerson, editPerson, newKey, regenerateKey, revokePerson } from "@/lib/people";
import { clearTtlCaches } from "@/lib/ttl-cache";
import { VIEW_RULES, canViewApi } from "@/lib/view-rules";
import { proxy } from "@/proxy";
import { freshDb, msg, session } from "./lib/helpers-seed";

const owner = newKey(), member = newKey();
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const address = (route: string) => new URL("/api/" + route, "https://tracker.invalid");
const request = (route: string, method: string, headers: Record<string, string>) =>
  new Request(address(route), { method, headers });
const manage = (method: string, key = owner) => request("view-key", method, { ...bearer(key), "x-ctt-action": "view-key" });
const identity = (headers: Record<string, string>) => who(request("whoami", "GET", headers));
const signIn = (key: string) => login(new Request(address("login"), { method: "POST", body: new URLSearchParams({ key }) }));
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const issue = async (key = owner) => {
  const res = await create(manage("POST", key));
  expect(res.status).toBe(201);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return (await res.json()).key as string;
};

let db: Awaited<ReturnType<typeof freshDb>>;
beforeAll(async () => {
  db = await freshDb();
  vi.stubGlobal("__cttLocalDb", db);
  vi.stubEnv("TRACKER_KEYS", `owner:${sha256Hex(owner)},member:${sha256Hex(member)}`);
});
beforeEach(async () => {
  clearTtlCaches();
  resetAuthCaches();
  await query("truncate view_keys cascade");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetAuthCaches();
  setTestDb(null);
  await db.close();
});

it("requires an explicit rule for every exported API method and checks every denial at the handler too", async () => {
  const key = await issue(), cookie = cookieOf(await signIn(key));
  const root = join(process.cwd(), "src/app/api");
  const methods: Record<string, string[]> = {};
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!/(^|[/\\])route\.[jt]sx?$/.test(file)) continue;
    const route = file.replaceAll("\\", "/").replace(/\/route\.[jt]sx?$/, "");
    const handlers = await import(/* @vite-ignore */ pathToFileURL(join(root, file)).href);
    methods[route] = Object.keys(handlers).filter((m) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(m)).sort();
    for (const method of methods[route]) {
      const path = route.replace("[id]", "sample");
      const allowed = VIEW_RULES[route]?.[method] === true;
      expect(canViewApi(method, "/api/" + path), path).toBe(allowed);
      for (const headers of [bearer(key), { cookie }]) {
        const req = request(path, method, headers);
        expect((await proxy(new NextRequest(req))).status, method + " " + path).toBe(allowed ? 200 : 403);
        if (!allowed) {
          const response = await handlers[method](req, { params: Promise.resolve({ id: "sample" }) });
          expect(response.status, method + " " + path).toBe(403);
        }
      }
    }
  }
  expect(methods).toEqual(Object.fromEntries(Object.entries(VIEW_RULES).map(([r, m]) => [r, Object.keys(m).sort()])));
  for (const path of ["/api/backup", "/api/export", "/api/unknown", "/api/session/s1/chat", "/auth/open", "/install", "/people"]) {
    const req = new NextRequest(new URL(path, address("")), { headers: { cookie } });
    expect((await proxy(req)).status, path).toBe(403);
  }
  expect((await open(new Request(new URL("/auth/open", address("")), { headers: { cookie } }))).status).toBe(403);
  expect(canViewApi("PATCH", "/api/dashboard")).toBe(false);
});

it("shows the key once to the owner, hashes both credentials, and revokes all sessions immediately", async () => {
  expect((await create(manage("POST", member))).status).toBe(403);
  expect((await create(request("view-key", "POST", bearer(owner)))).status).toBe(403);
  expect((await status(manage("HEAD"))).status).toBe(200);
  expect(await (await status(manage("GET"))).json()).toEqual({ active: false });
  const key = await issue();
  expect((await create(manage("POST"))).status).toBe(409);
  expect(await (await status(manage("GET"))).json()).toEqual({ active: true });
  const res = await signIn(key);
  expect(res.headers.get("location")).toBe("/");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("set-cookie")).toContain("HttpOnly");
  expect(JSON.stringify([...res.headers]).includes(key)).toBe(false);
  const cookie = cookieOf(res);
  const rows = await query<{ key_hash: string; session_hash: string }>("select * from view_keys join view_sessions using (key_hash)");
  expect(rows).toHaveLength(1);
  expect(rows[0].key_hash === sha256Hex(key)).toBe(true);
  expect(rows[0].session_hash === sha256Hex(cookie.slice(COOKIE.length + 1))).toBe(true);
  expect((await identity(bearer(key))).status).toBe(200);
  expect(await (await identity({ cookie })).json()).toMatchObject({ role: "member" });
  expect((await revoke(manage("DELETE", key))).status).toBe(403);
  expect((await revoke(manage("DELETE", member))).status).toBe(403);
  expect((await revoke(manage("DELETE"))).status).toBe(200);
  expect(await query("select 1 from view_sessions")).toHaveLength(0);
  expect((await identity(bearer(key))).status).toBe(401);
  expect((await identity({ cookie })).status).toBe(401);
  expect((await identity({ ...bearer(key), cookie: COOKIE + "=" + owner })).status).toBe(401);
  expect((await identity({ ...bearer(owner), cookie })).status).toBe(401);
  expect(await authForKey(owner)).toMatchObject({ role: "admin" });
  expect((await identity(bearer(member))).status).toBe(200);
  await issue();
  expect((await identity({ cookie })).status).toBe(401);
  expect((await identity(bearer(key))).status).toBe(401);
});

it("signs out one browser, expires another and never promotes a stale cookie to the local owner", async () => {
  const key = await issue();
  const first = cookieOf(await signIn(key)), second = cookieOf(await signIn(key));
  await logout(request("logout", "POST", { cookie: first }));
  expect((await identity({ cookie: first })).status).toBe(401);
  expect((await identity({ cookie: second })).status).toBe(200);
  await query("update view_sessions set expires_at = now() - interval '1 minute'");
  vi.stubEnv("CTT_SOLO", "1");
  try {
    const host = "localhost";
    expect((await identity({ host })).status).toBe(200);
    expect((await identity({ host, cookie: second })).status).toBe(401);
    expect((await identity({ host, ...bearer(key) })).status).toBe(200);
  } finally {
    vi.stubEnv("CTT_SOLO", "");
  }
});

it("refuses a cached viewer when the database cannot confirm access", async () => {
  const key = await issue(), cookie = cookieOf(await signIn(key));
  expect((await identity(bearer(key))).status).toBe(200);
  expect((await identity({ cookie })).status).toBe(200);
  setTestDb({ query: async () => { throw new DbUnavailable("offline"); } });
  try {
    expect((await identity(bearer(key))).status).toBe(401);
    expect((await identity({ cookie })).status).toBe(401);
  } finally { setTestDb(db); }
});

it("never serves prompts from the warmed owner's dashboard and respects a narrower scope", async () => {
  const account = "a".repeat(32), key = await issue();
  const demo = { id: "synthetic", sid: "s1", ts: "2026-11-02T12:00Z", person: "owner", account };
  await msg(demo);
  await msg({ ...demo, id: "another", pc: "other", sid: "s2", account: "b".repeat(32), person: "member" });
  await session("s1", { person: "owner", prompt: "Synthetic preview" });
  const read = (k: string) => dashboard(new Request(address("dashboard"), {
    method: "POST", headers: bearer(k), body: JSON.stringify({ account: "all", range: { from: "2026-11-02", to: "2026-11-02" }, tz: "UTC" }),
  }));
  expect(await (await read(owner)).text()).toContain("Synthetic preview");
  const result = await read(key);
  expect(result.headers.get("cache-control")).toBe("no-store");
  const body = await result.json();
  expect(body.totals.messages).toBe(2);
  expect(JSON.stringify(body)).not.toContain("Synthetic preview");
  const history = await search(new Request(address("session-search"), {
    method: "POST", headers: bearer(key), body: JSON.stringify({ account, range: { from: "2026-11-02", to: "2026-11-02" }, query: "", page: 0 }),
  }));
  expect(await history.json()).toMatchObject({ total: 1, rows: [{ session_id: "s1", pc: "pc1", own: false }] });
  const res = await detail(request("session/s1", "GET", bearer(key)), { params: Promise.resolve({ id: "s1" }) });
  expect(await res.json()).toMatchObject({ first_prompt: null, tokens: 150 });
  expect(await (await read(owner)).text()).toContain("Synthetic preview");
  await editPerson("owner", { scope: "own" });
  try {
    expect((await (await read(key)).json()).totals.messages).toBe(1);
  } finally { await editPerson("owner", { scope: "all" }); }
});

it("exports the complete filtered history only for the active owner", async () => {
  const account = "d".repeat(32), ts = "2026-11-10T15:20:00Z";
  const body = { account, range: { from: "2026-11-10", to: "2026-11-10" }, tz: "America/New_York",
    bucket: "2026-11-10T15:00:00Z", filters: { pc: ["Laptop"] }, query: "Atlas", page: 1 };
  const read = (key: string, action = true) => exportSessions(new Request(address("session-export"), {
    method: "POST", headers: { ...bearer(key), ...(action ? { "x-ctt-action": "session-export" } : {}) },
    body: JSON.stringify(body),
  }));
  const other = await addPerson("Other admin", "admin", "all");
  try {
    for (const key of [member, other.key, await issue()]) expect((await read(key)).status).toBe(403);
    expect((await read(owner, false)).status).toBe(403);
    await query(`insert into messages (pc, message_id, person, session_id, account, ts, project, model,
      input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, thinking_tokens, cost_usd)
      select 'Laptop', 'row' || i, 'owner', 'root' || i, $1, $2::timestamptz, 'Atlas', 'claude-sonnet-4-6',
        1, 2, 3, 4, 3, 0.25 from generate_series(1,52) i`, [account, ts]);
    const base = { account, ts, person: "owner", pc: "Laptop", project: "Atlas", cost: 0, model: "future", input: 7, output: 0 };
    await msg({ ...base, id: "extra", sid: "root1/child", project: "Secondary" });
    await msg({ ...base, id: "free", sid: "unpriced" });
    await msg({ ...base, id: "later", sid: "late", ts: "2026-11-10T16:00:00Z" });
    await msg({ ...base, id: "another-device", sid: "other", pc: "Desktop" });
    await msg({ ...base, id: "another-account", sid: "other", account: "e".repeat(32) });
    await msg({ ...base, id: "other-project", sid: "other", project: "Other" });
    await session("root1", { pc: "Laptop", person: "owner", prompt: "Synthetic private prompt" });
    const page = await search(new Request(address("session-search"), {
      method: "POST", headers: bearer(owner), body: JSON.stringify(body),
    }));
    const visible = await page.json();
    expect(visible).toMatchObject({ total: 53, tokens: 534, cost: 13, incomplete: true });
    expect(visible.rows).toHaveLength(3);
    const r = await read(owner);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/csv");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-disposition")).toContain("attachment");
    const csv = await r.text();
    expect(csv).not.toMatch(/Synthetic private prompt|secondary|other-project|owner/i);
    expect(csv).toContain("2026-11-10T15:20:00.000Z");
    const [, ...rows] = csv.trimEnd().split("\r\n");
    expect(rows).toHaveLength(visible.total);
    expect(rows.reduce((sum, line) => sum + Number(line.split(",")[11]), 0)).toBe(visible.tokens);
    expect(csv).toContain(",1,2,3,4,10,0.25,estimated");
    expect(csv).toContain(",8,2,3,4,17,0.25,partial");
    expect(csv).toContain(",7,0,0,0,7,,unknown");
    await query("update people set role = 'member' where id = 'owner'");
    expect((await read(owner)).status).toBe(403);
  } finally {
    await query("update people set role = 'admin' where id = 'owner'");
    await query("delete from people where id = $1", [other.person.id]);
    resetAuthCaches();
  }
});

it("ends view access when the owner regenerates the full key", async () => {
  const key = await issue(), cookie = cookieOf(await signIn(key));
  try {
    const result = await regenerateKey("owner");
    expect(result.ok).toBe(true);
    expect((await identity(bearer(key))).status).toBe(401);
    expect((await identity({ cookie })).status).toBe(401);
    expect(await query("select 1 from view_keys union all select 1 from view_sessions")).toHaveLength(0);
  } finally {
    await query("update people set key_hash = $1 where id = 'owner'", [sha256Hex(owner)]);
    resetAuthCaches();
  }
});

// A PC host keeps full sign-ins in people. Other deployments nominate the first configured person.
it.each(["PC host", "configured"])("keeps view keys separate and checks the active admin on every request (%s)", async (setup) => {
  const configured = process.env.TRACKER_KEYS;
  await ensureSeeded();
  const second = await addPerson("Second", "admin", "own");
  if (setup === "PC host") vi.stubEnv("TRACKER_KEYS", undefined);
  const home = (cookie: string) => proxy(new NextRequest(new URL("/", address("")), { headers: { cookie } }));
  const checkAccess = async (key: string, cookie: string, allowed: boolean) => {
    expect((await identity(bearer(key))).status).toBe(allowed ? 200 : 401);
    expect((await identity({ cookie })).status).toBe(allowed ? 200 : 401);
    expect((await home(cookie)).status).toBe(allowed ? 200 : 307);
  };
  try {
    expect((await create(manage("POST", member))).status).toBe(403);
    expect((await status(manage("GET", member))).status).toBe(403);
    expect((await revoke(manage("DELETE", member))).status).toBe(403);
    const key = await issue(), cookie = cookieOf(await signIn(key));
    await checkAccess(key, cookie, true);
    expect((await proxy(new NextRequest(request("ingest", "POST", { cookie })))).status).toBe(403);
    if (setup === "PC host") {
      expect(await (await status(manage("GET", second.key))).json()).toEqual({ active: false });
      const other = await issue(second.key), browser = cookieOf(await signIn(other));
      expect(await (await identity({ cookie: browser })).json()).toMatchObject({ person: second.person.id, role: "member", scope: "own" });
      expect(await (await status(manage("GET", second.key))).json()).toEqual({ active: true });
      // A newly configured owner also limits already-issued credentials.
      vi.stubEnv("TRACKER_KEYS", configured);
      await checkAccess(other, browser, false);
      await checkAccess(key, cookie, true);
      vi.stubEnv("TRACKER_KEYS", undefined);
      expect((await revoke(manage("DELETE", second.key))).status).toBe(200);
      await checkAccess(other, browser, false);
      await checkAccess(key, cookie, true);
      expect(await (await status(manage("GET"))).json()).toEqual({ active: true });
    } else {
      expect((await create(manage("POST", second.key))).status).toBe(403);
      expect((await status(manage("GET", second.key))).status).toBe(403);
      expect((await revoke(manage("DELETE", second.key))).status).toBe(403);
    }

    // Simulate another instance changing the record while the full key is still cached.
    await query("update people set role = 'member' where id = 'owner'");
    await checkAccess(key, cookie, false);
    expect((await status(manage("GET"))).status).toBe(403);
    await query("update people set role = 'admin' where id = 'owner'");
    expect((await editPerson("owner", { role: "member" })).ok).toBe(true);
    await checkAccess(key, cookie, false);
    expect((await editPerson("owner", { role: "admin" })).ok).toBe(true);
    await checkAccess(key, cookie, false);
    const replacement = await issue(), signedIn = cookieOf(await signIn(replacement));
    await checkAccess(replacement, signedIn, true);
    expect((await revokePerson("owner")).ok).toBe(true);
    await checkAccess(replacement, signedIn, false);
    expect(await query("select 1 from view_keys union all select 1 from view_sessions")).toHaveLength(0);
  } finally {
    vi.stubEnv("TRACKER_KEYS", configured);
    await query("update people set role = 'admin', revoked_at = null where id = 'owner'");
    await query("delete from people where id = $1", [second.person.id]);
    resetAuthCaches();
  }
});
