"use client";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";

export function ThemeSwitch() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <button type="button" aria-label="Toggle light and dark theme" title="Toggle light and dark theme"
      className="frame-action" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
      <Moon className="size-[1.125rem] dark:hidden" />
      <Sun className="hidden size-[1.125rem] dark:block" />
    </button>
  );
}
