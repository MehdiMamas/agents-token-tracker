import { Frame } from "@/components/shell/frame";
import { Button } from "@/components/ui/button";

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next = "/", error } = await searchParams;
  return (
    <>
      <Frame />
      <main className="frame flex min-h-[calc(90dvh-5rem)] items-center justify-center py-8">
        <form method="post" action="/api/login" className="panel flex w-full max-w-sm flex-col gap-3 p-6 sm:p-8">
          <h1 className="page-heading">Sign in</h1>
          <label htmlFor="key" className="mt-3 text-sm font-medium">Your tracker key</label>
          <input
            type="password" id="key" name="key" autoComplete="current-password" required autoFocus data-slot="input"
            className="h-11 w-full min-w-0 rounded-lg border border-input bg-transparent px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25"
          />
          <input type="hidden" name="next" value={next} />
          {error ? <p role="alert" className="text-sm text-crit">{error === "down" ? "Sign-in is unavailable right now. Try again in a minute." : "That key was not accepted."}</p> : null}
          <Button type="submit" className="mt-2 h-11 bg-brand text-card hover:bg-brand/90">Sign in</Button>
        </form>
      </main>
    </>
  );
}
