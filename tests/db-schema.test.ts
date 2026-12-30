import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { ensureSchema } from "@/lib/db";

// Old (pre-rebuild) DDL, extracted from src/lib/db.ts at tag pre-rebuild: the one allowed use of old code.
const OLD_DDL = readFileSync(new URL("./fixtures/old-schema.sql", import.meta.url), "utf8")
  .split(/\r?\n--;--\r?\n/) // a Windows checkout may turn the fixture into CRLF
  .map((s) => s.replace(/^--.*\r?\n/, "").trim())
  .filter(Boolean);

// Nullable additions to the old schema. Existing readings keep their original timestamps.
const ADDED_COLUMNS = ["limit_snapshots.checked_at"];
// Whole tables added since: OpenAI's own daily totals of a Codex account. Its logged usage lives in the same tables as Claude's (#353).
const ADDED_TABLES: string[] = ["codex_days", "view_keys", "view_sessions"];
const inAdded = (k: string) => ADDED_TABLES.some((t) => k.startsWith(`${t}.`));

async function columns(db: PGlite) {
  const r = await db.query<{ k: string; t: string; n: string; d: string | null }>(
    `select table_name || '.' || column_name as k, data_type as t, is_nullable as n, column_default as d
       from information_schema.columns where table_schema = 'public' order by 1`,
  );
  return r.rows;
}

async function oldDb() {
  const db = new PGlite();
  for (const s of OLD_DDL) await db.query(s);
  await db.query("create table schema_version (id integer primary key, hash text not null)");
  await db.query("insert into schema_version values (1, 'old')");
  return db;
}

describe("ensureSchema", () => {
  let db: PGlite;
  beforeEach(() => {
    db = new PGlite();
  });

  it("builds all 24 tables on an empty database and runs twice", async () => {
    await ensureSchema(db);
    await ensureSchema(db);
    const t = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' order by 1",
    );
    expect(t.rows).toHaveLength(26);
    expect(t.rows.map((r) => r.table_name)).toContain("schema_version");
  });

  it("reruns every statement when the stored hash differs (idempotent)", async () => {
    await ensureSchema(db);
    await db.query("update schema_version set hash = 'x'");
    await ensureSchema(db);
    const r = await db.query<{ hash: string }>("select hash from schema_version");
    expect(r.rows[0].hash).not.toBe("x");
  });

  it("keeps every row of a database built by the old schema", async () => {
    const old = await oldDb();
    await old.query(`insert into messages (pc, message_id, person, session_id, input_tokens) values ('pc1','m1','me','s1',5),('pc1','m2','me','s1',7)`);
    await old.query(`insert into sessions (pc, session_id, person, is_subagent) values ('pc1','s1','me',false),('pc1','s1/a','me',false)`);
    await old.query(`insert into people (id, name, key_hash) values ('me','Me','abc')`);
    await old.query(`insert into limit_banks (account, available) values ('acc', 3)`);
    await old.query("insert into limit_snapshots values ('acc','me','pc1','seven_day',12,'2025-04-04','2025-04-02')");
    const before = await columns(old);
    await ensureSchema(old);
    const count = async (t: string) => Number((await old.query<{ n: string }>(`select count(*) n from ${t}`)).rows[0].n);
    expect(await count("messages")).toBe(2);
    expect(await count("sessions")).toBe(2);
    expect(await count("people")).toBe(1);
    expect(await count("limit_banks")).toBe(1);
    expect((await old.query("select used_pct, checked_at from limit_snapshots")).rows).toEqual([{ used_pct: 12, checked_at: null }]);
    // the backfill only touches null agent_kind: the sub-session becomes subagent, the other main
    const k = await old.query<{ session_id: string; agent_kind: string }>("select session_id, agent_kind from sessions order by 1");
    expect(k.rows).toEqual([{ session_id: "s1", agent_kind: "main" }, { session_id: "s1/a", agent_kind: "subagent" }]);
    const after = await columns(old);
    expect(after.map((c) => c.k).filter((k) => !before.some((b) => b.k === k) && !inAdded(k))).toEqual(ADDED_COLUMNS);
  });

  it("has the same tables and columns as the old schema, plus the listed additions", async () => {
    const old = await oldDb();
    await ensureSchema(db);
    const oldCols = await columns(old);
    const newCols = await columns(db);
    expect(newCols.map((c) => c.k).filter((k) => !inAdded(k)).sort()).toEqual([...oldCols.map((c) => c.k), ...ADDED_COLUMNS].sort());
    // same type, nullability and default for every shared column
    for (const c of oldCols) expect(newCols.find((n) => n.k === c.k)).toEqual(c);
  });

  it("has the same indexes and constraints as the old schema", async () => {
    const old = await oldDb();
    await ensureSchema(db);
    const q = `select 'i ' || indexdef as d from pg_indexes where schemaname = 'public'
               union all select 'c ' || conrelid::regclass || ' ' || pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace
               order by 1`;
    // indexes added on purpose after the old schema, each for a read the budget (pnpm budget) measured
    const added = ["messages_project", "messages_id"];
    const rows = ((await db.query(q)).rows as { d: string }[]).filter((r) => !ADDED_TABLES.some((t) => r.d.startsWith(`c ${t} `) || r.d.includes(` ON public.${t} `)));
    expect(rows.filter((r) => !added.some((n) => r.d.includes(` INDEX ${n} `)))).toEqual((await old.query(q)).rows);
    expect(rows.length - added.length).toBe((await old.query(q)).rows.length);
  });
});
