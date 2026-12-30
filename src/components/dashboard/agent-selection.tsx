"use client";
import { usePathname } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { AccountInfo } from "@/lib/accounts-shared";

type Selection = { accounts: AccountInfo[]; selected: string[]; select: (accounts: string[]) => void };
const Context = createContext<Selection>({ accounts: [], selected: [], select: () => {} });

/** Local to this Home view. The normal account picker remains the authority for other pages. */
export function AgentSelection({ accounts, children }: { accounts: AccountInfo[]; children: ReactNode }) {
  const [selected, select] = useState<string[]>([]);
  return <Context.Provider value={{ accounts, selected, select }}>{children}</Context.Provider>;
}

export function useAgents(account: string | null) {
  const { accounts, selected, select } = useContext(Context);
  const home = usePathname() === "/";
  const comparing = home && account && selected.length > 1 && selected[0] === account
    && selected.every((id) => accounts.some((a) => a.account === id));
  return { accounts, select, ids: comparing ? selected : account ? [account] : [], compare: comparing ? selected.join(",") : undefined };
}
