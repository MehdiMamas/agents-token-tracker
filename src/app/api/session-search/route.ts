import { requirePerson } from "@/lib/auth";
import { json } from "@/lib/errors";
import { readHistory } from "@/lib/read-history";
import { NO_STORE } from "@/lib/route";

// Read only. Keep the search and filters out of URLs and persistent card storage.
export async function POST(req: Request) {
  const who = await requirePerson(req);
  if ("response" in who) return who.response;
  const result = await readHistory(req, who.person, "page");
  return "data" in result ? json(result.data, 200, NO_STORE) : result;
}
