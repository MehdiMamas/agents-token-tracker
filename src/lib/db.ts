import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import { inHeavy } from "./gate";
import { localDb } from "./local";
import { SCHEMA, SCHEMA_VERSION_DDL, schemaHash } from "./schema";

/** Anything with pg's query(): a pg Pool or Client, or PGlite in tests. */
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export class DbUnavailable extends Error {}

const NET_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN"]);

/** Connection, auth and "database missing" failures, by network code, SQLSTATE class or message (SpecApi6). */
export function isUnreachable(e: unknown): boolean {
  if (e instanceof DbUnavailable) return true;
  if (!(e instanceof Error)) return false;
  const code = (e as { code?: unknown }).code;
  if (typeof code === "string" && (NET_CODES.has(code) || code === "53300" || /^(08|28|3D|57P0)/.test(code))) return true;
  if ((e as { sourceError?: unknown }).sourceError) return true;
  const parts = (e as { errors?: unknown }).errors; // pg wraps several failed addresses in an AggregateError
  if (Array.isArray(parts) && parts.some(isUnreachable)) return true;
  return /error connecting to database|fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|Connection terminated|timeout exceeded when trying to connect/i.test(e.message);
}

/** JSON 503 for API routes when the database is down; any other error is rethrown. */
export function dbUnavailableResponse(e: unknown): Response {
  if (!isUnreachable(e)) throw e;
  console.error("database unavailable", e);
  return Response.json(
    { error: "database not connected", detail: e instanceof Error ? e.message : String(e) },
    { status: 503, headers: { "retry-after": "300" } },
  );
}

type Which = "main" | "cache";
const pools: Partial<Record<Which, pg.Pool>> = {};

/** Aiven free plan: max_connections 20, about 17 usable. `pnpm budget` checks every instance's pools fit in it. */
export const CONNECTIONS = { max: 20, reserved: 3 };
export const POOL_MAX = { main: 2, cache: 1 } as const;
/**
 * Every statement gets a limit, so one runaway query cannot hold a connection (and the 1 GB of free-plan disk and memory) for minutes.
 * "cache" runs the reads (budget: 2 s each), "main" the heavy computes and writes.
 */
export function poolOptions(which: Which) {
  return {
    max: POOL_MAX[which],
    idleTimeoutMillis: which === "main" ? 5_000 : 2_000,
    connectionTimeoutMillis: 120_000, // queue for a free slot instead of failing
    statement_timeout: which === "main" ? 60_000 : 15_000,
    idle_in_transaction_session_timeout: 30_000,
  };
}

/**
 * Aiven free plan has no PgBouncer and about 17 usable connections shared by every instance, so each instance
 * keeps 3 clients at most: "main" (2: heavy computes and transactions) and "cache" (1: every other query).
 */
export function getPool(which: Which = "cache"): pg.Pool {
  const existing = pools[which];
  if (existing) return existing;
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw new DbUnavailable("DATABASE_URL is not set");
  const ca = process.env.DATABASE_CA;
  let connectionString = url;
  if (ca) {
    // pg lets sslmode in the URL override the ssl option, so drop it when we pin the CA.
    const u = new URL(url);
    u.searchParams.delete("sslmode");
    connectionString = u.toString();
  }
  const pool = new pg.Pool({
    connectionString,
    ...(ca ? { ssl: { ca, rejectUnauthorized: true } } : {}),
    ...poolOptions(which),
  });
  pool.on("error", (e) => console.error("database pool error", e));
  attachDatabasePool(pool); // closes idle clients before Vercel suspends the instance
  return (pools[which] = pool);
}

let schemaReady: Promise<void> | null = null;

/**
 * Creates or upgrades every table. Idempotent, no transaction: instances starting together may run it at once.
 * A stored hash of SCHEMA lets later cold starts return after one query. Without `db` it uses the pool and runs once per process.
 */
