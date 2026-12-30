import { NO_STORE, safeNext, seeOther } from "@/lib/route";
import { startViewSession } from "@/lib/view-session";
import { COOKIE, authForKey, cookieOptions, isViewCredential, VIEW_SESSION_PREFIX } from "@/lib/auth";

export async function POST(req: Request) {
  try {
    const form = await req.formData().catch(() => null);
    const key = String(form?.get("key") ?? "").trim();
    const next = String(form?.get("next") ?? "");
    const p = isViewCredential(key) && key.startsWith(VIEW_SESSION_PREFIX) ? null : await authForKey(key);
    if (!p) return seeOther("/login?error=1");
    if (p.viewOnly) {
      const session = await startViewSession(key);
      if (!session) return seeOther("/login?error=1", NO_STORE);
      const res = seeOther("/", NO_STORE);
      res.cookies.set(COOKIE, session, { ...cookieOptions(req.headers), httpOnly: true });
      return res;
    }
    const res = seeOther(safeNext(req, next));
    res.cookies.set(COOKIE, key, cookieOptions(req.headers));
    return res;
  } catch {
    return seeOther("/login?error=down");
  }
}
