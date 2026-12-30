import { viewCredential, viewForbidden } from "@/lib/auth";
import { json } from "@/lib/errors";
import { bearerPerson, failed, readJson } from "@/lib/route";
import { savePower } from "@/lib/writes";

export const maxDuration = 30;

// Keep the legacy body-first validation for upload keys (v4 SpecApi2).
export async function POST(req: Request) {
  if (viewCredential(req.headers)) return viewForbidden();
  const b = await readJson(req);
  if ("response" in b) return b.response;
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  try {
    return json({ ok: true, rows: await savePower(who.person, b.body) });
  } catch (e) {
    return failed(e, "ingest failed");
  }
}
