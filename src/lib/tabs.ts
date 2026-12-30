export const TABS = [
  { id: "home", href: "/", label: "Overview", title: "Usage overview" },
  { id: "history", href: "/history", label: "History", title: "Session history" },
  { id: "devices", href: "/devices", label: "Devices", title: "Devices & sync" },
  { id: "sources", href: "/sources", label: "Sources", title: "Data sources" },
  { id: "quality", href: "/quality", label: "Quality", title: "Work quality" },
] as const;
export type TabId = (typeof TABS)[number]["id"];

export function currentTab(pathname: string) {
  const path = "/" + (pathname.split("/")[1] ?? "");
  const href = path === "/spend" ? "/history" : path === "/machines" ? "/devices" : path;
  return TABS.find((t) => t.href === href) ?? TABS[0];
}

export function tabHref(href: string, search: string): string {
  const q = search.replace(/^\?/, "");
  return q ? `${href}?${q}` : href;
}
