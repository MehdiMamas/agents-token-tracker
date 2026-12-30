import { isOwner, personById, requireAdmin, viewForbidden } from "@/lib/auth";
import { readHistory } from "@/lib/read-history";
import { failed, NO_STORE } from "@/lib/route";
import { sessionCsv } from "@/lib/session-csv";
import { historyTotals } from "@/lib/session-list";
import { toolOf } from "@/lib/tools";

export async function POST(req: Request) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  if (!isOwner(who.person) || req.headers.get("x-ctt-action") !== "session-export") return viewForbidden();
  try {
    // A cached login may predate a revocation, demotion or scope change.
    const owner = await personById(who.person.id);
    if (!owner || !isOwner(owner)) return viewForbidden();
    const result = await readHistory(req, owner, "export");
    if (!("data" in result)) return result;
    const { data, account } = result;
    return new Response(sessionCsv(data.rows, toolOf(account).name), {
      headers: {
        ...NO_STORE, "Content-Type": "text/csv;charset=utf-8", "X-Content-Type-Options": "nosniff",
        "Content-Disposition": 'attachment; filename="sessions.csv"', "X-History-Totals": historyTotals(data),
      },
    });
  } catch (e) {
    return failed(e, "export failed", NO_STORE);
  }
}
