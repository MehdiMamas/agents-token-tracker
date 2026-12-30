// Shared bits of the thin routes: Bearer guard, JSON body, and the error-to-response map for uploads (v4 SpecApi2, SpecApi5).
import { NextResponse } from "next/server";
import { personFromBearer, personFromRequest, requireAdmin, viewCredential, viewForbidden } from "./auth";
import { isUnreachable, dbUnavailableResponse } from "./db";
import { BadRequest, Forbidden, json } from "./errors";
import { isLocal } from "./local";

export const NO_STORE = { "cache-control": "no-store" };
export const invalidKey = () => json({ error: "invalid key" }, 401);

/** A Bearer-only guard: the person's id, or the 401 to return. */
export async function bearerPerson(req: Request): Promise<{ person: string } | { response: Response }> {
  if (viewCredential(req.headers)) return { response: viewForbidden() };
  const person = await personFromBearer(req);
  return person ? { person } : { response: invalidKey() };
}
/** Bearer or cookie. */
export async function anyPerson(req: Request): Promise<{ person: string } | { response: Response }> {
  if (viewCredential(req.headers)) return { response: viewForbidden() };
  const person = await personFromRequest(req);
  return person ? { person } : { response: invalidKey() };
}
export { requireAdmin };
/** An admin who may change people. Nobody may in the npm package: it has one owner and no page that would show the others. */
export async function requirePeopleAdmin(req: Request): ReturnType<typeof requireAdmin> {
  const who = await requireAdmin(req);
  if ("response" in who || !isLocal()) return who;
  return { response: json({ error: "this dashboard has one owner; other computers join it with the join command that share prints on this one" }, 403, NO_STORE) };
}

/** The plugin splits uploads at 3.5 MB (MAX_BODY_BYTES in tracker.py); 5 MB leaves room above it. */
export const MAX_BODY_BYTES = 5_000_000;
const tooBig = () => json({ error: "body too large" }, 413);

/** The parsed JSON body, or the 400 / 413 to return. The size is checked before parsing: the header first, then the bytes read. */
export async function readJson(req: Request): Promise<{ body: unknown } | { response: Response }> {
  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) return { response: tooBig() };
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  try {
    for (;;) {
      const r = await reader?.read();
      if (!r || r.done) break;
      n += r.value.byteLength;
      if (n > MAX_BODY_BYTES) { await reader?.cancel(); return { response: tooBig() }; }
      chunks.push(r.value);
    }
    return { body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch { return { response: json({ error: "invalid JSON" }, 400) }; }
}

/** 400 / 403 with the error's text, 503 when the database is down, else a plain 500 with `fallback` as the text. */
export function failed(e: unknown, fallback: string, h?: Record<string, string>): Response {
  if (e instanceof BadRequest) return json({ error: e.message }, 400, h);
  if (e instanceof Forbidden) return json({ error: e.message }, 403, h);
  if (isUnreachable(e)) return dbUnavailableResponse(e);
  console.error(fallback, e instanceof Error ? e.message : e);
  return json({ error: fallback }, 500, h);
}

const first = (list: string | null) => list?.split(",")[0].trim() || null;
/** This site as the person addressed it. In the npm package and behind a proxy, req.url has the server's own address instead. */
export function siteOf(h: Headers, url = "http://localhost"): string {
  const host = first(h.get("x-forwarded-host")) ?? h.get("host");
  return host ? `${first(h.get("x-forwarded-proto")) ?? (host.startsWith("localhost") ? "http" : "https")}://${host}` : new URL(url).origin;
}

/** The full address of `next` when it is a page of this site, else of the front page. */
export function safeNext(req: Request, next: string): string {
  const site = siteOf(req.headers, req.url);
  try {
    const u = new URL(next, site);
    if (next.startsWith("/") && u.origin === new URL(site).origin) return u.href;
  } catch { /* not an address */ }
  return `${site}/`;
}

/** 303 to a fixed path of this site (the browser keeps the host the person used) or to what safeNext returned. */
export const seeOther = (to: string, headers: Record<string, string> = {}) => new NextResponse(null, { status: 303, headers: { ...headers, location: to } });
