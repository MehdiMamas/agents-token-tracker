"use client";
import { ToggleGroup as T } from "radix-ui";
import type { ComponentProps } from "react";
import { twMerge } from "tailwind-merge";

export function ToggleGroup({ className = "", ...p }: ComponentProps<typeof T.Root>) {
  return <T.Root data-slot="toggle-group" data-variant="outline" data-spacing="0" className={twMerge("group/toggle-group flex w-fit flex-row items-center rounded-lg", className)} {...p} />;
}
const item = "shrink-0 rounded-none px-2 first:rounded-l-lg last:rounded-r-lg border border-l-0 first:border-l border-input bg-transparent focus:z-10 focus-visible:z-10 inline-flex items-center justify-center gap-1 text-sm font-medium whitespace-nowrap transition-all outline-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 data-[state=on]:bg-muted h-8 min-w-8 min-h-11 sm:min-h-8";
export const ToggleItem = ({ className = "", ...p }: ComponentProps<typeof T.Item>) => <T.Item data-slot="toggle-group-item" data-variant="outline" className={twMerge(item, className)} {...p} />;
