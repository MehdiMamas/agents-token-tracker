import { loadDbStats } from "@/lib/db-stats";
import { json } from "@/lib/errors";
import { NO_STORE, failed, requireAdmin } from "@/lib/route";

export async function GET(req: Request) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  try {
    return json(await loadDbStats(), 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
