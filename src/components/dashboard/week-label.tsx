"use client";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleItem } from "@/components/ui/toggle-group";
import { useDash } from "@/components/dashboard/state";
import { hasFilters, resolveRange } from "@/lib/filters";
import { compact } from "@/lib/format";
import { boundLabel, rangeZone } from "@/lib/range-pick";

const left = (ms: number) => {
  const h = Math.max(0, Math.floor(ms / 3_600_000)), d = Math.floor(h / 24), r = h % 24;
  return `${d ? `${d} d ` : ""}${r || !d ? `${r} h ` : ""}left`;
};
const PILL = "rounded-lg border-l tabular-nums"; // separate buttons, so they can wrap on a phone
type Periods = { periods: { from: string; to: string; tokens: number }[]; selected: number };

/** "Week · Nov 22 15:00 → Nov 29 15:00 · 2 d 5 h left", shown only for the week and 5-hour windows. A week the limit was reset in lists its limit windows, each of which can be opened alone. */
export function WeekLabel() {
  const { range, setRange, tz, weekEnd, fiveEnd, data, loading, otherTool, tool } = useDash();
  if (!("preset" in range) || (range.preset !== "week" && range.preset !== "5h")) return null;
  const now = new Date(), w = resolveRange(range, now, range.preset === "5h" ? fiveEnd : weekEnd, tz);
  const shifted = !!range.shift, to = Date.parse(w.to.length === 13 ? `${w.to}:00:00Z` : w.to);
  // The list belongs to the loaded data: while another week loads it is left out rather than shown for the wrong week.
  const found = (data as unknown as { resetPeriods?: Periods } | null)?.resetPeriods;
  const parts = range.preset === "week" && found && found.periods[0].from === w.from && found.periods[found.periods.length - 1].to === w.to ? found.periods : null;
  const pick = (v: string) => setRange({ preset: "week", ...(range.shift ? { shift: range.shift } : {}), ...(v === "all" ? {} : { period: Number(v) }) });
  const n = (parts?.length ?? 1) - 1;
  return (
    <div className="flex flex-col gap-2">
      <p data-testid="week-label" className="flex items-center gap-2 text-sm text-muted-foreground">
        {range.preset === "5h" ? "5-hour window" : "Week"} · {boundLabel(w.from, false, tz)} → {boundLabel(w.to, true, tz)}
        {shifted ? ` ${rangeZone(w, tz)}` : ` · ${left(to - +now)}`}
        {shifted ? <Button variant="outline" size="sm" data-testid="this-week" onClick={() => setRange({ preset: range.preset })}>Current window</Button> : null}
      </p>
      {parts ? (
        <div data-testid="week-resets" className={`flex flex-col gap-1.5 ${loading ? "opacity-60" : ""}`}>
          <p className="text-sm">The limit was reset {n === 1 ? "once" : `${n} times`} in this week{otherTool ? `. ${tool.maker} sometimes gives the full limit back before the planned day, and the next 7 days then start at your first use.` : "."}</p>
          <ToggleGroup type="single" aria-label="Part of the week" value={range.period === undefined ? "all" : String(range.period)} onValueChange={(v) => v && pick(v)} className="h-auto w-full flex-wrap gap-1.5">
            <ToggleItem value="all" className={PILL}>Whole week</ToggleItem>
            {parts.map((p, i) => <ToggleItem key={p.from} value={String(i)} className={PILL}>{boundLabel(p.from, false, tz)} → {boundLabel(p.to, true, tz)} · {compact(p.tokens)}</ToggleItem>)}
          </ToggleGroup>
        </div>
      ) : null}
    </div>
  );
}

const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** Codex days with use by OpenAI's count and not one token in any log: the chart has no bar there, and this says why. */
export function DaysWithoutLogs() {
  const { data, otherTool, tool, filters } = useDash();
  const none = (data?.accountDays?.days ?? []).filter((d) => d.tokens > 0 && d.logged === 0);
  if (!otherTool || !none.length || hasFilters(filters)) return null;
  const names = none.map((d) => DAY.format(new Date(`${d.day}T12:00:00Z`)));
  return (
    <p data-testid="days-without-logs" className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
      The chart is empty on {names.length > 8 ? `${names.slice(0, 8).join(", ")} and ${names.length - 8} more days` : names.join(", ")}, but the account was used: {compact(none.reduce((s, d) => s + d.tokens, 0))} tokens by {tool.maker}&apos;s count (UTC days). No log on a computer with the tracker covers them, so their model and cost are unknown.
    </p>
  );
}
