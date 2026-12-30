// Pages need a valid ctt_key cookie; /api, /auth/open and static files never pass here (v4 SpecAuth2).
import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, authForKey, keyFromCookieHeader, localOwner } from "@/lib/auth";

export async function proxy(req: NextRequest) {
  const key = keyFromCookieHeader(req.headers.get("cookie"));
  if (key && (await authForKey(key))) return NextResponse.next();
  const { pathname, search } = req.nextUrl;
  if (await localOwner(req.headers)) return pathname === "/login" ? NextResponse.redirect(new URL("/", req.url)) : NextResponse.next();
  let res: NextResponse;
  if (pathname === "/login") res = NextResponse.next();
  else {
    const url = new URL("/login", req.url);
    if (pathname + search !== "/") url.searchParams.set("next", pathname + search);
    res = NextResponse.redirect(url);
  }
  if (key !== null) res.cookies.delete(COOKIE);
  return res;
}

export const config = { matcher: "/((?!api/|auth/open|_next/|favicon.ico|robots.txt|manifest.webmanifest$|icon$|apple-icon$).*)" };
