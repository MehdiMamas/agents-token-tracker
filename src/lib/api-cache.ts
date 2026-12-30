// JSON responses for stored cards: cache headers, ETag and 304 (v4 HelperBranches7, SpecApi7).
import { createHash } from "node:crypto";
import type { Card } from "./card-cache";

export const READ_CACHE = "private, max-age=60, stale-while-revalidate=300";
type Opts = { req?: Request; etag?: boolean; cache?: string | null };

export function cardJson(card: Card, opts: Opts = {}): Response {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (card.stale) return new Response(card.body, { status: 200, headers: { ...headers, "cache-control": "no-store", "x-card-stale": "1" } });
  if (opts.cache !== null) headers["cache-control"] = opts.cache ?? READ_CACHE;
  if (opts.etag) {
    const tag = `"${createHash("sha1").update(card.body).digest("base64url")}"`;
    headers.etag = tag;
    const sent = (opts.req?.headers.get("if-none-match") ?? "").split(",").map((s) => s.trim().replace(/^W\//, ""));
    if (sent.includes(tag)) return new Response(null, { status: 304, headers });
  }
  return new Response(card.body, { status: 200, headers });
}

export const cachedJson = (data: unknown, opts: Opts = {}) => cardJson({ body: JSON.stringify(data), stale: false }, opts);
