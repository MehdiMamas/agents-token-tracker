import { upsertCi } from "@/lib/ci";
import { json } from "@/lib/errors";
import { bearerPerson, failed, readJson } from "@/lib/route";

export const maxDuration = 30;

export async function POST(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    return json({ ok: true, ...(await upsertCi(who.person, b.body)) });
  } catch (e) {
    return failed(e, "ingest failed");
  }
}
