"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { TABS, tabHref, tabOf } from "@/lib/tabs";

export function TabNav() {
  const active = tabOf(usePathname());
  const search = useSearchParams().toString();
  return (
    <nav aria-label="Sections" data-testid="tab-nav" className="fixed inset-x-0 bottom-0 z-40 border-t bg-background pb-[env(safe-area-inset-bottom)] sm:static sm:z-auto sm:border-t-0 sm:bg-transparent sm:pb-0">
      <ul className="flex sm:gap-1 sm:border-b">
        {TABS.map((t) => (
          <li key={t.id} className="flex-1 sm:flex-none">
            <Link
              href={tabHref(t.href, search)}
              aria-current={t.id === active ? "page" : undefined}
              className={`relative flex h-14 items-center justify-center whitespace-nowrap text-sm sm:-mb-px sm:inline-flex sm:h-auto sm:border-b-2 sm:px-3 sm:py-2 sm:font-medium ${t.id === active ? "font-bold text-foreground sm:border-foreground" : "text-muted-foreground hover:text-foreground sm:border-transparent"}`}
            >{t.label}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
