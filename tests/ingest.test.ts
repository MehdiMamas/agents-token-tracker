import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetAuthCaches, sha256Hex } from "../src/lib/auth";
import { ensureSchema, setTestDb } from "../src/lib/db";
import { BadRequest, normalize } from "../src/lib/ingest";
import { POST as ingest } from "../src/app/api/ingest/route";
import { POST as ingestPower } from "../src/app/api/ingest/power/route";
import { POST as ingestCi } from "../src/app/api/ingest/ci/route";
import { GET as whoami } from "../src/app/api/whoami/route";
import { POST as openLink } from "../src/app/api/open-link/route";
import { POST as login } from "../src/app/api/login/route";
import { POST as logout } from "../src/app/api/logout/route";
import { GET as authOpen } from "../src/app/auth/open/route";
import { GET as pluginVersion } from "../src/app/api/plugin-version/route";
import { GET as installer } from "../src/app/api/installer/route";
import bundle from "../src/generated/plugin-bundle.json";

const KEY = "dummy-key-alice";
const OTHER = "dummy-key-bob";
const ACCOUNT = "a".repeat(32);
let db: PGlite;

const post = (path: string, body: unknown, key: string | null = KEY, raw = false) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: raw ? (body as string) : JSON.stringify(body),
  });
const count = async (t: string) => ((await db.query(`select count(*)::int as n from ${t}`)).rows[0] as { n: number }).n;

const upload = (extra: Record<string, unknown> = {}) => ({
  pc: "pc-1", account: ACCOUNT,
  messages: [{ message_id: "m1", session_id: "s1", ts: "2026-01-01T00:00:00Z", model: "claude-opus-5", input_tokens: 10, output_tokens: 20 }],
  sessions: [{ session_id: "s1", message_count: 1 }],
  ...extra,
});

