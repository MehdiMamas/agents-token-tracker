// The dashboard on this PC: opens the database, then starts the packed Next app in the same process, on 127.0.0.1 only.
// Exit code 0 means "stay stopped" (asked to stop, or already running); anything else is restarted by the login entry.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, fsyncSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backup, restore } from "./backup.mjs";
import { SERVER_DIR, call, listen } from "./control.mjs";
import { keepUpdated } from "./update.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(readFileSync(join(here, "version.json"), "utf8"));
const settings = JSON.parse(readFileSync(join(SERVER_DIR, "settings.json"), "utf8"));
const keyHash = createHash("sha256").update(settings.key).digest("hex");
const startedWith = { ...process.env };
const log = (...a) => console.log(new Date().toISOString(), ...a);

let db = null, stopping = null, ready = false;
const stop = (code = 0) => (stopping ??= (async () => {
  log("stopping");
  try { await db?.close(); } catch (e) { log("database close failed:", e.message); }
  setTimeout(() => process.exit(code), 100); // time for the answer to leave
})());

const handlers = {
  ping: async () => ({ ready, pid: process.pid, version, port: settings.port, memoryMB: Math.round(process.memoryUsage().rss / 1048576) }),
  stop: async () => { await stop(); return { ok: true }; },
  size: async () => (db ? { mb: Math.round((await db.query("select pg_database_size(current_database())::float8 as b")).rows[0].b / 1048576) } : {}),
  backup: async ({ file }) => backup(need(), file, { version, owner: settings.owner }),
  restore: async ({ file }) => {
    let owner; // the backup may come from another PC, whose key this one does not have. In one transaction: a stop waits for that and no more
    const { rows } = await restore(need(), file, (tx, info) => onlyKey(tx, owner = info.owner ?? settings.owner));
    settings.owner = owner;
    process.env.TRACKER_KEYS = `${owner}:${keyHash}`; // the command that asked restarts this, unless it was cut off
    return { rows, owner };
  },
};
const need = () => { if (!db) throw new Error(settings.databaseUrl ? "this server uses DATABASE_URL: back that database up with its own tools" : "the dashboard is still starting, try again in a minute"); return db; };
/** The key in settings.json is the owner's, and every other key ends. */
const onlyKey = async (tx, owner) => {
  // share --off can rotate the owner key before the new schema has run.
  if ((await tx.query("select to_regclass('public.view_keys') as t")).rows[0].t) await tx.query("delete from view_keys");
  await tx.query("insert into people (id, name, key_hash, role, scope) values ($1, $2, $3, 'admin', 'all') on conflict (id) do update set key_hash = excluded.key_hash, revoked_at = null", [owner, owner.charAt(0).toUpperCase() + owner.slice(1), keyHash]);
  await tx.query("update people set revoked_at = now() where id <> $1 and revoked_at is null", [owner]);
};

// One that runs, or a command that keeps every server away, has the channel for good. One that is still starting may crash, and the
// login entry that started it has made way for this one's by then: so this one waits, and takes over when that happens.
while (!(await listen((r) => (handlers[r.cmd] ? handlers[r.cmd](r) : { error: `unknown command ${r.cmd}` })))) {
  const other = await call("ping").catch(() => null); // null: too busy to answer, or gone
  if (other?.ready || other?.command) {
    log("already running");
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 250));
}
// `stop` may have come after the login entry began this start and before there was anything to ask. Then run.pyw is newer than the one
// that started this, and says so. `start` writes a new one without that, and at the next login the one that runs is the one on disk.
const runner = join(SERVER_DIR, "run.pyw"), began = process.env.CTT_RUN;
if (began && existsSync(runner) && String(statSync(runner, { bigint: true }).mtimeNs) !== began && readFileSync(runner, "utf8").endsWith("# stopped\n")) {
  log("stopped before it started");
  process.exit(0);
}
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => void stop());

