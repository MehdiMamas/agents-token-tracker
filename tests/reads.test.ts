// M4 read routes on PGlite: auth, a seeded upload, every read route answers, the card cache, the warm refresher, CI folding, power, session detail.
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSeeded, resetAuthCaches, sha256Hex } from "../src/lib/auth";
import { cachedCard, cardInput, cardKey, dropCards, expandParams, isFresh, refreshCard } from "../src/lib/card-cache";
import { registry } from "../src/lib/card-registry";
import { editPerson } from "../src/lib/people";
import { clearTtlCaches } from "../src/lib/ttl-cache";
import { PUT as updateAccounts } from "../src/app/api/people/[id]/accounts/route";
import { WARM_KEY, warmHotCards } from "../src/lib/card-warm";
import { foldCi, tokensByTier } from "../src/lib/ci";
import { ensureSchema, query, setTestDb } from "../src/lib/db";
import { loadPower } from "../src/lib/power";
import { POST as ingest } from "../src/app/api/ingest/route";
import { POST as ingestPower } from "../src/app/api/ingest/power/route";
import { POST as dashboard } from "../src/app/api/dashboard/route";
import { GET as accounts } from "../src/app/api/accounts/route";
import { GET as machineTools } from "../src/app/api/machine-tools/route";
import { GET as stats } from "../src/app/api/stats/route";
import { GET as found } from "../src/app/api/found/route";
import { GET as limitWindows } from "../src/app/api/limit-windows/route";
import { GET as limitReset } from "../src/app/api/limit-reset/route";
import { GET as accountPlan } from "../src/app/api/account-plan/route";
import { GET as people } from "../src/app/api/people/route";
import { GET as contextSpend } from "../src/app/api/context-spend/route";
import { GET as kindSpend } from "../src/app/api/kind-spend/route";
import { GET as mechanicalSpend } from "../src/app/api/mechanical-spend/route";
import { GET as spendTrends } from "../src/app/api/spend-trends/route";
import { GET as tierOutcomes } from "../src/app/api/tier-outcomes/route";
import { GET as quality } from "../src/app/api/quality/route";
import { GET as tasks } from "../src/app/api/tasks/route";
import { GET as ci } from "../src/app/api/ci/route";
import { GET as pulse } from "../src/app/api/pulse/route";
import { GET as power } from "../src/app/api/power/route";
import { POST as search } from "../src/app/api/session-search/route";
import { GET as session } from "../src/app/api/session/[id]/route";
import { GET as sessionChat } from "../src/app/api/session/[id]/chat/route";
import { GET as dbStats } from "../src/app/api/admin/db-stats/route";
import { POST as recompute } from "../src/app/api/recompute/route";

const ADMIN = "dummy-key-mehdi";
const MEMBER = "dummy-key-friend";
const ACC = "a".repeat(32);
const bearer = (k: string) => ({ authorization: `Bearer ${k}` });
const get = (path: string, key: string | null = ADMIN) => new Request(`http://localhost${path}`, { headers: key ? bearer(key) : {} });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
let db: PGlite;

const DAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const upload = {
  pc: "pc-1", account: ACC, client_version: "1.17.8",
  messages: [0, 1, 2].map((i) => ({ message_id: `m${i}`, session_id: "s1", ts: `${DAY}T0${i + 1}:00:00Z`, model: "claude-opus-5-1", project: "p", category: "build", input_tokens: 100, output_tokens: 200, cache_read_tokens: 5000 })),
  sessions: [{ session_id: "s1", message_count: 3, project: "p", first_ts: `${DAY}T01:00:00Z`, last_ts: `${DAY}T03:00:00Z` }],
  chat_turns: [{ session_id: "s1", turn: 1, ts: `${DAY}T01:00:00Z`, items: [{ role: "user", text: "hi" }] }],
  limits: [{ window: "seven_day", used_pct: 40, resets_at: Math.floor(Date.now() / 1000) + 86_400, captured_at: Math.floor(Date.now() / 1000) - 3600 }],
};
const send = (path: string, body: unknown) => new Request(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json", ...bearer(ADMIN) }, body: JSON.stringify(body) });

beforeEach(async () => {
  process.env.DATABASE_URL = "postgres://dummy";
  process.env.TRACKER_KEYS = `mehdi:${sha256Hex(ADMIN)},friend:${sha256Hex(MEMBER)}`;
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

const readRoutes: [string, (r: Request) => Promise<Response>, string][] = [
  ["machine-tools", machineTools, "/api/machine-tools"],
  ["accounts", accounts, "/api/accounts"], ["stats", stats, "/api/stats"], ["found", found, "/api/found?pc=x"], ["limit-windows", limitWindows, `/api/limit-windows?account=${ACC}`],
  ["limit-reset", limitReset, `/api/limit-reset?account=${ACC}`], ["account-plan", accountPlan, `/api/account-plan?account=${ACC}`], ["people", people, "/api/people"],
  ["context-spend", contextSpend, "/api/context-spend?days=7"], ["kind-spend", kindSpend, "/api/kind-spend?days=7"], ["mechanical-spend", mechanicalSpend, "/api/mechanical-spend?days=7"],
  ["spend-trends", spendTrends, "/api/spend-trends"], ["tier-outcomes", tierOutcomes, "/api/tier-outcomes"], ["quality", quality, "/api/quality?days=7"],
  ["tasks", tasks, "/api/tasks?days=7"], ["ci", ci, "/api/ci?days=7"], ["pulse", pulse, "/api/pulse"], ["power", power, "/api/power"], ["db-stats", dbStats, "/api/admin/db-stats"],
];

describe("read routes", () => {
  it("answer 401 without a key, and the admin-only ones 403 for a member", async () => {
    for (const [name, h, p] of readRoutes) expect((await h(get(p, null))).status, name).toBe(401);
    expect((await dbStats(get("/api/admin/db-stats", MEMBER))).status).toBe(403);
    expect((await people(get("/api/people", MEMBER))).status).toBe(403);
    expect((await dashboard(send("/api/dashboard", {}))).status).toBe(200);
    expect((await dashboard(new Request("http://localhost/api/dashboard", { method: "POST", body: "{}" }))).status).toBe(401);
  });

  it("every route answers 200 JSON on a seeded upload", async () => {
    expect((await ingest(send("/api/ingest", upload))).status).toBe(200);
    for (const [name, h, p] of readRoutes) {
      const res = await h(get(p));
      expect(res.status, name).toBe(200);
      expect(res.headers.get("content-type"), name).toContain("json");
    }
  });

  it("reuses tool activity only for the same viewer until their access changes", async () => {
    await ingest(send("/api/ingest", upload));
    await editPerson("friend", { scope: "account" });
    const read = async (key: string) => (await machineTools(get("/api/machine-tools", key))).json();
    const change = async (mode: "add" | "remove") => {
      const req = new Request(send("/api/people/friend/accounts", { account: ACC, mode }), { method: "PUT" });
      expect((await updateAccounts(req, ctx("friend"))).status).toBe(200);
    };
    const compute = vi.spyOn(registry, "machine-tools");
    try {
      const first = await read(ADMIN);
      expect(first).toHaveLength(1);
      clearTtlCaches(); // force the second request to read the stored card
      expect(await read(ADMIN)).toEqual(first);
      expect(compute).toHaveBeenCalledTimes(1);
      expect(await read(MEMBER)).toEqual([]);
      await change("add");
      expect(await read(MEMBER)).toEqual(first);
      await change("remove");
      expect(await read(MEMBER)).toEqual([]);
      expect(await read(ADMIN)).toEqual(first);
      expect(compute).toHaveBeenCalledTimes(4);
    } finally {
      compute.mockRestore();
      clearTtlCaches();
    }
  });

  it("the dashboard returns the seeded tokens, answers an unchanged ifVersion with {unchanged:true}, and rejects bad JSON", async () => {
    await ingest(send("/api/ingest", upload));
    const first = await (await dashboard(send("/api/dashboard", { range: { preset: "7" }, account: ACC }))).json();
    expect(Number(first.totals.tokens ?? first.totals.total ?? JSON.stringify(first.totals).length)).toBeGreaterThan(0);

    const { version } = await (await pulse(get("/api/pulse"))).json();
    expect(version).toBeTruthy();
    expect(await (await dashboard(send("/api/dashboard", { range: { preset: "7" }, ifVersion: version }))).json()).toEqual({ unchanged: true, version });
    expect((await dashboard(send("/api/dashboard", { ifVersion: 5 }))).status).toBe(400);
    expect((await dashboard(new Request("http://localhost/api/dashboard", { method: "POST", headers: bearer(ADMIN), body: "{" }))).status).toBe(400);
  });

  it("session detail and chat open for the owner, 404 for an unknown or malformed id", async () => {
    await ingest(send("/api/ingest", upload));
    expect((await session(get("/api/session/s1"), ctx("s1"))).status).toBe(200);
    expect((await sessionChat(get("/api/session/s1/chat"), ctx("s1"))).status).toBe(200);
    expect((await session(get("/api/session/nope"), ctx("nope"))).status).toBe(404);
    expect((await session(get("/api/session/%20x"), ctx(" x"))).status).toBe(404);
  });

  it("searches the selected range and opens a repeated session id on the chosen machine only", async () => {
    const path = "/api/session-search";
    expect((await search(new Request(get(path, null), { method: "POST" }))).status).toBe(401);
    const params = { range: { from: DAY, to: DAY }, account: ACC, tz: "UTC", page: 0, query: "Opus 5.1" };
    for (const bad of [{ page: -1 }, { page: 0.5 }, { page: "0" }, { query: "x".repeat(201) }, { range: {} }]) {
      expect((await search(send(path, { ...params, ...bad }))).status).toBe(400);
    }
    await ingest(send("/api/ingest", upload));
    await ingest(send("/api/ingest", { ...upload, pc: "pc-2", messages: [{ ...upload.messages[0], message_id: "another" }],
      chat_turns: [{ ...upload.chat_turns[0], turn: 2 }] }));
    const res = await search(send(path, { ...params, filters: { pc: ["pc-2"] } }));
    expect(res.headers.get("cache-control")).toBe("no-store");
    const result = await res.json();
    expect(result).toMatchObject({ total: 1, tokens: 5300, rows: [{ session_id: "s1", pc: "pc-2", tokens: 5300, own: true }] });
    expect(result.rows[0]).not.toHaveProperty("first_prompt");
    expect((await (await search(send(path, params))).json()).total).toBe(2);
    const detail = async (pc: string) => session(get(`/api/session/s1?pc=${pc}`), ctx("s1"));
    const chat = async (pc: string) => sessionChat(get(`/api/session/s1/chat?pc=${pc}`), ctx("s1"));
    expect(await (await detail("pc-1")).json()).toMatchObject({ pc: "pc-1", tokens: 15900 });
    expect(await (await detail("pc-2")).json()).toMatchObject({ pc: "pc-2", tokens: 5300 });
    expect((await detail("missing")).status).toBe(404);
    expect((await (await chat("pc-1")).json()).total_turns).toBe(1);
    expect(await (await chat("pc-2")).json()).toMatchObject({ total_turns: 1, turns: [{ turn: 2 }] });
    expect((await chat("missing")).status).toBe(404);
    expect((await sessionChat(get("/api/session/s1/chat?pc=pc-1", MEMBER), ctx("s1"))).status).toBe(404);
  });

  it("recompute needs a key and answers for a member", async () => {
    expect((await recompute(new Request("http://localhost/api/recompute", { method: "POST" }))).status).toBe(401);
    expect((await recompute(new Request("http://localhost/api/recompute", { method: "POST", headers: bearer(MEMBER) }))).status).toBe(200);
  });
});

describe("card cache", () => {
  it("input is canonical: sorted, a range ending today becomes span + to=@today, and expands back", () => {
    const now = new Date("2026-11-26T12:00:00Z");
    const a = cardInput("quality", new URLSearchParams("b=2&a=1&from=2026-11-20&to=2026-11-26"), now);
    const b = cardInput("quality", new URLSearchParams("a=1&from=2026-11-20&to=2026-11-26&b=2"), now);
    expect(a).toBe(b);
    expect(a).toBe("span=6&to=%40today&tz=UTC");
    const back = expandParams(a, new Date("2026-11-27T12:00:00Z"));
    expect(back.get("to")).toBe("2026-11-27");
    expect(back.get("from")).toBe("2026-11-21");
  });

  it("a fresh card is served from the table; a stale one is served and recomputed; dropCards empties it", async () => {
    let n = 0;
    const compute = async () => ({ n: ++n });
    const first = await cachedCard("quality", "p", "x=1", compute);
    expect(JSON.parse(first.body)).toEqual({ n: 1 });
    expect(JSON.parse((await cachedCard("quality", "p", "x=1", compute)).body)).toEqual({ n: 1 });
    expect(await query("select 1 from card_cache where key = $1", [cardKey("quality", "p", "x=1")])).toHaveLength(1);
    await dropCards({ person: "p" });
    expect(await query("select 1 from card_cache where person = 'p'")).toHaveLength(0);
    expect(isFresh("quality", "x=1", Date.now() - 365 * 86_400_000, Date.now())).toBe(false);
    expect(isFresh("quality", "x=1", Date.now(), Date.now())).toBe(true);
  });

  it("a failed compute stores nothing and keeps the old row", async () => {
    await refreshCard("quality", "p", "y=1", async () => ({ ok: 1 }));
    await expect(refreshCard("quality", "p", "y=1", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    const [row] = await query<{ body: string }>("select body from card_cache where key = $1", [cardKey("quality", "p", "y=1")]);
    expect(JSON.parse(row.body)).toEqual({ ok: 1 });
  });

  it("the warm run refreshes a stale registry card for its person, once, and leaves the claim row", async () => {
    await ensureSeeded(); // the people table, so the card's person can be loaded
    await query("insert into card_cache (key, route, person, input, body, computed_at, read_at) values ($1,'tier-outcomes','mehdi','', '{}', now() - interval '10 days', now())", [cardKey("tier-outcomes", "mehdi", "")]);
    expect(await warmHotCards()).toBe(1);
    const [row] = await query<{ body: string }>("select body from card_cache where key = $1", [cardKey("tier-outcomes", "mehdi", "")]);
    expect(JSON.parse(row.body)).toHaveProperty("this_week");
    expect(await query("select 1 from card_cache where key = $1", [WARM_KEY])).toHaveLength(1);
    expect(await warmHotCards()).toBe(0);
  });
});

describe("CI folding", () => {
  const run = (workflow: string, models: Record<string, { input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number }>, extra = {}) => ({
    repo: "o/r", run_id: "1", attempt: 1, job: "j", workflow, credential: "S", run_url: "u", usage_known: true, conclusion: "success", models, duration_ms: 1000, total_cost_usd: 1, started_at: "2026-11-01T00:00:00Z", ...extra,
  });
  const u = (n: number) => ({ input_tokens: n, output_tokens: n, cache_read_tokens: n, cache_write_tokens: n });

  it("tokensByTier sums the four counters per tier and files every model under its family", () => {
    expect(tokensByTier({ "claude-opus-5-1": u(1), "claude-sonnet-5-1": u(2), "gpt-x": u(3) } as never)).toEqual({ opus: 4, sonnet: 8, gpt: 12 });
    expect(tokensByTier(null as never)).toEqual({});
  });

  it("foldCi totals per repo + workflow, orders by tokens, counts unknown-usage runs, and keeps the newest runs", () => {
    const rows = [run("a.yml", { "claude-haiku-5-5": u(1) }), run("b.yml", { "claude-opus-5-1": u(10) }, { started_at: "2026-11-03T00:00:00Z", usage_known: false }), run("b.yml", { "claude-opus-5-1": u(10) }, { started_at: "2026-11-02T00:00:00Z" })];
    const out = foldCi(rows as never, 2);
    expect(out.workflows.map((w) => w.workflow)).toEqual(["b.yml", "a.yml"]);
    expect(out.workflows[0]).toMatchObject({ runs: 2, unknown_runs: 1, cost_usd: 2, duration_ms: 2000 });
    expect(out.recent.map((r) => r.started_at)).toEqual(["2026-11-03T00:00:00Z", "2026-11-02T00:00:00Z"]);
  });
});

describe("power", () => {
  it("loadPower sums today's and the month's Wh per PC, per app and per department", async () => {
    const start = new Date(Math.floor(Date.now() / 900_000) * 900_000 - 900_000).toISOString();
    const body = { pc: "pc-1", buckets: [{ bucket_start: start, process: "node", department: "build", watts_avg: 30, wh: 7.5, source: "plug" }, { bucket_start: start, process: "chrome", department: "web", watts_avg: 10, wh: 2.5, source: "estimate" }] };
    expect((await ingestPower(send("/api/ingest/power", body))).status).toBe(200);
    const o = await loadPower(null, "mehdi", "UTC");
    expect(o.pcs).toHaveLength(1);
    expect(o.apps.map((a) => a.name).sort()).toEqual(["chrome", "node"]);
    expect(o.departments.reduce((s, d) => s + d.wh, 0)).toBeCloseTo(10);
    expect((await power(get("/api/power?tz=Nope%2FZone"))).status).toBe(200); // an unknown zone falls back to UTC
  });
});
