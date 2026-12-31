// Codex uploads: own account in the shared tables, one count per answer across devices, own limit windows, and no effect on any Claude figure.
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listAccounts } from "../src/lib/accounts";
import { resetAuthCaches, sha256Hex } from "../src/lib/auth";
import { loadAccountDays, monthUnpricedTokens, normalizeLogs } from "../src/lib/tool-logs";
import { accountOf, CODEX, type Tool, TOOLS } from "../src/lib/tools";
import { loadDashboard } from "../src/lib/dashboard";
import { clearFilters } from "../src/lib/filters";
import { ensureSchema, setTestDb } from "../src/lib/db";
import { loadQuality } from "../src/lib/quality";
import { loadFound, loadSessionPage, loadTotals } from "../src/lib/stats";
import { sessionCsv } from "../src/lib/session-csv";
import { GET as getPlan, PUT as putPlan } from "../src/app/api/account-plan/route";
import { planDefaults } from "../src/lib/account-plan";
import { GET as getSummary } from "../src/app/api/summary/route";
import { POST as ingest } from "../src/app/api/ingest/route";
import { POST as ingestCodex } from "../src/app/api/ingest/codex-sessions/route";
import { POST as ingestLogs } from "../src/app/api/ingest/logs/route";

const KEY = "dummy-key-alice", OTHER = "dummy-key-bob", HASH = "c".repeat(64), ACC = accountOf(CODEX, HASH), CLAUDE = "a".repeat(32);
const RANGE = { from: "2026-12-01T00:00:00Z", to: "2026-12-31T00:00:00Z" };
const NOW = new Date("2026-12-22T22:00:00Z");
let db: PGlite;
const send = (route: (r: Request) => Promise<Response>, body: unknown, key: string | null) =>
  route(new Request("http://localhost/api/x", { method: "POST", headers: key ? { authorization: `Bearer ${key}` } : {}, body: JSON.stringify(body) }));
const post = (body: unknown, key: string | null = KEY) => send(ingestCodex, body, key);
const msg = (id: string, o: Record<string, unknown> = {}) => ({ message_id: `codex:${id}`, session_id: "t1", ts: "2026-12-22T20:00:00Z", model: "gpt-6.2-sol", project: "app", input_tokens: 200, cache_read_tokens: 800, output_tokens: 100, thinking_tokens: 40, ...o });
const session = (id = "t1") => ({ session_id: id, project: "app", first_ts: "2026-12-22T20:00:00Z", last_ts: "2026-12-22T20:00:00Z", is_subagent: false, agent_kind: "main", message_count: 1 });
const limit = (minutes: number, used: number, at: string, resets = "2026-12-23T00:00:00Z") => ({ window_minutes: minutes, used_pct: used, resets_at: Date.parse(resets) / 1000, captured_at: Date.parse(at) / 1000 });
const body = (o: Record<string, unknown> = {}) => ({ pc: "pc-1", account: HASH, account_email: "a@example.com", account_plan: "plus", client_version: "1.22.0", messages: [msg("r1")], sessions: [session()], turns: [], limits: [], ...o });
const claude = () => send(ingest, { pc: "pc-1", account: CLAUDE, account_email: "a@example.com", messages: [{ message_id: "m1", session_id: "s1", ts: "2026-12-22T20:00:00Z", model: "claude-opus-5-6", input_tokens: 10, output_tokens: 20 }] }, KEY);
const dash = (account: string) => loadDashboard({ account, range: { from: "2026-12-01", to: "2026-12-31" }, by: "day", metric: "cost", pctWindow: "five_hour", filters: clearFilters(), tz: "UTC" } as never, null, null, NOW) as Promise<Record<string, never>>;
const count = async (q: string) => (await db.query<{ n: number }>(`select count(*)::int n from ${q}`)).rows[0].n;

beforeEach(async () => {
  process.env.DATABASE_URL = "postgres://dummy";
  process.env.TRACKER_KEYS = `alice:${sha256Hex(KEY)},bob:${sha256Hex(OTHER)}`;
  db = new PGlite();
  await ensureSchema(db);
  setTestDb(db);
  resetAuthCaches();
});
afterEach(() => { setTestDb(null); delete process.env.TRACKER_KEYS; delete process.env.DATABASE_URL; });

