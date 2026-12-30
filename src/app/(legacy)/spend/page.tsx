import { redirect } from "next/navigation";
import { normalizeAccountSpec } from "@/lib/accounts-shared";
import { isSessionBucket } from "@/lib/buckets";
import { tabHref } from "@/lib/tabs";

export default async function Spend({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { accounts, bucket } = await searchParams;
  const account = normalizeAccountSpec(accounts);
  const params = new URLSearchParams();
  if (account) params.set("accounts", account);
  if (isSessionBucket(bucket)) params.set("bucket", bucket);
  redirect(tabHref("/history", params.toString()));
}
