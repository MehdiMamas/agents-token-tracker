import { requirePerson } from "@/lib/auth";
import { json } from "@/lib/errors";
import { runHeavy } from "@/lib/gate";
import { loadMachineTools } from "@/lib/machine-tools";
import { NO_STORE, failed } from "@/lib/route";
import { viewerOf } from "@/lib/viewer";

export async function GET(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    const viewer = await viewerOf(who.person);
    return json(await runHeavy(() => loadMachineTools(viewer)), 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
