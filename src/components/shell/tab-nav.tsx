"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useDash } from "@/components/dashboard/state";
import { rangeCaption } from "@/lib/range-pick";
import { TABS, currentTab, tabHref } from "@/lib/tabs";

export function TabNav() {
  const active = currentTab(usePathname());
  const params = new URLSearchParams(useSearchParams().toString());
  params.delete("bucket"); // A bar scopes just the History drill-down.
  const search = params.toString();
  return (
    <nav aria-label="Sections" data-testid="tab-nav" className="order-last w-full pb-2 lg:order-none lg:w-auto lg:pb-0">
      <ul className="flex justify-between gap-0.5 sm:justify-start sm:gap-1">
        {TABS.map((t) => (
          <li key={t.id}>
            <Link
              href={tabHref(t.href, search)}
              aria-current={t === active ? "page" : undefined}
              className="flex h-10 items-center justify-center rounded-lg px-1.5 text-[.8125rem] max-[380px]:px-0.5 max-[380px]:text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-[current=page]:bg-brand-soft aria-[current=page]:text-brand sm:h-9 sm:px-3.5 sm:text-sm"
            >{t.label}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function useInventoryPage() {
  const { id } = currentTab(usePathname());
  return id === "devices" || id === "sources";
}

/** Device and source reports span all visible accounts and dates. */
export function UsageOnly({ children }: { children: ReactNode }) {
  return useInventoryPage() ? null : children;
}

export function PageTitle() {
  const { data, viewOnly, error, refetch, tz } = useDash();
  const inventory = useInventoryPage();
  const tab = currentTab(usePathname());
  return (
    <div className="min-w-0">
      <h1 className="page-heading">{tab.title}</h1>
      <div className="mt-[5px] flex min-h-5 flex-wrap items-center gap-2 text-[.8125rem] text-muted-foreground">
        {inventory ? <span>All visible accounts · All dates · {tz}</span> :
          data && <span data-testid="range-caption">{rangeCaption(data.range)}</span>}
        {data && error && (
          <button type="button" className="text-crit underline sm:hidden" onClick={refetch}>Update failed · Retry</button>
        )}
        {viewOnly && <span className="rounded-md bg-brand-soft px-2 py-1 text-xs font-medium text-brand">View only</span>}
      </div>
    </div>
  );
}
