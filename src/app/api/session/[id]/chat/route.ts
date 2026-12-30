import { requirePerson } from "@/lib/auth";
import { pageParams } from "@/lib/chat";
import { json } from "@/lib/errors";
import { NO_STORE, failed } from "@/lib/route";
import { loadChatPage } from "@/lib/stats";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    const sp = new URL(req.url).searchParams;
    const { after, limit } = pageParams(sp.get("after"), sp.get("limit"));
    const page = await loadChatPage((await ctx.params).id, who.person.id, after, limit);
    return page ? json(page, 200, NO_STORE) : json({ error: "not found" }, 404, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
