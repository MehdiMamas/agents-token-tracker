export const TABS = [
  { id: "home", href: "/", label: "Home" },
  { id: "spend", href: "/spend", label: "Spend" },
  { id: "quality", href: "/quality", label: "Quality" },
  { id: "machines", href: "/machines", label: "Machines" },
] as const;
export type TabId = (typeof TABS)[number]["id"];

export function tabOf(pathname: string): TabId {
  const first = pathname.split("/")[1] ?? "";
  return first === "spend" || first === "quality" || first === "machines" ? first : "home";
}
export function tabHref(href: string, search: string): string {
  const q = search.replace(/^\?/, "");
  return q ? `${href}?${q}` : href;
}