describe("codex upload", () => {
  it("checks the key, the owner and the body", async () => {
    expect((await post(body(), null)).status).toBe(401);
    expect((await post(body())).status).toBe(200);
    expect((await post(body(), OTHER)).status).toBe(403);
    expect((await post(body({ account: "zz" }))).status).toBe(400);
    expect((await post(body({ messages: [msg("r2", { message_id: "m1" })] }))).status).toBe(400);
    expect((await post(body({ limits: [limit(0, 1, "2026-12-22T21:00:00Z")] }))).status).toBe(400);
  });
  it("names each window by its own length", () => {
    const at = "2026-12-22T21:00:00Z";
    expect(normalizeLogs("alice", body({ limits: [limit(300, 1, at), limit(10_080, 2, at), limit(1440, 3, at)] }), CODEX).limits.map((l) => l.window_name)).toEqual(["five_hour", "seven_day", "min_1440"]);
  });
  it("counts an answer once, also when it is sent again or found on a second device or by a second person", async () => {
    await post(body()); await post(body());
    await post(body({ pc: "pc-2" }));
    await post(body({ pc: "pc-3", messages: [msg("r1", { output_tokens: 9999 })] }), OTHER);
    expect(await loadTotals({ ...RANGE, account: ACC })).toMatchObject({ messages: 1, output: 100, sessions: 1 });
    expect([await count("messages"), await count("sessions")]).toEqual([1, 1]);
    await post(body({ pc: "pc-2", messages: [msg("r1"), msg("r2")] }));
    expect(await loadTotals({ ...RANGE, account: ACC })).toMatchObject({ messages: 2 });
  });
  it("prices the answer at OpenAI's list price and leaves an unknown model at no cost", async () => {
    await post(body({ messages: [msg("r1", { input_tokens: 1e5, cache_read_tokens: 1e5, output_tokens: 1e4 }), msg("r2", { model: "gpt-99" }), msg("r3", { model: null })] }));
    expect((await loadTotals({ ...RANGE, account: ACC })).cost).toBeCloseTo(0.31, 6);
  });
});

describe("codex apart from claude", () => {
  it("never meets a Claude figure, in either direction", async () => {
    await claude();
    const before = [await loadTotals(RANGE), await loadTotals({ ...RANGE, account: "all" }), await loadTotals({ ...RANGE, account: CLAUDE }), (await db.query("select account from pcs")).rows];
    await post(body({ limits: [limit(300, 40, "2026-12-22T21:00:00Z")] }));
    expect([await loadTotals(RANGE), await loadTotals({ ...RANGE, account: "all" }), await loadTotals({ ...RANGE, account: CLAUDE }), (await db.query("select account from pcs")).rows]).toEqual(before);
    expect(await loadTotals({ ...RANGE, account: ACC })).toMatchObject({ messages: 1, tokens: 1100 });
  });
  it("takes a new tool with one entry in TOOLS, apart from the others", async () => {
    const other: Tool = { ...CODEX, id: "other", name: "Other Tool", short: "Other", prefix: "abcdabcdabcdabcd" }, mine = accountOf(other, HASH);
    await claude(); await post(body());
    const figures = async () => [await loadTotals(RANGE), await loadTotals({ ...RANGE, account: ACC }), await loadTotals({ ...RANGE, account: CLAUDE })];
    const sent = body({ tool: "other", messages: [msg("x", { message_id: "other:r1" })] }), before = await figures();
    expect((await send(ingestLogs, sent, KEY)).status).toBe(400); // not known yet
    TOOLS.push(other);
    try {
      expect((await send(ingestLogs, sent, KEY)).status).toBe(200);
      expect((await send(ingestLogs, { ...sent, messages: [msg("r7")] }, KEY)).status).toBe(400); // an id of another tool
      expect(await figures()).toEqual(before);
      expect(await loadTotals({ ...RANGE, account: mine })).toMatchObject({ messages: 1, tokens: 1100 });
      expect((await listAccounts(null)).find((a) => a.account === mine)).toMatchObject({ pcs: ["pc-1"] });
      expect(await loadFound("pc-1", null)).toMatchObject({ claude: { answers: 1 }, codex: { answers: 1 }, other: { name: "Other Tool", answers: 1 } });
    } finally { TOOLS.pop(); }
    expect((await send(ingestLogs, { ...sent, tool: "claude" }, KEY)).status).toBe(400);
  });
  it("lists the account by email and plan with the devices that used it", async () => {
    await claude(); await post(body()); await post(body({ pc: "pc-2", messages: [msg("r2", { session_id: "t2" })], sessions: [session("t2")] }));
    const list = await listAccounts(null);
    expect(list.find((a) => a.account === ACC)).toMatchObject({ email: "a@example.com", plan: "plus", pcs: ["pc-1", "pc-2"] });
    expect(list.find((a) => a.account === CLAUDE)).toMatchObject({ pcs: ["pc-1"] });
  });
  it("fills the dashboard of the picked account: all its devices, its own windows, only its machines", async () => {
    await claude();
    await send(ingest, { pc: "claude-only", account: CLAUDE, messages: [] }, KEY);
    await post(body({ limits: [limit(300, 40, "2026-12-22T21:00:00Z"), limit(10_080, 70, "2026-12-22T21:00:00Z", "2026-12-25T00:00:00Z")] }));
    await post(body({ pc: "pc-2", messages: [msg("r2", { session_id: "t2" })], sessions: [session("t2")] }));
    const d = await dash(ACC) as unknown as { totals: { messages: number }; pcs: { pc: string }[]; limits: { name: string; pct: number }[]; account: { account: string } };
    expect(d.totals.messages).toBe(2);
    expect(d.pcs.map((p) => p.pc).sort()).toEqual(["pc-1", "pc-2"]);
    expect(d.limits.map((w) => [w.name, w.pct])).toEqual([["five_hour", 40], ["seven_day", 70]]);
    expect(d.account.account).toBe(ACC);
    const c = await dash(CLAUDE) as unknown as typeof d;
    expect(c.totals.messages).toBe(1);
    expect(c.limits.every((w) => w.pct === null)).toBe(true);
  });
  it("answers only for the PRs its own spend is linked to, and adds nothing to Claude's cost of a PR", async () => {
    const pr = (n: number, branch: string) => db.query("insert into pr_outcomes (repo, number, title, branch, created_at, merged_at) values ('o/app', $1, 't', $2, '2026-12-22T19:00:00Z', '2026-12-22T21:00:00Z')", [n, branch]);
    await pr(1, "feat-codex"); await pr(2, "feat-claude");
    await post(body({ messages: [msg("r1", { branch: "feat-codex", input_tokens: 1e5 })], sessions: [{ ...session(), branch: "feat-codex" }] }));
    const range = { from: "2026-12-20", to: "2026-12-23", tz: "UTC" };
    const cost = (q: { prs: { number: number; cost_usd: number }[] }) => q.prs.map((p) => [p.number, p.cost_usd > 0]).sort();
    expect(cost(await loadQuality(ACC, null, NOW, range))).toEqual([[1, true]]);
    expect(cost(await loadQuality(CLAUDE, null, NOW, range))).toEqual([[1, false], [2, false]]);
  });
});

