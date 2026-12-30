import { json } from "@/lib/errors";
import { recomputePage } from "@/lib/recompute";
import { bearerPerson, failed, NO_STORE } from "@/lib/route";

export const maxDuration = 60;

export async function POST(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  const sp = new URL(req.url).searchParams;
  try {
    return json(await recomputePage(sp.get("cursor"), sp.get("rebuild") === "1"));
  } catch (e) {
    return failed(e, "recompute failed", NO_STORE);
  }
}
