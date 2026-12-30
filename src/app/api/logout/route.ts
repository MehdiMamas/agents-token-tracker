import { COOKIE, keyFromCookieHeader, VIEW_SESSION_PREFIX } from "@/lib/auth";
import { seeOther } from "@/lib/route";
import { endViewSession } from "@/lib/view-session";

export async function POST(req: Request) {
  const session = keyFromCookieHeader(req.headers.get("cookie"));
  if (session?.startsWith(VIEW_SESSION_PREFIX)) {
    await endViewSession(session).catch(() => {}); // always clear the cookie, even if offline
  }
  const res = seeOther("/login");
  res.cookies.delete(COOKIE);
  return res;
}
