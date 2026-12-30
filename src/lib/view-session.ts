import { COOKIE_DAYS, sha256Hex, VIEW_SESSION_PREFIX } from "./auth";
import { query } from "./db";
import { newKey } from "./people";

// A sign-in issues a separate opaque cookie. Neither credential is stored in plaintext.
export async function startViewSession(key: string) {
  const session = VIEW_SESSION_PREFIX + newKey();
  await query("delete from view_sessions where expires_at <= now()", [], "main");
  const rows = await query(
    `insert into view_sessions (session_hash, key_hash, expires_at)
     select $1, key_hash, now() + $3 * interval '1 day' from view_keys where key_hash = $2 returning 1`,
    [sha256Hex(session), sha256Hex(key), COOKIE_DAYS], "main");
  return rows.length ? session : null;
}

export async function endViewSession(session: string) {
  await query("delete from view_sessions where session_hash = $1", [sha256Hex(session)], "main");
}
