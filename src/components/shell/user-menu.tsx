"use client";
import { Download, KeyRound, LogOut, Monitor, Moon, Sun, User, Users } from "lucide-react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { useState, useSyncExternalStore } from "react";
import { useDash } from "@/components/dashboard/state";
import { ViewAccess } from "@/components/shell/view-access";
import { buttonClass } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/dropdown";

const noop = () => () => {};
async function forget() {
  try { await fetch("/api/logout", { method: "POST", redirect: "manual" }); } catch { /* the page still leaves */ }
  window.location.assign("/login");
}

export function UserMenu({ person, admin, owner = false, local = false }: { person: string; admin: boolean; owner?: boolean; local?: boolean }) {
  const { viewOnly } = useDash();
  const [manage, setManage] = useState(false);
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  return (
    <>
      {viewOnly && <span className="rounded-full border px-2 py-1 text-xs font-medium">View only</span>}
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
          {owner && <><MenuSeparator /><MenuItem onSelect={() => setManage(true)}><KeyRound />View-only access</MenuItem></>}
          {local || viewOnly ? null : <>
            <MenuSeparator />
            {admin ? <MenuItem asChild><Link href="/people"><Users />People</Link></MenuItem> : null}
            <MenuItem asChild><Link href="/install"><Download />Install or update</Link></MenuItem>
            <MenuItem asChild><a href="/api/installer"><Download />Download installer</a></MenuItem>
          </>}
          {(!local || viewOnly) && <MenuItem onSelect={forget}><LogOut />Forget key</MenuItem>}
        </MenuContent>
      </Menu>
      {manage && owner && <ViewAccess close={() => setManage(false)} />}
    </>
  );
}
