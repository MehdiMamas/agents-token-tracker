"use client";
// A Codex account's whole use per day as OpenAI counts it. Cloud tasks leave no log on any computer, so only their tokens are known.
import { useDash } from "@/components/dashboard/state";
import { hasFilters } from "@/lib/filters";
import { compact, int } from "@/lib/format";

const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const Dot = ({ className }: { className: string }) => <span aria-hidden className={`mr-1.5 inline-block size-2.5 rounded-sm ${className}`} />;
const LOGGED = "bg-foreground/70", REST = "bg-foreground/25";

export function AccountDays() {
  const { data, otherTool, tool, filters } = useDash();
  const a = data?.accountDays;
  if (!otherTool || !a || hasFilters(filters)) return null;
  const days = a.days, total = days.reduce((s, d) => s + d.tokens, 0);
  // a log can run ahead of OpenAI's count for a while; the split never exceeds the day's total
  const rest = days.reduce((s, d) => s + Math.max(0, d.tokens - d.logged), 0), max = Math.max(1, ...days.map((d) => d.tokens));
  return (
    <section aria-label="Whole account" data-testid="account-days" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <h2 className="text-sm font-medium">All use of this account, counted by {tool.maker}</h2>
      {a.since === null ? <p className="text-sm text-muted-foreground">No totals yet. They come from {tool.name} on a computer that has the tracker.</p>
        : !days.length ? <p className="text-sm text-muted-foreground">{tool.maker} has no tokens for the days in this range.</p> : (
          <>
            <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
              <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums" title={int(total)}>{compact(total)} <span className="text-xl font-medium text-muted-foreground">tokens</span></p>
              <p className="text-sm tabular-nums"><Dot className={LOGGED} />{compact(total - rest)} <span className="text-muted-foreground">in the logs, with model and cost</span></p>
              <p className="text-sm tabular-nums"><Dot className={REST} />{compact(rest)} <span className="text-muted-foreground">cloud tasks and other devices, tokens only</span></p>
            </div>
            <ol className="flex h-24 items-end gap-0.5" aria-label="Tokens per day">
              {days.map((d) => {
                const known = Math.min(d.logged, d.tokens), text = `${dayName(d.day)}: ${compact(d.tokens)} tokens, ${compact(known)} in the logs`;
                return (
                  <li key={d.day} title={text} aria-label={text} className="flex h-full max-w-16 min-w-0 flex-1 flex-col justify-end">
                    <span className={`block rounded-t-sm ${REST}`} style={{ height: `${((d.tokens - known) / max) * 100}%` }} />
                    <span className={`block ${LOGGED}`} style={{ height: `${(known / max) * 100}%` }} />
                  </li>
                );
              })}
            </ol>
            <p className="text-xs text-muted-foreground">{days.length === 1 ? dayName(days[0].day) : `${dayName(days[0].day)} to ${dayName(days[days.length - 1].day)}, days with use`}. {tool.maker} counts whole days in UTC, so this can include hours outside the range above.</p>
          </>
        )}
    </section>
  );
}
