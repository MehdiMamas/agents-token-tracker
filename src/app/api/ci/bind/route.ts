import { bindCiSource } from "@/lib/ci";
import { BadRequest, json } from "@/lib/errors";
import { failed, readJson, requireAdmin } from "@/lib/route";

const ACCOUNT = /^([0-9a-f]{16,64}|unknown)$/;

export async function POST(req: Request) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    const o = (b.body && typeof b.body === "object" ? b.body : {}) as { pc?: unknown; account?: unknown };
    if (typeof o.pc !== "string" || !o.pc || typeof o.account !== "string" || !ACCOUNT.test(o.account)) throw new BadRequest("pc and account required");
    return json({ ok: true, moved: await bindCiSource(o.pc, o.account === "unknown" ? null : o.account) });
  } catch (e) {
    return failed(e, "bind failed");
  }
}
