import { json } from "@/lib/errors";
import { createOpenCode, OPEN_CODE_TTL_SECONDS } from "@/lib/open-code";
import { NO_STORE, failed } from "@/lib/route";
import { authFromBearer, viewCredential, viewForbidden } from "@/lib/auth";

// The tray sends its own key; the code seals it for one redeem.
export async function POST(req: Request) {
  if (viewCredential(req.headers)) return viewForbidden();
  const key = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim();
  try {
    if (!key || !(await authFromBearer(req))) return json({ error: "unauthorized" }, 401);
    const code = await createOpenCode(key);
    return json({ code, path: `/auth/open?code=${code}`, expires_in: OPEN_CODE_TTL_SECONDS }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "open link failed");
  }
}