beforeEach(async () => {
  process.env.DATABASE_URL = "postgres://dummy";
  process.env.TRACKER_KEYS = `alice:${sha256Hex(KEY)},bob:${sha256Hex(OTHER)}`;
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

describe("/api/ingest", () => {
  it("is idempotent: the same upload twice leaves the same totals", async () => {
    expect((await ingest(post("/api/ingest", upload()))).status).toBe(200);
    const first = (await db.query("select sum(input_tokens)::int a, sum(output_tokens)::int b, count(*)::int n from messages")).rows;
    expect((await ingest(post("/api/ingest", upload()))).status).toBe(200);
    expect((await db.query("select sum(input_tokens)::int a, sum(output_tokens)::int b, count(*)::int n from messages")).rows).toEqual(first);
    expect(await count("sessions")).toBe(1);
    expect(await count("pcs")).toBe(1);
  });

  it("counts an answer once when a renamed computer sends its logs again, and takes what is new", async () => {
    const row = (message_id: string, session_id: string) => ({ message_id, session_id, ts: "2026-01-01T00:00:00Z", model: "claude-opus-5", input_tokens: 10, output_tokens: 20 });
    const turns = [{ session_id: "s1", turn: 1 }, { session_id: "s2", turn: 1 }];
    await ingest(post("/api/ingest", upload({ messages: [row("m1", "s1"), row("m2", "s2")], sessions: [{ session_id: "s1" }, { session_id: "s2" }], turns })));
    const renamed = upload({ pc: "pc-1-new", account: "b".repeat(32), messages: [row("m1", "s1"), row("m2", "s2"), row("m3", "s2")], sessions: [{ session_id: "s1" }, { session_id: "s2" }], turns });
    for (let i = 0; i < 2; i++) expect((await ingest(post("/api/ingest", renamed))).status).toBe(200);
    expect((await db.query("select message_id, pc from messages order by 1")).rows).toEqual([{ message_id: "m1", pc: "pc-1" }, { message_id: "m2", pc: "pc-1" }, { message_id: "m3", pc: "pc-1-new" }]);
    for (const t of ["sessions", "turns"]) expect((await db.query(`select session_id from ${t} where pc = 'pc-1-new'`)).rows).toEqual([{ session_id: "s2" }]);
    expect(await count("pcs")).toBe(2);
  });

  it("does not let one person's upload hold back another's", async () => {
    await ingest(post("/api/ingest", upload()));
    expect((await ingest(post("/api/ingest", upload({ pc: "pc-2" }), OTHER))).status).toBe(200);
    expect(await count("messages")).toBe(2);
  });

  it("keeps the larger usage snapshot of a re-seen message", async () => {
    await ingest(post("/api/ingest", upload()));
    const smaller = upload({ messages: [{ message_id: "m1", session_id: "s1", input_tokens: 1, output_tokens: 1 }] });
    await ingest(post("/api/ingest", smaller));
    expect(((await db.query("select input_tokens::int i from messages")).rows[0] as { i: number }).i).toBe(10);
  });

  it("takes the model router's rows a second time without counting twice or losing their project", async () => {
    const rows = (project: string) => upload({
      messages: [{ message_id: "mr:1", session_id: "mr:s1", ts: "2026-01-01T00:00:00Z", model: "claude-haiku-5-5", project, agent_kind: "router", input_tokens: 10, output_tokens: 20 }],
      sessions: [{ session_id: "mr:s1", project, agent_kind: "router", message_count: 1 }],
      router_events: [{ session_id: "s1", ts: "2026-01-01T00:00:00.120Z", kind: "turn", tier: "medium" }],
    });
    await ingest(post("/api/ingest", rows("repo")));
    await ingest(post("/api/ingest", rows("unknown"))); // sent again after Claude Code removed the transcript that names the project
    expect((await db.query("select message_id, project, input_tokens::int i, output_tokens::int o from messages")).rows).toEqual([{ message_id: "mr:1", project: "repo", i: 10, o: 20 }]);
    expect((await db.query("select session_id, project, message_count from sessions")).rows).toEqual([{ session_id: "mr:s1", project: "repo", message_count: 1 }]);
    expect(await count("router_events")).toBe(1);
    await ingest(post("/api/ingest", rows("renamed")));
    expect((await db.query("select m.project m, s.project s from messages m, sessions s")).rows).toEqual([{ m: "renamed", s: "renamed" }]);
  });

  it("takes text that PostgreSQL's JSON refuses: a zero character, and an emoji that a cut would split", async () => {
    const over = (max: number) => "a".repeat(max - 1) + "\u{1F680}";
    const body = upload({
      sessions: [{ session_id: "s1", message_count: 1, first_prompt: over(400), title: over(200), project: "a\0b", tools: { [over(120)]: 1 } }],
      chat_turns: [{ session_id: "s1", turn: 0, items: [{ role: "user", text: over(20_000) }, { role: "tool", text: "a\0b \ud83d c" }] }],
    });
    expect((await ingest(post("/api/ingest", body))).status).toBe(200);
    const [row] = (await db.query("select first_prompt, project from sessions")).rows as { first_prompt: string; project: string }[];
    expect(row).toEqual({ first_prompt: "a".repeat(399) + "\uFFFD", project: "ab" });
  });
  it("answers the documented errors", async () => {
    expect((await ingest(post("/api/ingest", upload(), null))).status).toBe(401);
    expect((await ingest(post("/api/ingest", upload(), "wrong"))).status).toBe(401);
    const bad = await ingest(post("/api/ingest", "{nope", KEY, true));
    expect([bad.status, await bad.json()]).toEqual([400, { error: "invalid JSON" }]);
    const ci = await ingest(post("/api/ingest", { pc: "ci:x#y" }));
    expect(ci.status).toBe(400);
    expect((await ci.json()).error).toBe("pc names starting with ci: are reserved for CI uploads");
    const notList = await ingest(post("/api/ingest", { pc: "p", messages: {} }));
    expect((await notList.json()).error).toBe("messages must be a list");
  });

  it("gives a PC to its first uploader only", async () => {
    await ingest(post("/api/ingest", upload()));
    const r = await ingest(post("/api/ingest", upload(), OTHER));
    expect([r.status, (await r.json()).error]).toEqual([403, "pc pc-1 belongs to another person"]);
  });

  it("stores an upload without an account under unknown (null) and backfills it later", async () => {
    await ingest(post("/api/ingest", upload({ account: undefined })));
    expect(((await db.query("select account from messages")).rows[0] as { account: string | null }).account).toBeNull();
    const r = await (await ingest(post("/api/ingest", upload()))).json();
    expect(r.backfilled).toBe(0); // the same row is updated in place, so nothing is left without an account
    expect(((await db.query("select account from messages")).rows[0] as { account: string }).account).toBe(ACCOUNT);
  });
});

describe("normalize", () => {
  it("clamps like the contract", () => {
    const n = normalize("alice", {
      pc: "p", limits: [{ window: "five_hour", used_pct: 250, resets_at: 1.8e9, captured_at: 1.8e9 }],
      sessions: [{ session_id: "s", sm_depth: 99, corrections: 1e9, issue: "o/r#5", sm_end_state: "bogus" }],
    });
    expect(n.limits[0].used_pct).toBe(100);
    expect(n.sessions[0]).toMatchObject({ sm_depth: 20, corrections: 10_000, issue: "o/r#5", sm_end_state: null });
  });
  it.each([
    [{ pc: "p", limits: [{ window: "x", used_pct: 1 }] }, "unknown limit window"],
    [{ pc: "p", limits: [{ window: "five_hour" }] }, "missing used_pct"],
    [{ pc: "p", limits: [{ window: "five_hour", used_pct: 1, resets_at: 5, captured_at: 1.8e9 }] }, "bad resets_at"],
    [{ pc: "p", chat_turns: [{ session_id: "s", items: [{ role: "x", text: "a" }] }] }, "unknown chat role"],
    [{ pc: "p", chat_turns: [{ session_id: "s", items: [{ role: "user", text: 1 }] }] }, "chat item text must be a string"],
    [{ pc: "p", router_events: [{ kind: "nope" }] }, "unknown router event kind"],
    [{}, "missing pc"],
  ])("rejects %j", (body, msg) => {
    expect(() => normalize("alice", body)).toThrow(new BadRequest(msg));
  });
});

describe("other uploads", () => {
  it("power buckets are idempotent and need an owner", async () => {
    const body = { pc: "pc-p", buckets: [{ bucket_start: "2026-01-01T00:07:00Z", process: "chrome", watts_avg: 5, wh: 1, source: "estimate" }] };
    expect((await ingestPower(post("/api/ingest/power", body))).status).toBe(200);
    await ingestPower(post("/api/ingest/power", body));
    expect(await count("power_buckets")).toBe(1);
    expect((await ingestPower(post("/api/ingest/power", body, OTHER))).status).toBe(403);
    expect((await ingestPower(post("/api/ingest/power", body, null))).status).toBe(401);
  });

  it("a CI run replaces itself on a rerun", async () => {
    const run = { repo: "o/r", run_id: "1", job: "j", models: { "claude-sonnet-5": { input_tokens: 5 } } };
    expect((await ingestCi(post("/api/ingest/ci", run))).status).toBe(200);
    await ingestCi(post("/api/ingest/ci", run));
    expect(await count("ci_runs")).toBe(1);
    expect(await count("messages")).toBe(1);
  });
});

describe("sign-in and plugin routes", () => {
  it("whoami answers the key's person, or 401 invalid key", async () => {
    const ok = await whoami(new Request("http://localhost/api/whoami", { headers: { authorization: `Bearer ${KEY}` } }));
    expect(await ok.json()).toEqual({ person: "alice", name: "Alice", role: "admin", scope: "all" });
    const no = await whoami(new Request("http://localhost/api/whoami"));
    expect([no.status, await no.json()]).toEqual([401, { error: "invalid key" }]);
  });

  it("a tray code opens once", async () => {
    const link = await (await openLink(post("/api/open-link", {}))).json();
    expect(link.expires_in).toBe(60);
    const url = `http://localhost${link.path}`;
    const first = await authOpen(new Request(url));
    expect([first.status, first.headers.get("location")]).toEqual([303, "/"]);
    expect(first.headers.get("set-cookie")).toContain("ctt_key=");
    const again = await authOpen(new Request(url));
    expect(again.headers.get("location")).toBe("/login");
  });

  it("serves the bundle version and hash, and an installer pointed at the caller", async () => {
    const h = { authorization: `Bearer ${KEY}` };
    const v = await (await pluginVersion(new Request("http://localhost/api/plugin-version", { headers: h }))).json();
    expect(v).toEqual({ version: bundle.version, hash: bundle.hash });
    const script = await (await installer(new Request("http://tracker.test/api/installer", { headers: h }))).text();
    expect(script).toContain('DEFAULT_ENDPOINT = "http://tracker.test"');
    expect(script).toContain("def main");
    expect((await installer(new Request("http://localhost/api/installer"))).status).toBe(401);
  });

  it("sends the person on at the address they used, not at the one the server sees", async () => {
    const url = "http://localhost:47654", via = { host: "pc.tail1.ts.net", "x-forwarded-host": "pc.tail1.ts.net", "x-forwarded-proto": "https" };
    const signIn = (key: string) => login(new Request(`${url}/api/login`, { method: "POST", headers: via, body: new URLSearchParams({ key, next: "/spend?x=1#a" }) }));
    const { path } = await (await openLink(post("/api/open-link", {}))).json();
    const answers = [await authOpen(new Request(url + path, { headers: via })), await signIn(KEY), await signIn("nope"), await logout(new Request(`${url}/api/logout`, { method: "POST" }))];
    expect(answers.map((r) => r.headers.get("location"))).toEqual(["/", "https://pc.tail1.ts.net/spend?x=1#a", "/login?error=1", "/login"]);
    const script = await (await installer(new Request(`${url}/api/installer`, { headers: { ...via, authorization: `Bearer ${KEY}` } }))).text();
    expect(script).toContain('DEFAULT_ENDPOINT = "https://pc.tail1.ts.net"');
  });
});
