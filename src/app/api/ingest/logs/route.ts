import { json } from "@/lib/errors";
import { bearerPerson, failed, readJson } from "@/lib/route";
import { ingestLogs } from "@/lib/tool-logs";

/** What a tool's reader sends (plugin/scripts/ctt_reader.py); the body names the tool. */
export const maxDuration = 300;

export async function POST(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    return json({ ok: true, person: who.person, ...(await ingestLogs(who.person, b.body)) });
  } catch (e) {
    return failed(e, "ingest failed");
  }
}
