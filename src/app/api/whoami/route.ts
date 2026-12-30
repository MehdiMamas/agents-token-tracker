import { COOKIE, authFromRequest, keyFromCookieHeader, viewCredential } from "@/lib/auth";
import { json } from "@/lib/errors";
import { NO_STORE } from "@/lib/route";

export async function GET(req: Request) {
  const p = await authFromRequest(req);
  if (p) return json({ person: p.id, name: p.name, role: p.role, scope: p.scope }, 200, NO_STORE);
  const headers: Record<string, string> = {};
  if (!viewCredential(req.headers) && keyFromCookieHeader(req.headers.get("cookie"))) headers["set-cookie"] = `${COOKIE}=; Path=/; Max-Age=0`;
  return json({ error: "invalid key" }, 401, headers);
}
