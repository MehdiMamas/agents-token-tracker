// One handler body for every stored-card GET route: sign-in, canonical input, the card cache, then cache headers (v4 SpecApi3, SpecApi7).
import { cardJson } from "./api-cache";
import { requirePerson } from "./auth";
import { cachedCard, cardInput, cardPerson, expandParams } from "./card-cache";
import { registry } from "./card-registry";
import { BadRequest, json } from "./errors";
import { runHeavy } from "./gate";
import { NO_STORE, failed } from "./route";

type Opts = { etag?: boolean; cache?: string | null; authNoStore?: boolean };

export async function cardRoute(req: Request, route: string, o: Opts = {}): Promise<Response> {
  const who = await requirePerson(req, o.authNoStore ?? true);
  if ("response" in who) return who.response;
  const now = new Date();
  try {
    const input = cardInput(route, new URL(req.url).searchParams, now);
    const card = await cachedCard(route, cardPerson(who.person), input, () => runHeavy(() => registry[route](who.person, expandParams(input, now), input, now)));
    return cardJson(card, who.person.viewOnly ? { cache: "no-store" } : { req, etag: o.etag, cache: o.cache });
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400, NO_STORE);
    return failed(e, "read failed", NO_STORE);
  }
}
