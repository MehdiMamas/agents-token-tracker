import { json } from "@/lib/errors";
import { bearerPerson, failed, readJson } from "@/lib/route";
import { savePower } from "@/lib/writes";

export const maxDuration = 30;

// The body is parsed before the key is checked (v4 SpecApi2): a bad body is 400 first.
export async function POST(req: Request) {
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
