"use client";
import { useRouter } from "next/navigation";
import s from "@/components/usage/usage.module.css";
import { Button } from "@/components/ui/button";

/** Whole-page states of the shell (v4 SpecUiAMsg1): no account has uploaded yet, or the account list did not load. */
export function AccountsGate({ accounts, children }: { accounts: unknown[] | null; children: React.ReactNode }) {
  const router = useRouter();
  if (accounts === null) {
    return (
      <div role="alert" className={s.card + " " + s.pad + " flex flex-col items-start gap-3"}>
        <p className="font-medium">Could not load the accounts.</p>
        <Button variant="outline" className="h-8" onClick={() => router.refresh()}>Retry</Button>
      </div>
    );
  }
  if (accounts.length === 0) {
    return (
      <div className={s.card + " " + s.pad}>
        <p className="font-medium">No usage uploaded yet.</p>
        <p className="text-sm text-muted-foreground">The first account will appear here when a device reports usage.</p>
        <Button variant="outline" className="mt-3 h-8 min-h-11" onClick={() => router.refresh()}>Check again</Button>
      </div>
    );
  }
  return children;
}
