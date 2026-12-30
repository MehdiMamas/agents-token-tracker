import { isOwner, personById, requireAdmin, sha256Hex, VIEW_KEY_PREFIX } from "@/lib/auth";
import { query } from "@/lib/db";
import { json } from "@/lib/errors";
import { newKey } from "@/lib/people";
import { NO_STORE, failed } from "@/lib/route";

// The browser must explicitly request a change. A cross-site form cannot add this header.
async function manage(req: Request) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  if (req.method !== "GET" && req.headers.get("x-ctt-action") !== "view-key") {
    return json({ error: "forbidden" }, 403, NO_STORE);
  }
  const owner = who.person.id;
  try {
    // A full sign-in may be cached on a different server after the admin loses access.
    if (!isOwner(await personById(owner))) return json({ error: "forbidden" }, 403, NO_STORE);
    if (req.method === "GET" || req.method === "HEAD") {
      const rows = await query("select 1 from view_keys where owner = $1", [owner], "main");
      return json({ active: rows.length > 0 }, 200, NO_STORE);
    }
    if (req.method === "DELETE") {
      await query("delete from view_keys where owner = $1", [owner], "main");
      return json({ active: false }, 200, NO_STORE);
    }
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405, NO_STORE);
    const key = VIEW_KEY_PREFIX + newKey();
    const rows = await query(
      "insert into view_keys (owner, key_hash) values ($1, $2) on conflict (owner) do nothing returning owner",
      [owner, sha256Hex(key)], "main");
    return rows.length ? json({ active: true, key }, 201, NO_STORE)
      : json({ error: "a view key already exists" }, 409, NO_STORE);
  } catch (e) {
    return failed(e, "could not manage view access", NO_STORE);
  }
}

export const GET = manage;
export const POST = manage;
export const DELETE = manage;
