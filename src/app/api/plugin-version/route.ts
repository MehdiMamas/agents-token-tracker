import bundle from "@/generated/plugin-bundle.json";
import { json } from "@/lib/errors";
import { anyPerson } from "@/lib/route";

export async function GET(req: Request) {
  const who = await anyPerson(req);
  return "response" in who ? who.response : json({ version: bundle.version, hash: bundle.hash });
}
