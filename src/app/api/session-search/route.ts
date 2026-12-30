import { requirePerson } from "@/lib/auth";
import { sessionBounds } from "@/lib/buckets";
import { accountScope } from "@/lib/card-registry";
import { json } from "@/lib/errors";
import { MAX_VALUE_LENGTH, normalizeRequest } from "@/lib/filters";
import { runHeavy } from "@/lib/gate";
import { NO_STORE, failed, readJson } from "@/lib/route";
import { loadSessionPage } from "@/lib/stats";

// Read only. Keep the search and filters out of URLs and persistent card storage.
export async function POST(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  const raw = (b.body ?? {}) as { query?: unknown; page?: unknown; account?: unknown; bucket?: unknown };
  const { query, page } = raw;
  const { account, range, tz, filters } = normalizeRequest(raw);
  if (typeof query !== "string" || query.length > MAX_VALUE_LENGTH || typeof page !== "number" ||
    !Number.isInteger(page) || page < 0 || page > 1_000_000 || "preset" in range || (raw.account != null && !account)) {
    return json({ error: "invalid session search" }, 400, NO_STORE);
  }
  try {
    const { account: selected, scope } = await accountScope(who.person, account);
    const bounds = sessionBounds(range.from, range.to, tz, raw.bucket);
    if (!bounds) return json({ error: "invalid session interval" }, 400, NO_STORE);
    const [from, to] = bounds;
    const me = who.person.viewOnly ? null : who.person.id;
    const data = await runHeavy(() => loadSessionPage({ from, to, account: selected, viewer: scope, filters, me }, query, page));
    return json(data, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
