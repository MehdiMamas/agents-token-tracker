import bundle from "@/generated/plugin-bundle.json";
import { anyPerson, siteOf } from "@/lib/route";

export async function GET(req: Request) {
  const who = await anyPerson(req);
  if ("response" in who) return who.response;
  const script = bundle.installer.replace(/^DEFAULT_ENDPOINT = ".*"$/m, `DEFAULT_ENDPOINT = ${JSON.stringify(siteOf(req.headers, req.url))}`);
  return new Response(script, {
    headers: { "content-type": "text/x-python; charset=utf-8", "content-disposition": 'attachment; filename="install.py"' },
  });
}
