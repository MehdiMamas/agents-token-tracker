"use client";
import { ChevronDown } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { Menu, MenuContent, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/dropdown";
import { ACCOUNT_COOKIE, ACCOUNT_COOKIE_MAX_AGE, type AccountInfo, accountLabel, accountTitle, chooseAccount, normalizeAccountSpec, planName } from "@/lib/accounts-shared";
import { lastSeen } from "@/lib/limit-view";
import { parsePlan } from "@/lib/limit-math";
import { sourcesSummary } from "@/lib/source";
import { isClaudeAccount, TOOLS, toolOf } from "@/lib/tools";

export type AccountRow = AccountInfo & { plan?: string | null; lastSeen?: string | null; pcs?: string[] };

const remember = (spec: string) => { document.cookie = `${ACCOUNT_COOKIE}=${encodeURIComponent(spec)}; path=/; max-age=${ACCOUNT_COOKIE_MAX_AGE}; samesite=lax`; };
const planText = (a: AccountRow) => (isClaudeAccount(a.account) ? parsePlan(a.plan)?.label : planName(toolOf(a.account), a.plan));

/** One account at a time, each tool's in a group of its own: picking one switches the whole dashboard to it. */
export function AccountButton({ accounts, remembered }: { accounts: AccountRow[]; remembered: string | null }) {
  const params = useSearchParams(), path = usePathname(), router = useRouter();
  const pick = chooseAccount(accounts, normalizeAccountSpec(params.get("accounts")) ?? remembered);
  const { tz } = useDash();
  const [now] = useState(() => new Date());
  if (pick.kind === "none") return null;
  const one = accounts.find((a) => a.account === pick.account)!;
  const label = isClaudeAccount(one.account) && (one.email || one.displayName) ? `${toolOf(one.account).short} · ${accountTitle(one)}` : accountTitle(one);
  const tool = toolOf(one.account);
  const short = accounts.filter((a) => toolOf(a.account) === tool).length === 1 ? tool.short : accountLabel(one);
  const groups = TOOLS.map((t) => [`${t.short} accounts`, accounts.filter((a) => toolOf(a.account) === t)] as const);

  // The choice is remembered in a cookie (for the server) and goes in the address (?accounts=, which wins over the cookie).
  function choose(account: string) {
    remember(account);
    const q = new URLSearchParams(params.toString()); q.set("accounts", account); q.delete("bucket");
    router.replace(`${path}?${q}`, { scroll: false });
  }
  return (
    <div className="min-w-0 flex-1 sm:flex-none">
      <Menu>
        <MenuTrigger asChild>
          <button type="button" aria-label="Choose account" data-testid="account-switch" title={[label, planText(one)].filter(Boolean).join(" · ")} className="picker w-full justify-between sm:max-w-52">
            <span className="hidden truncate min-[540px]:inline" data-testid="account-email">{label}</span>
            <span className="truncate min-[540px]:hidden">{short}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        </MenuTrigger>
        <MenuContent align="start" className="w-80 max-w-[calc(100vw-1rem)]">
          <MenuRadioGroup value={pick.account} onValueChange={choose}>
            {groups.filter(([, list]) => list.length).map(([name, list], i) => (
              <div key={name} role="group" aria-label={name}>
                {i ? <MenuSeparator /> : null}
                <MenuLabel>{name}</MenuLabel>
                {list.map((a) => {
                  const bits = [planText(a), a.displayName === accountLabel(a) ? null : a.displayName, a.pcs?.length ? sourcesSummary(a.pcs) : null].filter(Boolean).join(" · ");
                  return (
                    <MenuRadioItem key={a.account} value={a.account} className="min-h-11 items-start sm:min-h-0">
                      <span className="min-w-0">
                        <span className="block truncate">{accountLabel(a)}</span>
                        {bits || a.lastSeen ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {bits}{a.lastSeen ? <>{bits ? " · " : ""}last seen <time dateTime={a.lastSeen} title={a.lastSeen} className="whitespace-nowrap" suppressHydrationWarning>{lastSeen(a.lastSeen, now, tz)}</time></> : null}
                          </span>
                        ) : null}
                      </span>
                    </MenuRadioItem>
                  );
                })}
              </div>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
    </div>
  );
}
