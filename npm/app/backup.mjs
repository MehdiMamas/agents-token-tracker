// Backups as gzipped JSON lines, not database files: they load into any later version of the built-in database.
import { createReadStream, createWriteStream, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { createGunzip, createGzip } from "node:zlib";

const FORMAT = "claude-token-tracker-backup";
const SKIP = ["schema_version", "card_cache", "open_codes"]; // rebuilt by the app
const q = (name) => `"${name.replaceAll('"', '""')}"`;
const tables = async (c) => (await c.query("select tablename as t from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.t).filter((t) => !SKIP.includes(t));

/** Line 1: {format, ...info}. Then {"table": name} followed by that table's rows. Everything comes from one moment. */
export async function backup(db, file, info) {
  mkdirSync(dirname(file), { recursive: true });
  const part = file + ".part";
  let rows = 0;
  async function* text(tx) {
    yield JSON.stringify({ format: FORMAT, v: 1, at: new Date().toISOString(), ...info }) + "\n";
    for (const t of await tables(tx)) {
      yield JSON.stringify({ table: t }) + "\n";
      await tx.query(`declare c no scroll cursor for select row_to_json(x)::text as j from ${q(t)} x`);
      for (;;) {
        const got = (await tx.query("fetch 2000 from c")).rows;
        if (!got.length) break;
        rows += got.length;
        yield got.map((r) => r.j).join("\n") + "\n";
      }
      await tx.query("close c");
    }
  }
  try {
    // pipeline() ends all of it when the file cannot be written. Waiting for a full disk in here would stop every other query too.
    await db.transaction((tx) => pipeline(text(tx), createGzip(), createWriteStream(part, { mode: 0o600 })));
    renameSync(part, file);
  } catch (e) {
    try { rmSync(part, { force: true }); } catch { /* the first error says why */ }
    throw e;
  }
  return { file, rows };
}

async function* lines(file) {
  const src = createReadStream(file), gun = createGunzip(), text = new StringDecoder("utf8");
  src.on("error", (e) => gun.destroy(e)); // pipe() does not pass errors on
  let rest = "";
  try {
    for await (const chunk of src.pipe(gun)) {
      const parts = (rest + text.write(chunk)).split("\n");
      rest = parts.pop();
      yield* parts;
    }
  } catch (e) { throw new Error(`the backup cannot be read: ${e.message}`); }
  if (rest) yield rest;
}

function readInfo(line) {
  let info = null;
  try { info = JSON.parse(line); } catch { /* reported below */ }
  if (info?.format !== FORMAT || info.v !== 1) throw new Error("this file is not an Agent Token Tracker backup");
  return info;
}

/** Reads a backup to its end without loading it, and throws when it is not whole. `pcs`: the computers it has usage from. */
export async function inspect(file) {
  let info = null, table = null;
  const pcs = [];
  for await (const line of lines(file)) {
    if (!line) continue;
    if (!info) info = readInfo(line);
    else if (line.startsWith('{"table":')) table = JSON.parse(line).table;
    else if (table === "pcs") pcs.push(JSON.parse(line).pc);
  }
  if (!info) throw new Error("the backup is empty");
  return { info, pcs: pcs.filter((pc) => !pc.startsWith("ci:")) };
}

/** Replaces every row with the backup's, or changes nothing when any line fails. The tables must exist. `last(tx, info)` belongs to it. Returns the info line. */
export async function restore(db, file, last = () => {}) {
  let info = null, rows = 0;
  await db.transaction(async (tx) => {
    const known = await tables(tx);
    let table = null, cols = null, pending = [];
    const flush = async () => {
      if (!pending.length) return;
      const list = cols.map(q).join(", ");
      await tx.query(`insert into ${q(table)} (${list}) select ${list} from json_populate_recordset(null::${q(table)}, $1::json)`, [`[${pending.join(",")}]`]);
      rows += pending.length;
      pending = [];
    };
    for await (const line of lines(file)) {
      if (!line) continue;
      if (!info) {
        info = readInfo(line);
        await tx.query(`truncate ${known.map(q).join(", ")} restart identity cascade`);
      } else if (line.startsWith('{"table":')) {
        await flush();
        table = JSON.parse(line).table;
        cols = null;
        if (!known.includes(table)) table = null; // a table this version no longer has
      } else if (table) {
        if (!cols) {
          const have = (await tx.query("select column_name as c from information_schema.columns where table_schema = 'public' and table_name = $1", [table])).rows.map((r) => r.c);
          cols = Object.keys(JSON.parse(line)).filter((c) => have.includes(c));
        }
        pending.push(line);
        if (pending.length >= 500) await flush();
      }
    }
    if (!info) throw new Error("the backup is empty");
    await flush();
    const serial = await tx.query("select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and column_default like 'nextval(%'");
    for (const { t, c } of serial.rows) await tx.query(`select setval(pg_get_serial_sequence('${t}', '${c}'), greatest(coalesce(max(${q(c)}), 0), 1)) from ${q(t)}`);
    await tx.query("delete from card_cache");
    await last(tx, info);
  });
  return { info, rows };
}
