export const TABS = [
  { id: "home", href: "/", label: "Overview", title: "Usage overview" },
  { id: "spend", href: "/spend", label: "History", title: "Session history" },
  { id: "machines", href: "/machines", label: "Devices", title: "Devices & sync" },
  { id: "quality", href: "/quality", label: "Quality", title: "Work quality" },
] as const;
export type TabId = (typeof TABS)[number]["id"];

export function currentTab(pathname: string) {
  return TABS.find((t) => t.href === "/" + (pathname.split("/")[1] ?? "")) ?? TABS[0];
}

export function tabHref(href: string, search: string): string {
  const q = search.replace(/^\?/, "");
  return q ? `${href}?${q}` : href;
}
