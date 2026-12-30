// The npm package's own code: backups, and the lock that keeps two servers off one database.
import { PGlite } from "@electric-sql/pglite";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { backup, inspect, restore } from "../npm/app/backup.mjs";
import { call, channelPath, listen } from "../npm/app/control.mjs";
import { ensureSchema } from "../src/lib/db";

const dir = mkdtempSync(join(tmpdir(), "ctt-"));
const f = (n: string) => join(dir, n);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("backup and restore", () => {
  let a: PGlite, b: PGlite;
  const all = async (db: PGlite) => (await db.query("select row_to_json(m)::text as j from messages m order by message_id")).rows;
  beforeAll(async () => {
    [a, b] = [new PGlite(), new PGlite()];
    await Promise.all([ensureSchema(a), ensureSchema(b)]);
    await a.query("insert into messages (pc, person, message_id, session_id, project, ts, output_tokens) select 'pc', 'bob', 'm' || i, 's', E'a\\nb \"é\" {\"table\":', timestamptz '2026-12-01 10:00:00.123456+00' + i * interval '1 second', i from generate_series(1, 2600) i");
    await a.query("insert into people (id, name, key_hash) values ('bob', 'Bob', 'h1')");
    await b.query("insert into people (id, name, key_hash) values ('eve', 'Eve', 'h2')");
  });
  afterAll(() => Promise.all([a.close(), b.close()]));

  it("brings back every row exactly, in place of what was there", async () => {
    for (const db of [a, b]) {
      await db.query("insert into view_keys (owner, key_hash) select id, 'example-hash' from people");
      await db.query("insert into view_sessions values ('example-session', 'example-hash', now())");
    }
    const saved = await backup(a, f("a.gz"), { owner: "bob" });
    expect(saved.rows).toBe(2601);
    expect(gunzipSync(readFileSync(f("a.gz"))).toString()).not.toMatch(/view_keys|view_sessions|example-hash|example-session/);
    expect(await restore(b, f("a.gz"))).toMatchObject({ info: { owner: "bob" }, rows: 2601 });
    expect(await all(b)).toEqual(await all(a));
    expect((await b.query("select id from people")).rows).toEqual([{ id: "bob" }]);
    expect((await b.query("select 1 from view_keys union all select 1 from view_sessions")).rows).toEqual([]);
  });
  it("that cannot be written ends with the reason, leaves the older file alone and frees the database", async () => {
    await a.query("insert into messages (pc, person, message_id, session_id) select 'pc2', 'bob', md5(i::text), md5((-i)::text) from generate_series(1, 6000) i");
    writeFileSync(f("full.gz"), "older");
    mkdirSync(f("full.gz.part")); // not writable, whoever runs this
    await expect(backup(a, f("full.gz"), {})).rejects.toThrow(/EISDIR|EPERM|EACCES/);
    expect(readFileSync(f("full.gz"), "utf8")).toBe("older");
    if (process.platform !== "win32") { // and one that breaks off halfway, like a disk that fills up
      spawnSync("mkfifo", [f("half.gz.part")]);
      const reader = spawn("head", ["-c", "20000", f("half.gz.part")], { stdio: "ignore" });
      await expect(backup(a, f("half.gz"), {})).rejects.toThrow("EPIPE");
      reader.kill();
      expect([existsSync(f("half.gz")), existsSync(f("half.gz.part"))]).toEqual([false, false]);
    }
    expect((await a.query("delete from messages where pc = 'pc2'")).affectedRows).toBe(6000);
  });
  it("skips what this version no longer has, and new columns keep their default", async () => {
    const text = gunzipSync(readFileSync(f("a.gz"))).toString().replaceAll('"output_tokens":', '"gone":') + '{"table":"dropped"}\n{"x":1}\n';
    writeFileSync(f("old.gz"), gzipSync(text));
    expect((await restore(b, f("old.gz"))).rows).toBe(2601);
    expect((await b.query("select count(*)::int as n from messages")).rows).toEqual([{ n: 2600 }]);
  });
  it("changes nothing when the file is cut short, foreign or missing", async () => {
    const before = await all(b);
    writeFileSync(f("cut.gz"), readFileSync(f("a.gz")).subarray(0, 9000));
    writeFileSync(f("foreign.gz"), gzipSync('{"some":"json"}\n'));
    await expect(restore(b, f("cut.gz"))).rejects.toThrow("cannot be read");
    await expect(restore(b, f("foreign.gz"))).rejects.toThrow("not an Agent Token Tracker backup");
    await expect(restore(b, f("none.gz"))).rejects.toThrow("cannot be read");
    expect(await all(b)).toEqual(before);
  });
  it("can be looked at first: whether the file is whole, and which computers are in it", async () => {
    await a.query("insert into pcs (pc, person) values ('old-mac', 'bob'), ('laptop', 'bob'), ('ci:owner/repo', 'bob')");
    await backup(a, f("pcs.gz"), { owner: "bob" });
    expect(await inspect(f("pcs.gz"))).toMatchObject({ info: { owner: "bob" }, pcs: ["old-mac", "laptop"] });
    expect((await inspect(f("a.gz"))).pcs).toEqual([]);
    writeFileSync(f("empty.gz"), gzipSync(""));
    for (const [file, why] of [["cut.gz", "cannot be read"], ["foreign.gz", "not an Agent Token Tracker backup"], ["none.gz", "cannot be read"], ["empty.gz", "is empty"]]) await expect(inspect(f(file)), file).rejects.toThrow(why);
  });
});

describe("the server's channel", () => {
  let server: Awaited<ReturnType<typeof listen>> = null;
  afterEach(() => new Promise<void>((r) => { if (server) server.close(() => r()); else r(); }));
  /** A server that was killed: its socket file stays. */
  const crash = () => {
    const code = `import { listen } from ${JSON.stringify(new URL("../npm/app/control.mjs", import.meta.url).href)}; await listen(() => ({}), ${JSON.stringify(dir)}); process.kill(process.pid, "SIGKILL");`;
    spawnSync(process.execPath, ["--input-type=module", "-e", code]);
    expect(existsSync(channelPath(dir))).toBe(true);
  };
  it("answers, passes errors on, and lets only one process in", async () => {
    expect(await call("ping", {}, { dir })).toBeNull();
    server = await listen((r: { cmd: string; n?: number }) => { if (r.cmd === "bad") throw new Error("no"); return { got: r.n }; }, dir);
    expect(await call("ping", { n: 7 }, { dir })).toEqual({ got: 7 });
    await expect(call("bad", {}, { dir })).rejects.toThrow("no");
    expect(await listen(() => ({}), dir)).toBeNull();
  });
  it("tells a server that ended before it could answer from none at all", async () => {
    server = await listen(() => new Promise(() => {}), dir);
    server!.on("connection", (c) => c.once("data", () => c.destroy()));
    expect(await call("ping", {}, { dir })).toEqual({});
  });
  it.skipIf(process.platform === "win32")("takes over the socket a crashed server left", async () => {
    crash();
    server = await listen(() => ({ ok: true }), dir);
    expect(await call("ping", {}, { dir })).toEqual({ ok: true });
  });
  it.skipIf(process.platform === "win32")("goes to one only, when several find that socket at the same moment", async () => {
    crash();
    const got = await Promise.all([0, 1, 2, 3].map((n) => listen(() => ({ n }), dir)));
    server = got.find(Boolean) ?? null;
    expect(got.filter(Boolean)).toHaveLength(1);
    expect(await call("ping", {}, { dir })).toEqual({ n: got.indexOf(server) });
  });
});
