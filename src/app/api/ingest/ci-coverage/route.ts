import { recentCiRuns, saveCoverage } from "@/lib/ci";
import { json } from "@/lib/errors";
import { NO_STORE, bearerPerson, failed, readJson } from "@/lib/route";

export const maxDuration = 30;

export async function GET(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  try {
    const days = Number(new URL(req.url).searchParams.get("days")) || 8;
    return json({ runs: await recentCiRuns(days) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed");
  }
}

export async function POST(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    const c = await saveCoverage(b.body);
    return json({ ok: true, reporting: c.reporting, total: c.total, missing: c.missing });
  } catch (e) {
    return failed(e, "save failed");
  }
}
