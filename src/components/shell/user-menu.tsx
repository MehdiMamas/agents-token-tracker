"use client";
import { Download, KeyRound, LogOut, Monitor, Moon, Sun, User, Users } from "lucide-react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { useState, useSyncExternalStore } from "react";
import { useDash } from "@/components/dashboard/state";
import { forgetSelections } from "@/lib/tab-selection";
import { ViewAccess } from "@/components/shell/view-access";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/dropdown";

const noop = () => () => {};
async function forget() {
  forgetSelections();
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
      <Menu>
        <MenuTrigger aria-label={`Account menu for ${person}`} className="frame-action gap-1.5 sm:w-auto sm:bg-muted sm:px-2.5 sm:text-foreground">
          <User className="size-[1.125rem] sm:size-4" />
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
