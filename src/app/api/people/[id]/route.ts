import { BadRequest, json } from "@/lib/errors";
import { editPerson, isRole, isScope, regenerateKey, revokePerson } from "@/lib/people";
import { NO_STORE, failed, readJson, requirePeopleAdmin } from "@/lib/route";

type Ctx = { params: Promise<{ id: string }> };
const fail = (r: { status: number; error: string }) => json({ error: r.error }, r.status, NO_STORE);

export async function PATCH(req: Request, ctx: Ctx) {
  const who = await requirePeopleAdmin(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    const { id } = await ctx.params;
    const o = b.body;
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new BadRequest("bad body");
    const { name, role, scope, regenerateKey: regen } = o as Record<string, unknown>;
    const patch: { name?: string; role?: "admin" | "member"; scope?: "all" | "account" | "own" } = {};
    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim() || name.trim().length > 60) throw new BadRequest("bad name");
      patch.name = name.trim();
    }
    if (role !== undefined) { if (!isRole(role)) throw new BadRequest("bad role"); patch.role = role; }
    if (scope !== undefined) { if (!isScope(scope)) throw new BadRequest("bad scope"); patch.scope = scope; }
    let done = await editPerson(id, patch);
    if (done.ok && regen === true) done = await regenerateKey(id);
    if (!done.ok) return fail(done);
    return json(done.key ? { person: done.person, key: done.key } : { person: done.person }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  const who = await requirePeopleAdmin(req);
  if ("response" in who) return who.response;
  try {
    const done = await revokePerson((await ctx.params).id);
    return done.ok ? json({ person: done.person }, 200, NO_STORE) : fail(done);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}
