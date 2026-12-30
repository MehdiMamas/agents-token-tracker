import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { DashboardProvider } from "@/components/dashboard/state";
import { CostNote } from "@/components/dashboard/cost-note";
import { AccountsGate } from "@/components/dashboard/states";
import { accountList, Header } from "@/components/shell/header";
import { UsageOnly } from "@/components/shell/tab-nav";
import { ACCOUNT_COOKIE, normalizeAccountSpec } from "@/lib/accounts-shared";
import { isOwner } from "@/lib/auth";
import { isLocal } from "@/lib/local";
import { pagePerson } from "@/lib/page-person";

export const dynamic = "force-dynamic";

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const person = await pagePerson();
  if (!person) redirect("/login");
  const remembered = normalizeAccountSpec(decodeURIComponent((await cookies()).get(ACCOUNT_COOKIE)?.value ?? ""));
  const accounts = await accountList(person);
  return (
    <Suspense>
      <DashboardProvider viewer={JSON.stringify([person.id, person.role, person.scope, !!person.viewOnly])} owner={isOwner(person)} viewOnly={person.viewOnly} remembered={remembered} accounts={accounts ?? []} local={isLocal()}>
        <Header person={person} accounts={accounts ?? []} />
        <main className="frame dashboard pb-[max(2rem,env(safe-area-inset-bottom))]">
          <AccountsGate accounts={accounts}>{children}</AccountsGate>
          <footer className="mt-6 flex flex-wrap justify-between gap-3 text-xs leading-5 text-muted-foreground">
            <UsageOnly><CostNote /></UsageOnly>
            {isLocal() || person.viewOnly ? null : <p className="flex flex-wrap gap-x-4">
              <a className="text-brand hover:underline" href="/api/installer">Download install.py</a>
              <a className="text-brand hover:underline" href="/install">Install or update</a>
            </p>}
          </footer>
        </main>
      </DashboardProvider>
    </Suspense>
  );
}
