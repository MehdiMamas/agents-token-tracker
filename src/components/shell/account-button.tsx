"use client";
import { ChevronsUpDown, UserRound } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { buttonClass } from "@/components/ui/button";
import { Menu, MenuContent, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/dropdown";
import { ACCOUNT_COOKIE, ACCOUNT_COOKIE_MAX_AGE, type AccountInfo, accountLabel, accountTitle, chooseAccount, normalizeAccountSpec, planName } from "@/lib/accounts-shared";
import { lastSeen } from "@/lib/limit-view";
import { parsePlan } from "@/lib/limit-math";
import { sourcesSummary } from "@/lib/source";
import { isClaudeAccount, TOOLS, toolOf } from "@/lib/tools";

export type AccountRow = AccountInfo & { plan?: string | null; lastSeen?: string | null; pcs?: string[] };

const remember = (spec: string) => { document.cookie = `${ACCOUNT_COOKIE}=${encodeURIComponent(spec)}; path=/; max-age=${ACCOUNT_COOKIE_MAX_AGE}; samesite=lax`; };
const planText = (a: AccountRow) => (isClaudeAccount(a.account) ? parsePlan(a.plan)?.label : planName(toolOf(a.account), a.plan));

/** Use the same cookie and URL for a primary account change from either picker. */
export function useChooseAccount() {
  const params = useSearchParams(), path = usePathname(), router = useRouter();
  return (account: string) => {
    remember(account);
    const q = new URLSearchParams(params.toString()); q.set("accounts", account);
    router.replace(`${path}?${q}`, { scroll: false });
  };
}

/** One account at a time, each tool's in a group of its own: picking one switches the whole dashboard to it. */
export function AccountButton({ accounts, remembered }: { accounts: AccountRow[]; remembered: string | null }) {
  const params = useSearchParams(), choose = useChooseAccount();
  const pick = chooseAccount(accounts, normalizeAccountSpec(params.get("accounts")) ?? remembered);
  const { tz } = useDash();
  const [now] = useState(() => new Date());
  if (pick.kind === "none") return null;
  const one = accounts.find((a) => a.account === pick.account)!;
  const sub = !isClaudeAccount(one.account) ? planText(one) : one.email && one.displayName ? one.displayName : null;
  const groups = TOOLS.map((t) => [`${t.short} accounts`, accounts.filter((a) => toolOf(a.account) === t)] as const);

  return (
    <div className="min-w-0">
      <Menu>
        <MenuTrigger asChild>
          <button type="button" aria-label="Choose account" data-testid="account-switch" title={one.email ?? ""} className={buttonClass("outline", "lg", "h-9 sm:h-auto sm:min-h-8 sm:py-1")}>
            <UserRound />
            <span className="min-w-0 text-left">
              <span className="block max-w-[14rem] truncate text-sm" data-testid="account-email">{accountTitle(one)}</span>
              {sub ? <span className="hidden max-w-[14rem] truncate text-xs text-muted-foreground sm:block">{sub}</span> : null}
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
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
