import { Suspense } from "react";
import { cookies } from "next/headers";
import { listAccounts } from "@/lib/accounts";
import { ACCOUNT_COOKIE, normalizeAccountSpec } from "@/lib/accounts-shared";
import type { Person } from "@/lib/auth";
import { viewerOf } from "@/lib/viewer";
import { AccountButton } from "./account-button";
import { LiveStatus } from "./live-status";
import { FilterButton, FilterPills } from "./filter-bar";
import { BackButton, MeasureBar, RangeBar } from "./range-bar";
import { isLocal } from "@/lib/local";
import { UserMenu } from "./user-menu";

export async function accountList(person: Person) {
  try {
    return (await listAccounts(await viewerOf(person))).map(({ account, email, displayName, plan, lastSeen, pcs }) => ({ account, email, displayName, plan, lastSeen, pcs }));
  } catch {
    return null; // the layout shows 'Could not load the accounts.'
  }
}

export async function Header({ person, accounts }: { person: Person; accounts: NonNullable<Awaited<ReturnType<typeof accountList>>> }) {
  const remembered = normalizeAccountSpec(decodeURIComponent((await cookies()).get(ACCOUNT_COOKIE)?.value ?? ""));
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-lg font-semibold tracking-tight">Agent Token Tracker</h1>
        <Suspense><AccountButton accounts={accounts} remembered={remembered} /></Suspense>
        <div className="ml-auto flex items-center gap-1">
          <LiveStatus />
          <UserMenu person={person.name} admin={person.role === "admin"} local={isLocal()} />
        </div>
      </div>
      <div data-testid="header-row-2" className="flex flex-wrap items-center gap-2">
        <RangeBar />
        <BackButton />
        <MeasureBar />
        <FilterButton />
      </div>
      <FilterPills />
    </header>
  );
}
