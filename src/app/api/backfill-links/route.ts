import { backfillLinks } from "@/lib/backfill-links";
import { json } from "@/lib/errors";
import { bearerPerson, failed, NO_STORE } from "@/lib/route";

export const maxDuration = 60;

export async function POST(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  try {
    return json(await backfillLinks());
  } catch (e) {
    return failed(e, "backfill failed", NO_STORE);
  }
}
