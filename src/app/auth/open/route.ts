import { COOKIE, authForKey, cookieOptions, isViewCredential, viewCredential, viewForbidden } from "@/lib/auth";
import { skipsSignIn } from "@/lib/local";
import { redeemOpenCode } from "@/lib/open-code";
import { NO_STORE, failed, seeOther } from "@/lib/route";

export async function GET(req: Request) {
  if (viewCredential(req.headers)) return viewForbidden();
  try {
    const key = await redeemOpenCode(new URL(req.url).searchParams.get("code") ?? "");
    if (!key || isViewCredential(key) || !(await authForKey(key))) return seeOther("/login", NO_STORE);
    const res = seeOther("/", NO_STORE);
    if (skipsSignIn(req.headers, "GET", false)) return res; // no cookie needed, and other apps on 127.0.0.1 would see it
    res.cookies.set(COOKIE, key, cookieOptions(req.headers));
    return res;
  } catch (e) {
    return failed(e, "sign-in failed"); // 503 + retry-after when the database is down
  }
}
