import type { ButtonHTMLAttributes } from "react";
import { twMerge } from "tailwind-merge";

const base = "group/button inline-flex shrink-0 items-center justify-center rounded-lg border bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";
const variants = {
  default: "border-transparent bg-primary text-primary-foreground hover:bg-primary/80",
  outline: "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
  ghost: "border-transparent hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
};
const sizes = {
  lg: "h-10 gap-1.5 px-2.5",
  sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2 text-[0.8rem] [&_svg:not([class*='size-'])]:size-3.5",
};
export const buttonClass = (variant: keyof typeof variants, size: keyof typeof sizes, extra = "") =>
  twMerge(base, variants[variant], sizes[size], extra);

export function Button({ variant = "default", size = "lg", className = "", ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants; size?: keyof typeof sizes }) {
  return <button data-slot="button" data-variant={variant} data-size={size} className={buttonClass(variant, size, className)} {...p} />;
}
