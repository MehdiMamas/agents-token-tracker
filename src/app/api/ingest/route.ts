import { waitUntil } from "@vercel/functions";
import { warmHotCards } from "@/lib/card-warm";
import "@/lib/card-registry"; // installs the refresher warmHotCards runs
import { json } from "@/lib/errors";
import { ingestUpload } from "@/lib/ingest";
import { bearerPerson, failed, readJson } from "@/lib/route";

export const maxDuration = 300;

export async function POST(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    const result = await ingestUpload(who.person, b.body);
    waitUntil(warmHotCards().catch((e) => console.error("warm failed", e instanceof Error ? e.message : e)));
    return json({ ok: true, person: who.person, ...result });
  } catch (e) {
    return failed(e, "ingest failed");
  }
}
