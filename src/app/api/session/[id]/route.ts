import { requirePerson } from "@/lib/auth";
import { json } from "@/lib/errors";
import { NO_STORE, failed } from "@/lib/route";
import { loadSessionDetail } from "@/lib/stats";
import { viewerOf } from "@/lib/viewer";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    const detail = await loadSessionDetail((await ctx.params).id, { viewer: await viewerOf(who.person), me: who.person.viewOnly ? null : who.person.id, pc: new URL(req.url).searchParams.get("pc") });
    return detail ? json(detail, 200, NO_STORE) : json({ error: "not found" }, 404, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