if (!settings.databaseUrl) {
  const dir = join(SERVER_DIR, "db"), mark = join(dir, "PG_VERSION");
  const { PGlite } = await import("./pglite/dist/index.js");
  const { postgres } = JSON.parse(readFileSync(join(here, "version.json"), "utf8"));
  const found = existsSync(mark) ? readFileSync(mark, "utf8").trim() : postgres;
  if (found !== postgres) {
    log(`the database is from PostgreSQL ${found}, this version needs ${postgres}: run the setup again to convert it`);
    process.exit(0);
  }
  if (!existsSync(mark)) {
    // Created by a process of its own, which takes the 400 MB this needs with it, and moved into place once it is complete.
    const fresh = dir + ".new";
    rmSync(fresh, { recursive: true, force: true });
    const code = "const { PGlite } = await import(process.argv[1]); const db = new PGlite(process.argv[2]); await db.waitReady; await db.close();";
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code, new URL("./pglite/dist/index.js", import.meta.url).href, fresh], { encoding: "utf8", windowsHide: true });
    if (r.status !== 0) { log("the database could not be created:", r.stderr); process.exit(1); }
    renameSync(fresh, dir);
  }
  // PGlite starts Postgres with fsync off (-F) and 160 MB of buffers. Here a power cut must not break the file, and the PC is
  // someone's laptop. Its fdatasync does nothing, so the log is synced with fsync, which needs the hook below to reach the disk.
  const settingsArgs = ["shared_buffers=32MB", "fsync=on", "wal_sync_method=fsync"].flatMap((v) => ["-c", v]);
  db = new PGlite(dir, { startParams: [...PGlite.defaultStartParams.filter((p) => p !== "-F"), ...settingsArgs] });
  await db.waitReady;
  const ops = db.Module?.NODEFS?.stream_ops;
  if (ops) ops.fsync = ({ nfd }) => { try { if (nfd != null) fsyncSync(nfd); } catch (e) { if (!["EPERM", "EINVAL", "EBADF", "EACCES"].includes(e.code)) throw e; } return 0; };
  else log("disk sync is not available: a power cut could damage the database");
  // The owner is who has the key. A key the database does not know is a new one: `share --off` made it, or settings.json was lost.
  if ((await db.query("select to_regclass('public.people') as t")).rows[0].t) {
    const [p] = (await db.query("select id, key_hash = $1 as has from people where revoked_at is null order by has desc, id <> $2, created_at limit 1", [keyHash, settings.owner])).rows;
    settings.owner = p?.id ?? settings.owner;
    if (p && !p.has) await db.transaction((tx) => onlyKey(tx, p.id));
    // All computers here are the owner's. An upload that waited for the restore of someone else's backup came in under the name from
    // before it, and every later one of that computer would be refused.
    await db.query("update pcs set person = $1 where person <> $1", [settings.owner]);
    // Whoever was computing a card ended with the last server. No such table yet: the first start was cut off before it.
    await db.query("update card_cache set refreshing_until = null").catch(() => undefined);
  }
  globalThis.__cttLocalDb = db;
  // PGlite has no background workers, so nothing else would clean up after updates or refresh the planner's statistics.
  const tidy = () => db.exec("vacuum analyze").catch((e) => log("vacuum failed:", e.message));
  setTimeout(tidy, 10 * 60_000).unref();
  setInterval(tidy, 24 * 3_600_000).unref();
  // Without statistics the planner reads every message again for each session. For a long history that takes minutes, and everything else
  // waits. So they are made at each start (there are none after a restore) and, by autovacuum's own rule, while an import comes in.
  const analyze = (tables = "") => db.exec(`analyze ${tables}`).catch((e) => { if (!stopping) log("analyze failed:", e.message); });
  void analyze();
  setInterval(async () => {
    const { rows } = await db.query("select s.relid::regclass::text as t from pg_stat_user_tables s join pg_class c on c.oid = s.relid where s.n_mod_since_analyze > 50 + 0.1 * greatest(c.reltuples, 0)").catch(() => ({ rows: [] }));
    if (rows.length) await analyze(rows.map((r) => r.t).join(", "));
  }, 20_000).unref();
  setInterval(() => db.query("select 1").catch((e) => { if (!stopping) { log("database lost, restarting:", e.message); process.exit(1); } }), 60_000).unref();
}

Object.assign(process.env, {
  NODE_ENV: "production", PORT: String(settings.port), HOSTNAME: "127.0.0.1", NEXT_MANUAL_SIG_HANDLE: "true", NEXT_TELEMETRY_DISABLED: "1",
  CTT_LOCAL: "1", CTT_SOLO: settings.shared ? "" : "1", TRACKER_KEYS: `${settings.owner}:${keyHash}`,
  DATABASE_URL: settings.databaseUrl ?? "", POSTGRES_URL: "",
  ...(settings.tooling ? { TRACKER_TOOLING: settings.tooling } : {}),
});
createRequire(import.meta.url)("./web/server.js");
for (let i = 0; i < 240 && !stopping; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${settings.port}/api/whoami`, { headers: { authorization: `Bearer ${settings.key}` } });
    if (r.ok) { ready = true; log(`ready: version ${version}, port ${settings.port}`); break; }
  } catch { /* not listening yet */ }
  await new Promise((r) => setTimeout(r, 250));
}
if (ready && settings.auto) keepUpdated(version, settings, startedWith, log);
if (!ready && !stopping) { log("the app did not start"); await stop(1); }
