import { canManagePlan, singleAccount } from "@/lib/account-plan";
import { requirePerson, type Person } from "@/lib/auth";
import { dropCards } from "@/lib/card-cache";
import { BadRequest, Forbidden, json } from "@/lib/errors";
import { getBank, recordReset, removeReset, setBank } from "@/lib/limits";
import { BANK_MAX } from "@/lib/limit-math";
import { NO_STORE, failed } from "@/lib/route";
import { viewerOf } from "@/lib/viewer";

const WEEK_MS = 7 * 86_400_000;
const drop = () => dropCards({ routes: ["limit-windows", "dashboard"] });

/** The one account the call names (?account= or the body's), once the person may mark it. */
async function guard(req: Request, person: Person, body: Record<string, unknown>): Promise<string> {
  const named = new URL(req.url).searchParams.get("account") ?? (typeof body.account === "string" ? body.account : null);
  const account = singleAccount(named);
  if (!account) throw new BadRequest("account must be one account id");
  if (!canManagePlan(await viewerOf(person), person.role === "admin", account)) throw new Forbidden("You can only mark your own account.");
  return account;
}

/** An empty body is {}; anything else must be a JSON object. */
async function bodyOf(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    const b = JSON.parse(text);
    return b && typeof b === "object" && !Array.isArray(b) ? b : {};
  } catch {
    throw new BadRequest("invalid JSON");
  }
}

export async function GET(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    return json({ available: await getBank(await guard(req, who.person, {})) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}

export async function POST(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    const b = await bodyOf(req);
    const account = await guard(req, who.person, b);
    let at = new Date();
    if (b.at !== undefined && b.at !== null) {
      at = new Date(typeof b.at === "string" ? b.at : NaN);
      if (Number.isNaN(+at)) throw new BadRequest("at must be an ISO time");
      if (+at > Date.now() || Date.now() - +at > WEEK_MS) throw new BadRequest("at must be within the last 7 days");
    }
    const change = await recordReset(account, { at: at.toISOString(), source: "manual", marked: true });
    await drop();
    return json({ ok: true, change, available: await getBank(account) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}

export async function PUT(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    const b = await bodyOf(req);
    const account = await guard(req, who.person, b);
    const n = b.available;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > BANK_MAX) throw new BadRequest(`available must be a whole number from 0 to ${BANK_MAX}`);
    const available = await setBank(account, n, who.person.id);
    await drop();
    return json({ available }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}

export async function DELETE(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    const account = await guard(req, who.person, {});
    const at = new Date(new URL(req.url).searchParams.get("at") ?? NaN);
    if (Number.isNaN(+at)) throw new BadRequest("at must be an ISO time");
    const r = await removeReset(account, at.toISOString());
    if (r.status === "not_found") return json({ error: "No reset at that time." }, 404, NO_STORE);
    if (r.status === "not_removable") throw new BadRequest("Only early and manual resets can be removed.");
    await drop();
    return json({ ok: true, result: r.status, available: await getBank(account) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}