describe("codex account totals", () => {
  it("keeps OpenAI's tokens per day next to what the logs hold, and never mixes them into the figures", async () => {
    expect((await post(body({ account_days: [{ day: "2026-12-21", tokens: 5000 }, { day: "2026-12-22", tokens: 9000 }] }))).status).toBe(200);
    expect((await post(body({ messages: [], sessions: [], account_days: [{ day: "2026-12-22", tokens: 9500 }] }))).status).toBe(200);
    const d = await dash(ACC) as unknown as { accountDays: unknown; totals: { tokens: number } };
    const estimate = (n: number) => ({ usd: expect.closeTo(n * 0.00148 / 1100, 9), likelyModel: "gpt-6.2-sol", weak: false });
    expect(d.accountDays).toEqual({ since: "2026-12-21", days: [
      { day: "2026-12-21", tokens: 5000, logged: 0, estimate: estimate(5000) },
      { day: "2026-12-22", tokens: 9500, logged: 1100, estimate: estimate(8400) },
    ] });
    expect(d.totals.tokens).toBe(1100);
    await claude();
    expect(await dash(CLAUDE)).not.toHaveProperty("accountDays");
  });
  it("keeps local tokens, models, sessions, costs and all exported bytes independent of the daily counts", async () => {
    await post(body());
    const logged = async () => {
      const { totals, series, sessions } = await dash(ACC);
      const page = await loadSessionPage({ ...RANGE, account: ACC }, "", "all");
      return { totals, series, sessions, csv: sessionCsv(page.rows, CODEX.name) };
    };
    const before = await logged();
    expect(before.csv).toContain("1100");
    await post(body({ messages: [], sessions: [], account_days: [
      { day: "2026-12-21", tokens: 2300 }, { day: "2026-12-22", tokens: 900 },
    ] }));
    expect(await logged()).toEqual(before);
  });
  it("takes a day when at least half of its past hours are in the range, and today in a running one", async () => {
    await post(body({ account_days: [{ day: "2026-12-21", tokens: 1 }, { day: "2026-12-22", tokens: 2 }] }));
    const pick = async (from: string, to: string) => (await loadAccountDays(ACC, from, to, NOW)).days.map((x) => x.day);
    expect(await pick("2026-12-22T06:00:00Z", "2026-12-23T06:00:00Z")).toEqual(["2026-12-22"]);
    expect(await pick("2026-12-22T17:00:00Z", "2026-12-23T17:00:00Z")).toEqual(["2026-12-22"]); // a window that is running shows today
    expect(await pick("2026-12-22T17:00:00Z", "2026-12-22T21:00:00Z")).toEqual([]);
    expect(await pick("2026-12-21T06:00:00Z", "2026-12-22T06:00:00Z")).toEqual(["2026-12-21"]);
  });
  it("refuses broken days and stores nothing", async () => {
    for (const d of [{ day: "2026-13-01", tokens: 1 }, { day: "2026-02-30", tokens: 1 }, { day: "2026-12-01", tokens: -1 }, { day: "2026-12-01", tokens: "1" }, null]) expect((await post(body({ account_days: [d] }))).status).toBe(400);
    expect(await count("codex_days")).toBe(0);
    expect(await count("messages")).toBe(0);
  });
});

