"use client";
import { Popover as P } from "radix-ui";
import type { ComponentProps } from "react";

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;
export const PopoverAnchor = P.Anchor;
export function PopoverContent({ className = "", ...p }: ComponentProps<typeof P.Content>) {
  return (
    <P.Portal>
      <P.Content align="start" sideOffset={4} collisionPadding={16} className={`z-50 flex origin-(--radix-popover-content-transform-origin) flex-col gap-2.5 rounded-lg bg-popover p-0 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden ${className}`} {...p} />
    </P.Portal>
  );
}
