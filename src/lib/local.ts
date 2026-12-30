// The npm package runs this app on the owner's own PC with a built-in database (PGlite). npm/server.mjs opens it,
// leaves it on globalThis (the proxy and the routes are separate bundles in one process) and sets the CTT_* variables.
import type { Queryable } from "./db";

export interface LocalDb extends Queryable {
  /** Runs alone: every other query waits until fn is done. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

export const localDb = (): LocalDb | null => (globalThis as { __cttLocalDb?: LocalDb }).__cttLocalDb ?? null;

/** Running from the npm package: one owner, so no People page and no install commands. */
export const isLocal = () => process.env.CTT_LOCAL === "1";

const LOOPBACK = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const THIS_PC = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;

/**
 * Whether this request may skip the sign-in: only on a package that no other PC joined (CTT_SOLO), opened on this PC itself.
 * The Host check stops other sites that point their own name at 127.0.0.1. A proxy such as Tailscale Serve passes on whatever Host
 * its visitor sent, but puts the visitor's address in X-Forwarded-For; for a direct request Next fills in this PC's own.
 * `strict` (every API route) also refuses requests sent by another site or another localhost app, and writes without an Origin.
 */
export function skipsSignIn(h: Headers, method: string, strict: boolean): boolean {
  if (process.env.CTT_SOLO !== "1") return false;
  const host = h.get("host") ?? "", from = h.get("x-forwarded-for");
  if (!LOOPBACK.test(host) || (from !== null && !THIS_PC.test(from))) return false;
  if (!strict) return true;
  const origin = h.get("origin");
  if (origin !== null) return origin === `http://${host}`;
  const site = h.get("sec-fetch-site");
  return (method === "GET" || method === "HEAD") && (site === null || site === "same-origin" || site === "none");
}
