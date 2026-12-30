// Filter view-only methods before dispatch, including paths without an API handler.
// The handlers still authenticate each request and check the policy themselves.
import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, authForKey, keyFromCookieHeader, localOwner, viewCredential, viewForbidden } from "@/lib/auth";
import { canViewApi } from "@/lib/view-rules";

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const view = viewCredential(req.headers);
  if (pathname.startsWith("/api/")) {
    if (view && !canViewApi(req.method, pathname)) return viewForbidden();
    return NextResponse.next();
  }
  if (pathname === "/auth/open") return view ? viewForbidden() : NextResponse.next();
  if (view && (!["GET", "HEAD"].includes(req.method) || !["/", "/history", "/spend", "/quality", "/machines", "/devices", "/sources", "/login"].includes(pathname))) return viewForbidden();

  const key = keyFromCookieHeader(req.headers.get("cookie"));
  if ((view || key) && (await authForKey(view || key))) return NextResponse.next();
  if (!view && await localOwner(req.headers)) return pathname === "/login" ? NextResponse.redirect(new URL("/", req.url)) : NextResponse.next();
  let res: NextResponse;
  if (pathname === "/login") res = NextResponse.next();
  else {
    const url = new URL("/login", req.url);
    if (!view && pathname + search !== "/") url.searchParams.set("next", pathname + search);
    res = NextResponse.redirect(url);
  }
  if (!view && key !== null) res.cookies.delete(COOKIE);
  return res;
}

export const config = { matcher: "/((?!_next/|favicon.ico|robots.txt|manifest.webmanifest$|icon$|apple-icon$).*)" };
