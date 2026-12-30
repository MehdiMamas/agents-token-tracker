import { Button } from "@/components/ui/button";

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next = "/", error } = await searchParams;
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 px-[max(1rem,env(safe-area-inset-left))] py-[env(safe-area-inset-top)]">
      <h1 className="text-2xl font-semibold tracking-tight">Agent Token Tracker</h1>
      <form method="post" action="/api/login" className="flex flex-col gap-3 rounded-xl border bg-card p-5">
        <label htmlFor="key" className="text-sm font-medium">Your tracker key</label>
        <input
          type="password" id="key" name="key" autoComplete="current-password" required autoFocus data-slot="input"
          className="h-10 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
        />
        <input type="hidden" name="next" value={next} />
        {error ? <p role="alert" className="text-sm text-crit">{error === "down" ? "Sign-in is unavailable right now. Try again in a minute." : "That key was not accepted."}</p> : null}
        <Button type="submit">Sign in</Button>
      </form>
    </main>
  );
}
