// Tracker keys: parsing TRACKER_KEYS, the people table, the key cache and the route guards.
import { createHash, timingSafeEqual } from "node:crypto";
import { dbConfigured, isUnreachable, query } from "./db";
import { json } from "./errors";
import { isLocal, skipsSignIn } from "./local";
import { unknownNames, type Viewer } from "./scope";
import { ttlCache } from "./ttl-cache";

export type Role = "admin" | "member";
export type Scope = "all" | "account" | "own";
export type Person = { id: string; name: string; role: Role; scope: Scope };

export const COOKIE = "ctt_key";
export const COOKIE_DAYS = 365;
export const cookieOptions = (h: Headers) => ({
  maxAge: COOKIE_DAYS * 86_400,
  path: "/",
  sameSite: "lax" as const,
  httpOnly: false, // the install page reads it
  // The npm package is opened at http://127.0.0.1, where Safari drops secure cookies, and at its https address when it is shared.
  secure: process.env.NODE_ENV === "production" && (!isLocal() || /^https\b/i.test(h.get("x-forwarded-proto") ?? "")),
});

const KEY_TTL = 60_000;

export const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** TRACKER_KEYS = "id:sha256hex,id2:hex". A piece without a colon keeps the old split (id = all but the last char). */
export function keyTable(raw = process.env.TRACKER_KEYS): [string, string][] {
  return (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean).map((p) => {
    const i = p.indexOf(":");
    return i < 0 ? [p.slice(0, -1), p] : [p.slice(0, i), p.slice(i + 1).toLowerCase()];
  });
}

/** The first person in TRACKER_KEYS is the admin. */
export function envPerson(id: string): Person {
  const role: Role = id === keyTable()[0]?.[0] ? "admin" : "member";
  const scope: Scope = id === "ci" ? "own" : "all";
  return { id, name: id.charAt(0).toUpperCase() + id.slice(1), role, scope };
}

type Row = { id: string; name: string; role: string | null; scope: string | null; revoked_at?: unknown };
const toPerson = (r: Row): Person => ({
  id: r.id,
  name: r.name,
  role: r.role === "admin" ? "admin" : "member",
  scope: r.scope === "own" ? "own" : r.scope === "account" ? "account" : "all",
});

let seeded: Promise<void> | null = null;
export const resetSeed = () => { seeded = null; };
/** Once per process: an empty people table is filled from TRACKER_KEYS. */
export function ensureSeeded(): Promise<void> {
  seeded ??= (async () => {
    const [{ n }] = await query<{ n: number }>("select count(*)::int as n from people", [], "main");
    if (n > 0) return;
    for (const [id, hash] of keyTable()) {
      const p = envPerson(id);
      await query("insert into people (id, name, key_hash, role, scope) values ($1,$2,$3,$4,$5) on conflict do nothing", [id, p.name, hash.toLowerCase(), p.role, p.scope], "main");
    }
  })().catch((e) => { seeded = null; throw e; });
  return seeded;
}

/** Display names by person id; an own-mode viewer sees only itself plus anonymised others. */
export async function personNames(viewer: Viewer | null): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  for (const [id] of keyTable()) names[id] = envPerson(id).name;
  if (dbConfigured()) {
    try {
      await ensureSeeded();
      for (const r of await query<{ id: string; name: string }>("select id, name from people")) names[r.id] = r.name;
    } catch (e) {
      if (!isUnreachable(e)) throw e;
    }
  }
  if (viewer?.mode !== "own") return names;
  const out: Record<string, string> = viewer.id in names ? { [viewer.id]: names[viewer.id] } : {};
  return { ...out, ...unknownNames(viewer) };
}

