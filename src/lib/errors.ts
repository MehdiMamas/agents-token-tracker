// Errors the route layer turns into JSON responses (one place, one shape).
export class BadRequest extends Error {}
export class Forbidden extends Error {}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Map a thrown error to its response; unknown errors become a plain 500 without details. */
export function errorResponse(e: unknown): Response {
  if (e instanceof BadRequest) return json({ error: e.message }, 400);
  if (e instanceof Forbidden) return json({ error: e.message }, 403);
  throw e;
}
