"use client";
import { Tooltip as T } from "radix-ui";
import type { ReactNode } from "react";

/** A short label on hover and keyboard focus; the trigger keeps its own element (`asChild`). */
export function Tip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <T.Provider delayDuration={150}>
      <T.Root>
        <T.Trigger asChild>{children}</T.Trigger>
        <T.Portal>
          <T.Content sideOffset={6} className="z-50 max-w-64 rounded-md bg-foreground px-2.5 py-1.5 text-xs text-background shadow-md">{text}</T.Content>
        </T.Portal>
      </T.Root>
    </T.Provider>
  );
}
