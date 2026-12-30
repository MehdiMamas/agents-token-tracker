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
  expect(await loadSessionPage(range, "", 2)).toEqual({ total: 52, rows: [] });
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
  const f = { ...range, account: "visible", filters: { pc: ["Notebook"] },
    viewer: { id: "demo", mode: "own" as const, accounts: ["visible"], unknown: {} } };
  const masked = await loadSessions({ ...f, filters: {} }, "latest");
  expect(masked.find((s) => s.person === "unknown")).toMatchObject({ models: [], pc: "Unknown PC" });
  const recent = await loadSessions(f, "latest");
  expect(recent.find((s) => s.id === "root")).toMatchObject({
    models: ["claude-opus-5-5", "claude-sonnet-4-6"], tokens: 300, cost: 3,
  });
  for (const term of ["   ", "Orbit", "book", "%_", "Sonnet 4.6", "claude-sonnet-4-6"]) {
    const page = await loadSessionPage(f, term, 0);
    expect(page).toEqual({ total: 1, rows: [{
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
  expect(await loadSessionPage(all, "Astra", 0)).toEqual({ total: 0, rows: [] });
  expect(await loadSessionPage({ ...range, account, filters: { model: ["other"] } }, "", 0)).toEqual({ total: 0, rows: [] });
});