async function storedPerson(hash: string, envId: string | undefined): Promise<Person | null> {
  await ensureSeeded();
  const [row] = await query<Row>("select id, name, role, scope, revoked_at from people where key_hash = $1", [hash]);
  if (row) return row.revoked_at ? null : toPerson(row);
  if (envId === undefined) return null;
  // the id exists under another key: this env key was regenerated or revoked
  const taken = await query("select 1 from people where id = $1", [envId]);
  return taken.length ? null : envPerson(envId);
}

async function lookupKey(hash: string): Promise<Person | null> {
  const envId = keyTable().find(([, h]) => safeEqual(h.toLowerCase(), hash))?.[0];
  if (!dbConfigured()) return envId === undefined ? null : envPerson(envId);
  try {
    const person = await storedPerson(hash, envId);
    if (envId === undefined) return person;
    lastKnown.drop(hash);
    return await lastKnown(hash, async () => person);
  } catch (e) {
    if (!isUnreachable(e)) throw e;
    keyCache.drop(hash); // asked again at the next request, so the rights below end with the outage
    // A key of TRACKER_KEYS that was not seen here yet gets the least: it may have been limited or revoked in the meantime.
    return envId === undefined ? null : lastKnown(hash, async () => ({ ...envPerson(envId), role: "member", scope: "own" }));
  }
}

const keyCache = ttlCache<Person | null>(KEY_TTL);
/** What the database last said about a key of TRACKER_KEYS (null: refused), for when it cannot be reached. */
const lastKnown = ttlCache<Person | null>(Infinity);
export function resetAuthCaches() {
  keyCache.clear();
  lastKnown.clear();
  resetSeed();
}

/** A revoke can take up to a minute on another server instance. */
export async function authForKey(key: string | null | undefined): Promise<Person | null> {
  const k = key?.trim();
  if (!k) return null;
  const hash = sha256Hex(k);
  const p = await keyCache(hash, () => lookupKey(hash));
  if (!p) keyCache.drop(hash); // misses are not kept
  return p;
}

export function authFromBearer(req: Request): Promise<Person | null> {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  return m ? authForKey(m[1]) : Promise.resolve(null);
}

export function keyFromCookieHeader(header: string | null | undefined): string | null {
  const piece = (header ?? "").split(";").map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`));
  if (piece === undefined) return null;
  try { return decodeURIComponent(piece.slice(COOKIE.length + 1)); } catch { return null; }
}

/** The owner, without a key, when `skipsSignIn` allows it. */
export async function localOwner(h: Headers, method = "GET", strict = false): Promise<Person | null> {
  const id = keyTable()[0]?.[0];
  if (!id || !skipsSignIn(h, method, strict)) return null;
  await ensureSeeded();
  return personById(id);
}

export async function authFromRequest(req: Request): Promise<Person | null> {
  return (await authFromBearer(req)) ?? (await authForKey(keyFromCookieHeader(req.headers.get("cookie")))) ?? localOwner(req.headers, req.method, true);
}
export const personForKey = async (key: string | null | undefined) => (await authForKey(key))?.id ?? null;
export const personFromBearer = async (req: Request) => (await authFromBearer(req))?.id ?? null;
export const personFromRequest = async (req: Request) => (await authFromRequest(req))?.id ?? null;

export async function personById(id: string): Promise<Person | null> {
  const [row] = await query<Row>("select id, name, role, scope, revoked_at from people where id = $1", [id]);
  return !row || row.revoked_at ? null : toPerson(row);
}

const deny = (status: number, error: string, noStore: boolean) =>
  json({ error }, status, noStore ? { "cache-control": "no-store" } : {});

export async function requirePerson(req: Request, noStore = true): Promise<{ person: Person } | { response: Response }> {
  const person = await authFromRequest(req);
  return person ? { person } : { response: deny(401, "unauthorized", noStore) };
}
export async function requireAdmin(req: Request): Promise<{ person: Person } | { response: Response }> {
  const r = await requirePerson(req);
  if ("response" in r) return r;
  return r.person.role === "admin" ? r : { response: deny(403, "forbidden", true) };
}
