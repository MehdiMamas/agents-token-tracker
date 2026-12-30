import { redirect } from "next/navigation";
import { normalizeAccountSpec } from "@/lib/accounts-shared";

export default async function Machines({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const account = normalizeAccountSpec((await searchParams).accounts);
  redirect(account ? "/devices?accounts=" + encodeURIComponent(account) : "/devices");
}
