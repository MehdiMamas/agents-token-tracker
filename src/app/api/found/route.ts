import { requirePerson } from "@/lib/auth";
import { json } from "@/lib/errors";
import { NO_STORE, failed } from "@/lib/route";
import { loadFound } from "@/lib/stats";
import { viewerOf } from "@/lib/viewer";

/** What is stored from one computer (?pc=), Claude and Codex apart: shown at the end of a setup. Never cached. */
export async function GET(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  try {
    return json({ found: await loadFound(new URL(req.url).searchParams.get("pc") ?? "", await viewerOf(who.person)) }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed", NO_STORE);
  }
}
