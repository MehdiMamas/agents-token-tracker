import { safeNext, seeOther } from "@/lib/route";
import { COOKIE, authForKey, cookieOptions } from "@/lib/auth";

export async function POST(req: Request) {
  try {
    const form = await req.formData().catch(() => null);
    const key = String(form?.get("key") ?? "").trim();
    const next = String(form?.get("next") ?? "");
    const p = await authForKey(key);
    if (!p) return seeOther("/login?error=1");
    const res = seeOther(safeNext(req, next));
    res.cookies.set(COOKIE, key, cookieOptions(req.headers));
    return res;
  } catch {
    return seeOther("/login?error=down");
  }
}
