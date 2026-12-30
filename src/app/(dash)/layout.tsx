import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { DashboardProvider } from "@/components/dashboard/state";
import { CostNote } from "@/components/dashboard/cost-note";
import { SessionExportAccess } from "@/components/spend/session-export";
import { AccountsGate } from "@/components/dashboard/states";
import { accountList, Header } from "@/components/shell/header";
import { TabNav } from "@/components/shell/tab-nav";
import { ACCOUNT_COOKIE, normalizeAccountSpec } from "@/lib/accounts-shared";
import { isLocal, skipsSignIn } from "@/lib/local";
import { pagePerson } from "@/lib/page-person";

export const dynamic = "force-dynamic";

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const person = await pagePerson();
  if (!person) redirect("/login");
  const canExportSessions = isLocal() && person.role === "admin" && skipsSignIn(await headers(), "GET", false);
  const remembered = normalizeAccountSpec(decodeURIComponent((await cookies()).get(ACCOUNT_COOKIE)?.value ?? ""));
  const accounts = await accountList(person);
  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-4 px-4 py-4 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:px-6 sm:py-6">
      <Suspense>
        <DashboardProvider remembered={remembered} accounts={accounts ?? []} local={isLocal()}>
          <Header person={person} accounts={accounts ?? []} />
          <Suspense><TabNav /></Suspense>
          <AccountsGate accounts={accounts}>
            <SessionExportAccess allowed={canExportSessions}>{children}</SessionExportAccess>
          </AccountsGate>
          <footer className="space-y-2 border-t pt-4 text-sm text-muted-foreground">
            <CostNote />
            {isLocal() ? null : <p className="flex flex-wrap gap-x-4">
              <a className="underline underline-offset-4 hover:text-foreground" href="/api/installer">Download install.py</a>
              <a className="underline underline-offset-4 hover:text-foreground" href="/install">Install or update</a>
            </p>}
          </footer>
        </DashboardProvider>
      </Suspense>
    </div>
  );
}
