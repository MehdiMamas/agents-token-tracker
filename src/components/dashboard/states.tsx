"use client";
import { useRouter } from "next/navigation";
import { useDash } from "@/components/dashboard/state";
import { Button } from "@/components/ui/button";
import { clearFilters, hasFilters } from "@/lib/filters";

/** Whole-page states of the shell (v4 SpecUiAMsg1): no account has uploaded yet, or the account list did not load. */
export function AccountsGate({ accounts, children }: { accounts: unknown[] | null; children: React.ReactNode }) {
  const router = useRouter();
  if (accounts === null) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6">
        <p className="font-medium">Could not load the accounts.</p>
        <Button variant="outline" className="h-8" onClick={() => router.refresh()}>Retry</Button>
      </div>
    );
  }
  if (accounts.length === 0) {
    return (
      <div className="rounded-xl border bg-card p-6">
        <p className="font-medium">No usage uploaded yet.</p>
        <p className="text-sm text-muted-foreground">Install the plugin on a PC (see Install or update) and the first account appears here.</p>
        <Button variant="outline" className="mt-3 h-8 min-h-11" onClick={() => router.refresh()}>Check again</Button>
      </div>
    );
  }
  return children;
}

/** Replaces the tab content on Home and Spend when the range holds no messages. */
export function EmptyRange() {
  const { filters, setFilters, data, tool } = useDash();
  const elsewhere = !hasFilters(filters) && (data?.accountDays?.days ?? []).some((d) => d.tokens > d.logged);
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6">
      <p className="font-medium">{elsewhere ? "No cost or model details in this range." : "No usage in this range."}</p>
      <p className="text-sm text-muted-foreground">{elsewhere ? `This account was used in ${tool.plan} cloud tasks or on a device without the tracker. ${tool.maker} gives only the tokens per day for those.` : "Try a longer range or clear filters."}</p>
      {hasFilters(filters) ? <Button variant="outline" className="h-8" onClick={() => setFilters(clearFilters())}>Clear filters</Button> : null}
    </div>
  );
}
