import { singleAccount } from "@/lib/account-plan";
import { requireAdmin } from "@/lib/auth";
import { dropCards } from "@/lib/card-cache";
import { BadRequest, json } from "@/lib/errors";
import { personExists } from "@/lib/people";
import { NO_STORE, failed, readJson } from "@/lib/route";
import { accountSettings, setAccountOverride, type Override } from "@/lib/viewer";

type Ctx = { params: Promise<{ id: string }> };
const missing = () => json({ error: "no such person" }, 404, NO_STORE);

export async function GET(req: Request, ctx: Ctx) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  try {
    const { id } = await ctx.params;
    return (await personExists(id)) ? json(await accountSettings(id), 200, NO_STORE) : missing();
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}

export async function PUT(req: Request, ctx: Ctx) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    const { id } = await ctx.params;
    if (!(await personExists(id))) return missing();
    const o = (b.body && typeof b.body === "object" ? b.body : {}) as { account?: unknown; mode?: unknown };
    if (typeof o.account !== "string" || !singleAccount(o.account)) throw new BadRequest("bad account");
    if (o.mode !== "add" && o.mode !== "remove" && o.mode !== "auto") throw new BadRequest("bad mode");
    await setAccountOverride(id, o.account, o.mode as Override);
    await dropCards({ person: id });
    return json(await accountSettings(id), 200, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}
