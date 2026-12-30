"use client";
import { DropdownMenu as M } from "radix-ui";
import type { ComponentProps } from "react";

export const Menu = M.Root;
export const MenuTrigger = M.Trigger;
export const MenuRadioGroup = M.RadioGroup;
const item = "relative flex cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

export function MenuContent({ className = "", ...p }: ComponentProps<typeof M.Content>) {
  return (
    <M.Portal>
      <M.Content align="end" sideOffset={4} className={`z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 ${className}`} {...p} />
    </M.Portal>
  );
}
export const MenuLabel = ({ className = "", ...p }: ComponentProps<typeof M.Label>) => <M.Label className={`px-1.5 py-1 text-xs font-normal text-muted-foreground ${className}`} {...p} />;
export const MenuSeparator = () => <M.Separator className="-mx-1 my-1 h-px bg-border" />;
export const MenuItem = ({ className = "", ...p }: ComponentProps<typeof M.Item>) => <M.Item className={`${item} pr-1.5 ${className}`} {...p} />;
export const MenuRadioItem = ({ className = "", children, ...p }: ComponentProps<typeof M.RadioItem>) => (
  <M.RadioItem className={`${item} ${className}`} {...p}>
    {children}
    <M.ItemIndicator className="absolute right-2">{/* check mark */}
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20 6 9 17l-5-5" /></svg>
    </M.ItemIndicator>
  </M.RadioItem>
);
export const MenuCheckboxItem = ({ className = "", children, ...p }: ComponentProps<typeof M.CheckboxItem>) => (
  <M.CheckboxItem className={`${item} ${className}`} {...p}>
    {children}
    <M.ItemIndicator className="pointer-events-none absolute right-2 flex items-center justify-center">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20 6 9 17l-5-5" /></svg>
    </M.ItemIndicator>
  </M.CheckboxItem>
);
