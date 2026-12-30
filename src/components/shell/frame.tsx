import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { ThemeSwitch } from "./theme-switch";

export function Frame({ children, back = false }: { children?: React.ReactNode; back?: boolean }) {
  return (
    <header className="border-b bg-card pt-[env(safe-area-inset-top)]">
      <div className="frame flex flex-wrap items-center gap-x-1 sm:gap-x-5 xl:gap-x-8">
        <div className="flex min-h-16 items-center gap-2 max-[355px]:gap-1 text-base min-[355px]:text-[1.0625rem] font-bold tracking-[-.045em] min-[380px]:text-xl sm:min-h-[4.5rem] sm:text-[1.375rem]">
          <svg aria-hidden viewBox="0 0 32 26" className="w-6 max-[355px]:w-5 fill-brand-mark min-[380px]:w-7 sm:w-8">
            <path d="M0 23 7 5h6L6 23zm9 0L18 0h6l-9 23zm9 0 6-15h6l-6 15z" />
          </svg>
          Agent Token Tracker
        </div>
        {children ?? (
          <div className="ml-auto flex items-center gap-1 sm:gap-4">
            {back && <Link href="/" className="flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm font-medium text-brand hover:bg-brand-soft" aria-label="Back to dashboard"><ArrowLeft className="size-4" /><span className="hidden sm:inline">Dashboard</span></Link>}
            <ThemeSwitch />
          </div>
        )}
      </div>
    </header>
  );
}
