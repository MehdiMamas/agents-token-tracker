import { Suspense } from "react";
import { cookies } from "next/headers";
import { listAccounts } from "@/lib/accounts";
import { ACCOUNT_COOKIE, normalizeAccountSpec } from "@/lib/accounts-shared";
import { isOwner, type Person } from "@/lib/auth";
import { viewerOf } from "@/lib/viewer";
import { AccountButton } from "./account-button";
import { LiveStatus } from "./live-status";
import { DevicePicker, FilterButton, FilterPills } from "./filter-bar";
import { BackButton, MeasureBar, RangeBar } from "./range-bar";
import { isLocal } from "@/lib/local";
import { Frame } from "./frame";
import { PageTitle, TabNav, UsageOnly } from "./tab-nav";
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
      <div className="frame mt-5 mb-[15px] flex flex-col gap-3 min-[711px]:mt-[31px] min-[711px]:mb-[23px]">
        <div className="page-controls flex flex-wrap items-center justify-between gap-x-4 gap-y-3.5">
          <PageTitle />
          <UsageOnly>
            <div data-testid="header-row-2" className="selections flex w-full min-w-0 flex-wrap items-center gap-2 min-[1080px]:w-auto">
              <div className="sources flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
                <Suspense><AccountButton accounts={accounts} remembered={remembered} /></Suspense>
                <DevicePicker />
              </div>
              <FilterButton />
              <MeasureBar header />
              <RangeBar />
            </div>
          </UsageOnly>
        </div>
        <UsageOnly>
          <BackButton />
          <FilterPills />
        </UsageOnly>
      </div>
    </>
  );
}
