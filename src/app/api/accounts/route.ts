import { listAccounts } from "@/lib/accounts";
import { requirePerson } from "@/lib/auth";
import { json } from "@/lib/errors";
import { NO_STORE, failed } from "@/lib/route";
import { viewerOf } from "@/lib/viewer";

export async function GET(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    return json({ accounts: await listAccounts(await viewerOf(who.person)) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