export async function ensureSchema(db?: Queryable): Promise<void> {
  const run = async (c: Queryable) => {
    const hash = schemaHash();
    try {
      const r = await c.query("select hash from schema_version where id = 1");
      if (r.rows[0]?.hash === hash) return;
    } catch (e) {
      // 42P01: schema_version does not exist yet (first run); anything else is a real failure.
      if ((e as { code?: unknown }).code !== "42P01") throw e;
    }
    for (const stmt of SCHEMA) await c.query(stmt);
    await c.query(SCHEMA_VERSION_DDL);
    await c.query("insert into schema_version (id, hash) values (1, $1) on conflict (id) do update set hash = excluded.hash", [hash]);
  };
  if (db) return run(db);
  schemaReady ??= run(localDb() ?? getPool()).catch((e) => {
    schemaReady = null; // next call retries
    throw e;
  });
  return schemaReady;
}

let testDb: Queryable | null = null;
/** Tests only: route every query() to this database (PGlite) instead of a pool. */
export function setTestDb(db: Queryable | null): void {
  testDb = db;
}

const TOO_MANY_CONNECTIONS = "53300";
const RETRY_TOTAL_MS = 240_000;

/** Retries "too many connections": 250 ms doubling to a 2 s cap, 0-50% jitter, giving up after 4 minutes. */
async function retryTooMany<T>(run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  for (let base = 250; ; base = Math.min(base * 2, 2000)) {
    const delay = Math.round(base * (1 + Math.random() * 0.5));
    try {
      return await run();
    } catch (e) {
      if ((e as { code?: unknown }).code !== TOO_MANY_CONNECTIONS || Date.now() - started + delay > RETRY_TOTAL_MS) throw e;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

/** One statement; creates the schema first. Connection failures surface as DbUnavailable (see isUnreachable). */
export async function query<T = Record<string, unknown>>(text: string, params: unknown[] = [], which: Which = inHeavy() ? "main" : "cache"): Promise<T[]> {
  if (testDb) return (await testDb.query(text, params)).rows as T[];
  const local = localDb();
  if (local) {
    await ensureSchema();
    return (await local.query(text, params)).rows as T[];
  }
  try {
    return await retryTooMany(async () => {
      await ensureSchema();
      return (await getPool(which).query(text, params)).rows as T[];
    });
  } catch (e) {
    throw isUnreachable(e) && !(e instanceof DbUnavailable) ? new DbUnavailable("Database unreachable", { cause: e }) : e;
  }
}

/** True when there is a database (local or by URL; TRACKER_KEYS is then not the only login). */
export const dbConfigured = () => !!(localDb() || process.env.DATABASE_URL || process.env.POSTGRES_URL);

/** Runs fn inside one transaction on one connection (the "main" pool); fn gets a query function. */
export async function withTx<T>(fn: (q: <R = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T> {
  const run = async (c: Queryable): Promise<T> => {
    await c.query("BEGIN");
    try {
      const out = await fn(async <R,>(text: string, params: unknown[] = []) => (await c.query(text, params)).rows as R[]);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    }
  };
  if (testDb) return run(testDb);
  const local = localDb();
  if (local) {
    await ensureSchema();
    // One shared connection: a plain BEGIN would take other requests' queries into this transaction.
    return local.transaction((tx) => fn(async <R,>(text: string, params: unknown[] = []) => (await tx.query(text, params)).rows as R[]));
  }
  try {
    await ensureSchema();
    const c = await getPool("main").connect();
    try {
      return await run(c);
    } finally {
      c.release();
    }
  } catch (e) {
    throw isUnreachable(e) && !(e instanceof DbUnavailable) ? new DbUnavailable("Database unreachable", { cause: e }) : e;
  }
}

/** Several statements in one transaction on one connection (the "main" pool). Returns each statement's rows. */
export const transaction = <T = Record<string, unknown>>(stmts: [string, unknown[]][]): Promise<T[][]> =>
  withTx(async (q) => {
    const out: T[][] = [];
    for (const [text, params] of stmts) out.push(await q<T>(text, params));
    return out;
  });
