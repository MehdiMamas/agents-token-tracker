// People who may sign in: key generation and the admin edits. Only the key's SHA-256 is stored.
import { randomBytes } from "node:crypto";
import { ensureSeeded, sha256Hex, type Role, type Scope } from "./auth";
import { dropCards } from "./card-cache";
import { query } from "./db";
import { clearTtlCaches } from "./ttl-cache";

export const newKey = () => randomBytes(32).toString("hex");
export const slugFromName = (name: string) =>
  name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "person";
export const isRole = (v: unknown): v is Role => v === "admin" || v === "member";
export const isScope = (v: unknown): v is Scope => v === "all" || v === "account" || v === "own";

type Done = { ok: true; person: { id: string; name: string; role: string; scope: string; created_at: unknown; revoked_at: unknown }; key?: string };
type Fail = { ok: false; status: 404 | 409; error: string };
const NO_SUCH = { ok: false, status: 404, error: "no such person" } as const;

export async function addPerson(name: string, role: Role, scope: Scope) {
  const base = slugFromName(name);
  const key = newKey();
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const ins = await query("insert into people (id, name, key_hash, role, scope) values ($1,$2,$3,$4,$5) on conflict (id) do nothing returning id, created_at", [id, name, sha256Hex(key), role, scope], "main");
    if (ins.length) { clearTtlCaches(); return { person: { id, name, role, scope, created_at: ins[0].created_at, revoked_at: null }, key }; }
  }
}

const otherAdmin = async (id: string) =>
  (await query("select 1 from people where role = 'admin' and revoked_at is null and id <> $1 limit 1", [id], "main")).length > 0;

export async function editPerson(id: string, patch: { name?: string; role?: Role; scope?: Scope }): Promise<Done | Fail> {
  await ensureSeeded();
  const [cur] = await query<{ id: string; name: string; role: string; scope: string; revoked_at: unknown; created_at: unknown }>("select * from people where id = $1", [id], "main");
  if (!cur) return NO_SUCH;
  const role = patch.role ?? cur.role;
  if (cur.role === "admin" && role !== "admin" && !cur.revoked_at && !(await otherAdmin(id))) return { ok: false, status: 409, error: "cannot demote the last admin" };
  const name = patch.name ?? cur.name, scope = patch.scope ?? cur.scope;
  // Demotion must end the key and its sessions even if the person is promoted again.
  await query(
    `with changed as (
       update people set name = $2, role = $3, scope = $4 where id = $1 returning id, role
     ) delete from view_keys where owner in (select id from changed where role <> 'admin')`,
    [id, name, role, scope], "main");
  await dropCards({ person: id });
  return { ok: true, person: { id, name, role, scope, created_at: cur.created_at, revoked_at: cur.revoked_at } };
}

export async function regenerateKey(id: string): Promise<Done | Fail> {
  const key = newKey();
  const [row] = await query<{ id: string; name: string; role: string; scope: string; created_at: unknown; revoked_at: unknown }>(
    `with changed as (
       update people set key_hash = $2, revoked_at = null where id = $1 returning id, name, role, scope, created_at, revoked_at
     ), removed as (delete from view_keys where owner in (select id from changed))
     select * from changed`, [id, sha256Hex(key)], "main");
  if (!row) return NO_SUCH;
  clearTtlCaches();
  return { ok: true, person: row, key };
}

export async function revokePerson(id: string): Promise<Done | Fail> {
  await ensureSeeded();
  const [cur] = await query<{ id: string; name: string; role: string; scope: string; revoked_at: unknown; created_at: unknown }>("select * from people where id = $1", [id], "main");
  if (!cur) return NO_SUCH;
  if (cur.role === "admin" && !cur.revoked_at && !(await otherAdmin(id))) return { ok: false, status: 409, error: "cannot revoke the last admin" };
  const [row] = await query<{ revoked_at: unknown }>(
    `with changed as (
       update people set revoked_at = coalesce(revoked_at, now()) where id = $1 returning id, revoked_at
     ), removed as (delete from view_keys where owner in (select id from changed))
     select revoked_at from changed`, [id], "main");
  await dropCards({ person: id });
  clearTtlCaches();
  return { ok: true, person: { id: cur.id, name: cur.name, role: cur.role, scope: cur.scope, created_at: cur.created_at, revoked_at: row.revoked_at } };
}

/** The people list for the admin page: never the key hash. */
export async function listPeople() {
  await ensureSeeded();
  return query<{ id: string; name: string; role: string; scope: string; created_at: string; revoked_at: string | null }>(
    "select id, name, role, scope, created_at, revoked_at from people order by created_at, id", [], "main");
}

export async function personExists(id: string): Promise<boolean> {
  return (await query("select 1 from people where id = $1", [id], "main")).length > 0;
}
