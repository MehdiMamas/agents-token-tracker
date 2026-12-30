import { singleAccount } from "@/lib/account-plan";
import { normalizeAccountSpec } from "@/lib/accounts-shared";
import { requireAdmin, requirePerson } from "@/lib/auth";
import { BadRequest, json } from "@/lib/errors";
import { baselineSnapshot, deleteBaseline, kindSpend, loadBaselines, saveBaseline } from "@/lib/kind-spend";
import { parseRange } from "@/lib/mechanical";
import { NO_STORE, failed } from "@/lib/route";
import { viewerOf } from "@/lib/viewer";

export async function GET(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    if (await viewerOf(who.person)) return json({ baselines: [] }, 200, NO_STORE);
    return json({ baselines: await loadBaselines(normalizeAccountSpec(new URL(req.url).searchParams.get("account"))) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}

export async function POST(req: Request) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  try {
    let body: unknown;
    try { body = await req.json(); } catch { throw new BadRequest("body must be JSON"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("body must be a JSON object");
    const o = body as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name || name.length > 60) throw new BadRequest("name must be 1 to 60 characters");
    const sp = new URLSearchParams();
    for (const k of ["from", "to", "days", "tz"]) if (o[k] !== undefined && o[k] !== null) sp.set(k, String(o[k]));
    const range = parseRange(sp, new Date());
    if ("error" in range) throw new BadRequest(range.error);
    const account = singleAccount(typeof o.account === "string" ? o.account : new URL(req.url).searchParams.get("account"));
    if (!account) throw new BadRequest("pick one account to save a baseline");
    const spend = await kindSpend(range, account, null);
    const { from: _f, to: _t, ...snap } = baselineSnapshot(spend); // the stored snapshot has no range (the row carries it) but the opus shares
    const row = await saveBaseline(account, name, range, { ...snap, opus_by_kind: spend.opus_by_kind });
    return json(row, 200, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}

export async function DELETE(req: Request) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  try {
    const sp = new URL(req.url).searchParams;
    const id = Number(sp.get("id"));
    if (!Number.isInteger(id) || id < 1) throw new BadRequest("id must be a positive integer");
    const account = singleAccount(sp.get("account"));
    if (!account) throw new BadRequest("pick one account to delete a baseline");
    const deleted = await deleteBaseline(id, account);
    return json({ deleted }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}
