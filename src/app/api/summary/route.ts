import { requirePerson } from "@/lib/auth";
import { BadRequest } from "@/lib/errors";
import { NO_STORE, failed } from "@/lib/route";
import { codexSummary } from "@/lib/summary";
import { viewerOf } from "@/lib/viewer";

/** The Codex usage of the person's own accounts as one page to send on (?projects=0 leaves the project names out, ?tz= is an IANA zone). */
export async function GET(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    const q = new URL(req.url).searchParams, tz = q.get("tz") || "UTC";
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { throw new BadRequest("tz must be a time zone name"); }
    const page = await codexSummary(await viewerOf(who.person), who.person.role === "admin", q.get("projects") !== "0", tz, new Date());
    return new Response(page, { headers: { ...NO_STORE, "content-type": "text/html; charset=utf-8" } });
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
