import { cookies, headers } from "next/headers";
import { COOKIE, authForKey, localOwner, viewCredential, type Person } from "./auth";

/** A revoked view cookie must never fall back to a local owner. */
export async function pagePerson(): Promise<Person | null> {
  const h = await headers(), view = viewCredential(h);
  if (view) return authForKey(view);
  return (await authForKey((await cookies()).get(COOKIE)?.value)) ?? localOwner(h);
}
