import { cookies, headers } from "next/headers";
import { COOKIE, authForKey, localOwner, type Person } from "./auth";

/** Who is looking at this page: the key cookie, or the owner on their own PC. */
export const pagePerson = async (): Promise<Person | null> =>
  (await authForKey((await cookies()).get(COOKIE)?.value)) ?? localOwner(await headers());
