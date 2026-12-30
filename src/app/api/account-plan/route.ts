import { canManagePlan, normalizePlanInput, singleAccount, valueVsPaid } from "@/lib/account-plan";
import { getAccountPlan, monthUsageUsd, setAccountPlan } from "@/lib/account-plan-db";
import { isClaudeAccount } from "@/lib/tools";
import { monthUnpricedTokens } from "@/lib/tool-logs";
import { requirePerson, type Person } from "@/lib/auth";
import { BadRequest, Forbidden, json } from "@/lib/errors";
import { NO_STORE, failed, readJson } from "@/lib/route";
import { viewerOf } from "@/lib/viewer";

/** The one account named by ?account=, once the person may manage its plan. */
async function guard(req: Request, person: Person): Promise<string> {
  const account = singleAccount(new URL(req.url).searchParams.get("account"));
  if (!account) throw new BadRequest("account must be one account id");
  const viewer = await viewerOf(person);
  const readAll = person.viewOnly && !viewer && req.method === "GET";
  if (!readAll && !canManagePlan(viewer, person.role === "admin", account)) throw new Forbidden("forbidden");
  return account;
}

// The wire names the money fields with _usd (golden), the lib keeps the frame's short names.
const wireValue = (v: ReturnType<typeof valueVsPaid>) => ({ paid_usd: v.paid, used_usd: v.used, ratio: v.ratio, month_elapsed: v.month_elapsed, projected_usd: v.projected, projected_ratio: v.projected_ratio });

export async function GET(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    const account = await guard(req, who.person);
    const now = new Date();
    const stored = await getAccountPlan(account);
    // No saved plan: both are null (the editor offers planDefaults itself).
    const other = !isClaudeAccount(account), used = stored || other ? await monthUsageUsd(account, now) : 0;
    return json({
      plan: stored, value: stored ? wireValue(valueVsPaid(used, stored.monthly_usd, now)) : null,
      ...(other ? { month: { used_usd: used, unpriced_tokens: await monthUnpricedTokens(account, now) } } : {}),
    }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}

export async function PUT(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    const account = await guard(req, who.person);
    const input = normalizePlanInput(b.body);
    if (!input.ok) throw new BadRequest(input.error);
    return json({ plan: await setAccountPlan(account, input.value) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}
