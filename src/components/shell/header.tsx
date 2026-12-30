import { Suspense } from "react";
import { cookies } from "next/headers";
import { listAccounts } from "@/lib/accounts";
import { ACCOUNT_COOKIE, normalizeAccountSpec } from "@/lib/accounts-shared";
import { isOwner, type Person } from "@/lib/auth";
import { viewerOf } from "@/lib/viewer";
import { AccountButton } from "./account-button";
import { LiveStatus } from "./live-status";
import { FilterButton, FilterPills } from "./filter-bar";
import { BackButton, MeasureBar, RangeBar } from "./range-bar";
import { isLocal } from "@/lib/local";
import { Frame } from "./frame";
import { PageTitle, TabNav } from "./tab-nav";
import { ThemeSwitch } from "./theme-switch";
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
    <>
      <Frame>
        <Suspense><TabNav /></Suspense>
        <div className="ml-auto flex items-center min-[355px]:gap-0.5 sm:gap-2">
          <LiveStatus />
          <ThemeSwitch />
          <UserMenu owner={isOwner(person)} person={person.name} admin={person.role === "admin"} local={isLocal()} />
        </div>
      </Frame>
      <div className="frame mt-5 mb-4 flex flex-col gap-3 sm:mt-8 sm:mb-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <PageTitle />
          <div data-testid="header-row-2" className="flex w-full min-w-0 flex-wrap items-center gap-2 min-[1100px]:w-auto">
            <Suspense><AccountButton accounts={accounts} remembered={remembered} /></Suspense>
            <FilterButton />
            <MeasureBar />
            <RangeBar />
          </div>
        </div>
        <BackButton />
        <FilterPills />
      </div>
    </>
  );
}