describe("worth of a ChatGPT plan", () => {
  const url = `http://localhost/api/account-plan?account=${ACC}`, headers = { authorization: `Bearer ${KEY}`, "content-type": "application/json" };
  const today = new Date().toISOString();
  it("never fills in a price, and counts what has none apart", async () => {
    expect(planDefaults("plus", null, CODEX)).toEqual({ plan: "plus", monthly_usd: "" });
    expect(planDefaults("Max 5x", null)).toEqual({ plan: "max5", monthly_usd: "100" });
    await post(body({ account_days: [{ day: "2026-11-30", tokens: 700 }, { day: "2026-12-21", tokens: 5000 }, { day: "2026-12-22", tokens: 1000 }] }));
    expect(await monthUnpricedTokens(ACC, NOW)).toBe(5000); // not November's, and never below zero on a day the logs are ahead
  });
  it("gives the month at API prices with or without a saved plan", async () => {
    await post(body({ messages: [msg("r1", { ts: today, model: "gpt-6.3-astra" })] }));
    const read = async () => (await getPlan(new Request(url, { headers }))).json();
    const before = await read();
    expect(before).toMatchObject({ plan: null, value: null, month: { unpriced_tokens: 0 } });
    expect(before.month.used_usd).toBeCloseTo((200 * 8 + 800 * 0.4 + 100 * 40) / 1e6, 8);
    expect((await putPlan(new Request(url, { method: "PUT", headers, body: JSON.stringify({ plan: "plus", monthly_usd: 23 }) }))).status).toBe(200);
    expect(await read()).toMatchObject({ plan: { plan: "plus", monthly_usd: 23 }, value: { paid_usd: 23 } });
  });
});

describe("the page to send on", () => {
  const page = async (q = "", key: string | null = KEY) => {
    const r = await getSummary(new Request(`http://localhost/api/summary${q}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }));
    return { status: r.status, text: await r.text() };
  };
  it("holds tokens, API cost and the picked plan, and nothing that names the person or a session", async () => {
    await post(body({ messages: [msg("r1", { input_tokens: 1e5, cache_read_tokens: 1e5, output_tokens: 1e4, project: "<b>app" }), msg("r2", { model: "gpt-99", ts: "2026-11-02T20:00:00Z" })], account_days: [{ day: "2026-12-22", tokens: 310_000 }] }));
    await claude();
    await putPlan(new Request(`http://localhost/api/account-plan?account=${ACC}`, { method: "PUT", headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify({ plan: "plus", monthly_usd: 0.1 }) }));
    const { status, text } = await page();
    expect(status).toBe(200);
    for (const t of ["2026-11-02 to 2026-12-22", "211,100", "over $0.31", "no price", "gpt-6.2-sol", "&#60;b&#62;app", "ChatGPT Plus, $0.10 a month", "<td>100,000</td><td>over 3.1x</td>", "<td>not known</td>"]) expect(text).toContain(t);
    for (const t of ["a@example.com", ACC, HASH, "<b>app", "t1", "pc-1", "claude", "<script", "http"]) expect(text).not.toContain(t);
    expect((await page("?projects=0")).text).not.toMatch(/app|project/i);
  });
  it("puts an answer on its day in the asked zone, and refuses an unknown zone or key", async () => {
    await post(body({ messages: [msg("r1", { ts: "2026-12-22T02:00:00Z" })] }));
    expect((await page("?tz=America/Chicago")).text).toContain("<td>2026-12-21</td>");
    expect((await page("?tz=nowhere")).status).toBe(400);
    expect((await page("", null)).status).toBe(401);
  });
  it("gives a person only their own accounts", async () => {
    await post(body());
    const { status, text } = await page("", OTHER);
    expect(status === 200 ? text : "").not.toContain("gpt-6.2-sol");
  });
});
