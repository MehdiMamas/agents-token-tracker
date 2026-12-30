import { cardJson } from "@/lib/api-cache";
import { requirePerson } from "@/lib/auth";
import { cachedCard } from "@/lib/card-cache";
import { accountScope, registry } from "@/lib/card-registry";
import { json } from "@/lib/errors";
import { normalizeRequest } from "@/lib/filters";
import { runHeavy } from "@/lib/gate";
import { pulseVersion } from "@/lib/pulse";
import { NO_STORE, failed, readJson } from "@/lib/route";

export const maxDuration = 300;

export async function POST(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return json({ error: "invalid JSON" }, 400, NO_STORE);
  const raw = (b.body && typeof b.body === "object" ? b.body : {}) as { ifVersion?: unknown };
  if (raw.ifVersion !== undefined && raw.ifVersion !== null && typeof raw.ifVersion !== "string") return json({ error: "ifVersion must be a string or null" }, 400, NO_STORE);
  try {
    const request = normalizeRequest(b.body);
    // A single account's pulse cannot validate another account's totals. Recheck
    // the visible accounts on each comparison and keep the result out of the card cache.
    if (request.compare) {
      const value = await runHeavy(() => registry.dashboard(who.person, new URLSearchParams(), JSON.stringify(request), new Date()));
      return json(value, 200, NO_STORE);
    }
    if (typeof raw.ifVersion === "string") {
      const { viewer, account } = await accountScope(who.person, null);
      const version = await pulseVersion(viewer, request.account ?? account);
      if (version === raw.ifVersion) return json({ unchanged: true, version }, 200, NO_STORE);
    }
    const input = JSON.stringify(request), now = new Date();
    const card = await cachedCard("dashboard", who.person.id, input, () => runHeavy(() => registry.dashboard(who.person, new URLSearchParams(), input, now)));
    return cardJson(card, { cache: "no-store" });
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
