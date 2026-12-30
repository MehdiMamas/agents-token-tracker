import { normalizeAccountSpec } from "@/lib/accounts-shared";
import { requirePerson } from "@/lib/auth";
import { json } from "@/lib/errors";
import { pulseVersion } from "@/lib/pulse";
import { NO_STORE, failed } from "@/lib/route";
import { viewerOf } from "@/lib/viewer";

export async function GET(req: Request) {
  const who = await requirePerson(req, false);
  if ("response" in who) return who.response;
  try {
    const account = normalizeAccountSpec(new URL(req.url).searchParams.get("account"));
    return json({ version: await pulseVersion(await viewerOf(who.person), account) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
