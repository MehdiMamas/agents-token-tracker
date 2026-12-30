import { requireAdmin, type Role, type Scope } from "@/lib/auth";
import { BadRequest, json } from "@/lib/errors";
import { addPerson, isRole, isScope, listPeople } from "@/lib/people";
import { NO_STORE, failed, readJson, requirePeopleAdmin } from "@/lib/route";

export async function GET(req: Request) {
  const who = await requireAdmin(req);
  if ("response" in who) return who.response;
  try {
    return json({ people: await listPeople() }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}

export async function POST(req: Request) {
  const who = await requirePeopleAdmin(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    const o = (b.body && typeof b.body === "object" ? b.body : {}) as { name?: unknown; role?: unknown; scope?: unknown };
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name || name.length > 60) throw new BadRequest("name is required (up to 60 characters)");
    const role = o.role ?? "member", scope = o.scope ?? "own";
    if (!isRole(role) || !isScope(scope)) throw new BadRequest("bad role or scope");
    return json(await addPerson(name, role as Role, scope as Scope), 201, NO_STORE);
  } catch (e) {
    return failed(e, "save failed", NO_STORE);
  }
}
