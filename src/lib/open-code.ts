// One-time sign-in codes for the tray: the key is sealed under the code, so the table alone cannot open it.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { query } from "./db";

export const OPEN_CODE_TTL_SECONDS = 60;
const SHAPE = /^[A-Za-z0-9_-]{20,64}$/;
const sealKey = (code: string) => createHash("sha256").update(`ctt-open-code:${code}`).digest();
const hashOf = (code: string) => createHash("sha256").update(code).digest("hex");

export async function createOpenCode(key: string): Promise<string> {
  const code = randomBytes(24).toString("base64url");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(code), iv);
  const ct = Buffer.concat([c.update(key, "utf8"), c.final(), c.getAuthTag()]);
  await query("delete from open_codes where expires_at < now()", [], "main");
  await query(
    `insert into open_codes (code_hash, sealed, expires_at) values ($1, $2, now() + interval '${OPEN_CODE_TTL_SECONDS} seconds')`,
    [hashOf(code), `${iv.toString("base64url")}.${ct.toString("base64url")}`],
    "main",
  );
  return code;
}

/** Deleted while read, so a code works once. */
export async function redeemOpenCode(code: string): Promise<string | null> {
  if (!SHAPE.test(code)) return null;
  const [row] = await query<{ sealed: string }>("delete from open_codes where code_hash = $1 and expires_at > now() returning sealed", [hashOf(code)], "main");
  if (!row) return null;
  try {
    const [iv, ct] = row.sealed.split(".").map((s) => Buffer.from(s, "base64url"));
    const d = createDecipheriv("aes-256-gcm", sealKey(code), iv);
    d.setAuthTag(ct.subarray(-16));
    return Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]).toString("utf8");
  } catch { return null; }
}
