import { expect, it } from "vitest";
import { query } from "@/lib/db";
import { loadSessionPage, loadSessions } from "@/lib/stats";
import { CODEX } from "@/lib/tools";
import { freshDb, msg } from "./helpers-seed";

const ts = "2026-11-01T10:00:00Z";
const range = { from: "2026-11-01T00:00:00Z", to: "2026-11-02T00:00:00Z" };

it("orders by last activity, session and machine, with 50 rows per page and a total on empty pages", async () => {
  await freshDb();
  await query(`insert into messages (pc, message_id, person, session_id, ts, project, input_tokens)
    select pc, pc || i, 'demo', 's' || i, $1::timestamptz, 'Atlas', 1
    from (values ('B'),('A')) as machines(pc) cross join generate_series(10,35) i`, [ts]);
  await msg({ id: "new", sid: "s35/sub", pc: "B", ts: "2026-11-01T13:00Z", project: "Atlas", input: 3, output: 1 });
  const first = await loadSessionPage(range, "atlas", 0), second = await loadSessionPage(range, "atlas", 1);
  expect(first.total).toBe(52);
  expect(first.rows).toHaveLength(50);
  expect(first.rows[0]).toMatchObject({ pc: "B", session_id: "s35", tokens: 5 });
  expect(second.rows.map((r) => [r.session_id, r.pc])).toEqual([["s34", "B"], ["s35", "A"]]);
  expect(new Set([...first.rows, ...second.rows].map((r) => r.pc + r.session_id)).size).toBe(52);
  expect(await loadSessionPage(range, "", 2)).toEqual({ total: 52, tokens: 56, cost: 1, incomplete: true, rows: [] });
});

it("matches a model or secondary project without losing other tokens or including hidden sessions", async () => {
  await freshDb();
  const base = { ts, sid: "root", project: "Orbit", pc: "Notebook", person: "demo", account: "visible" };
  await msg({ ...base, id: "main", cost: 2 });
  await msg({ ...base, id: "sub", sid: "root/child", project: "100%_Atlas", model: "claude-sonnet-4-6" });
  await msg({ ...base, id: "elsewhere", pc: "Other" });
  await msg({ ...base, id: "late", ts: range.to });
  await msg({ ...base, id: "restricted", account: "other" });
  await msg({ ...base, id: "private", person: "other", sid: "private", project: "Hidden" });
  const f = { ...range, me: "demo", account: "visible", filters: { pc: ["Notebook"] },
    viewer: { id: "demo", mode: "own" as const, accounts: ["visible"], unknown: {} } };
  const masked = await loadSessions({ ...f, filters: {} }, "latest");
  expect(masked.find((s) => s.person === "unknown")).toMatchObject({ models: [], pc: "Unknown PC", own: false, counts: null });
  const recent = await loadSessions(f, "latest");
  expect(recent.find((s) => s.id === "root")).toMatchObject({
    models: ["claude-opus-5-5", "claude-sonnet-4-6"], tokens: 300, cost: 3, own: true, counts: { input: 200, output: 100 },
  });
  for (const term of ["   ", "Orbit", "book", "%_", "Sonnet 4.6", "claude-sonnet-4-6"]) {
    const page = await loadSessionPage(f, term, 0);
    expect(page).toEqual({ total: 1, tokens: 300, cost: 3, incomplete: false, rows: [{
      models: ["claude-opus-5-5", "claude-sonnet-4-6"], cost: 3, incomplete: false, own: true,
      counts: { input: 200, output: 100, cache_read: 0, cache_write: 0, thinking: 0 },
      pc: "Notebook", person: "demo", project: "Orbit", session_id: "root", otherProjects: 1,
      tokens: 300, started: "2026-11-01T10:00:00.000Z", last_active: "2026-11-01T10:00:00.000Z",
    }] });
  }
  for (const term of ["Hidden", "private", "demo", "Other"]) expect((await loadSessionPage(f, term, 0)).total).toBe(0);
  expect((await loadSessionPage({ ...f, account: "other" }, "", 0)).total).toBe(0);
});

it("keeps Codex and Claude apart on one machine, including the all-Claude selection", async () => {
  await freshDb();
  const account = CODEX.prefix + "a".repeat(48);
  await msg({ id: "codex:1", sid: "one", ts, account, model: "gpt-6.3-astra", input: 50, output: 0 });
  await msg({ id: "two", sid: "two", ts, account: "b".repeat(64), input: 0, output: 0 });
  const codex = await loadSessionPage({ ...range, account }, "GPT-6.3 Astra", 0);
  expect(codex).toMatchObject({ total: 1, rows: [{ session_id: "one", tokens: 50 }] });
  const all = { ...range, account: "all" };
  expect(await loadSessionPage(all, "", 0)).toMatchObject({ total: 1, rows: [{ session_id: "two", tokens: 0 }] });
  expect(await loadSessionPage(all, "Astra", 0)).toEqual({ total: 0, tokens: 0, cost: 0, incomplete: false, rows: [] });
  expect(await loadSessionPage({ ...range, account, filters: { model: ["other"] } }, "", 0)).toEqual({ total: 0, tokens: 0, cost: 0, incomplete: false, rows: [] });
});

it("shows only the visible part of a session in both entry points, even on a model match", async () => {
  await freshDb();
  const base = { ts, sid: "day", pc: "Laptop", person: "ann", project: "Atlas" };
  await msg({ ...base, id: "one", input: 40, read: 30, write: 10, output: 20 });
  await query("update messages set thinking_tokens = 7 where message_id = 'one'");
  await msg({ ...base, id: "two", ts: range.to, input: 800, model: "other" });
  await msg({ ...base, id: "three", pc: "Tablet", model: "elsewhere" });
  await msg({ ...base, id: "four", sid: "day/child", model: "future", cost: 0, input: 1, output: 0 });
  const f = { ...range, me: "guest", filters: { pc: ["Laptop"] } };
  const expected = {
    own: false, tokens: 101, cost: 1, models: ["claude-opus-5-5", "future"],
    counts: { input: 41, cache_read: 30, cache_write: 10, output: 20, thinking: 7 },
  };
  expect(await loadSessionPage(f, "future", 0)).toMatchObject({ tokens: 101, cost: 1, incomplete: true, rows: [expected] });
  expect(await loadSessions(f, "latest")).toMatchObject([expected]);
  expect(await loadSessionPage({ ...f, filters: { ...f.filters, model: ["future"] } }, "", 0))
    .toMatchObject({ cost: 0, tokens: 1, incomplete: true, rows: [{ counts: { input: 1, output: 0 }, models: ["future"] }] });
});
