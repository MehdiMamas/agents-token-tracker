"use client";
import { Download, LogOut, Monitor, Moon, Sun, User, Users } from "lucide-react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { buttonClass } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/dropdown";

const noop = () => () => {};
async function forget() {
  try { await fetch("/api/logout", { method: "POST", redirect: "manual" }); } catch { /* the page still leaves */ }
  window.location.assign("/login");
}

export function UserMenu({ person, admin, local = false }: { person: string; admin: boolean; local?: boolean }) {
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  return (
    <Menu>
      <MenuTrigger aria-label={`Account menu for ${person}`} className={buttonClass("outline", "lg", "h-8 min-h-11 rounded-full sm:min-h-8")}>
        <User />
        <span className="hidden max-w-24 truncate text-sm sm:inline" data-testid="person-name">{person}</span>
      </MenuTrigger>
      <MenuContent className="w-56">
        <MenuLabel>Signed in as <span className="font-medium text-foreground">{person}</span></MenuLabel>
        <MenuSeparator />
        <MenuLabel>Theme</MenuLabel>
        <MenuRadioGroup value={mounted ? (theme ?? "system") : "system"} onValueChange={setTheme}>
          <MenuRadioItem value="light"><Sun />Light</MenuRadioItem>
          <MenuRadioItem value="dark"><Moon />Dark</MenuRadioItem>
          <MenuRadioItem value="system"><Monitor />System</MenuRadioItem>
        </MenuRadioGroup>
        {local ? null : <><MenuSeparator />
        {admin ? <MenuItem asChild><Link href="/people"><Users />People</Link></MenuItem> : null}
        <MenuItem asChild><Link href="/install"><Download />Install or update</Link></MenuItem>
        <MenuItem asChild><a href="/api/installer"><Download />Download installer</a></MenuItem>
        <MenuItem onSelect={forget}><LogOut />Forget key</MenuItem></>}
      </MenuContent>
    </Menu>
  );
}
