"use client";
import { useState } from "react";
import { DayPicker } from "react-day-picker";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button, buttonClass } from "@/components/ui/button";
import { type Pick, clickDay, pickFrom, summarize, toRange } from "@/lib/range-pick";
import type { RangeState } from "@/lib/dashboard-types";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const day = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const hours = (max: number) => Array.from({ length: max + 1 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>);
const sel = "h-8 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";
const nav = (cls: string) => buttonClass("ghost", "lg", `size-(--cell-size) p-0 select-none aria-disabled:opacity-50 ${cls}`);

export function RangePicker({ range, tz, wide, onApply }: { range: RangeState; tz: string; wide: boolean; onApply: (r: RangeState) => void }) {
  const custom = !("preset" in range);
  const init = custom ? pickFrom(range, tz) : null;
  const [pick, setPick] = useState<Pick>(init?.pick ?? { start: null, end: null, next: "start" });
  const [startHour, setStartHour] = useState(init?.startHour ?? 0);
  const [endHour, setEndHour] = useState(init?.endHour ?? 24);
  const result = toRange(pick, startHour, endHour, tz);
  const sameDay = pick.start !== null && pick.start === pick.end;
  const summary = result ? summarize(result, tz) : pick.end ? "End must be after start" : "Choose a start and an end day";
  const selected = pick.start ? { from: day(pick.start), to: pick.end ? day(pick.end) : undefined } : undefined;
  return (
    <>
      <p aria-live="polite" data-testid="range-status" className="px-3 pt-3 text-sm font-medium">{pick.next === "end" ? "Pick end" : "Pick start"}</p>
      <DayPicker
        mode="range" selected={selected} numberOfMonths={wide ? 2 : 1} defaultMonth={pick.start ? day(pick.start) : new Date()}
        onDayClick={(d) => setPick((p) => clickDay(p, iso(d)))}
        className="w-fit group/calendar bg-transparent p-2 [--cell-radius:var(--radius-md)] [--cell-size:--spacing(7)]"
        classNames={{
          root: "w-fit", months: "relative flex flex-col gap-4 md:flex-row",
          nav: "absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1",
          button_previous: nav(""), button_next: nav(""),
          month: "flex w-full flex-col gap-4", month_caption: "flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)",
          caption_label: "font-medium select-none text-sm", month_grid: "w-full border-collapse",
          weekdays: "flex", weekday: "flex-1 rounded-(--cell-radius) text-[0.8rem] font-normal text-muted-foreground select-none",
          week: "mt-2 flex w-full",
          day: "group/day relative aspect-square h-full w-full rounded-(--cell-radius) p-0 text-center select-none",
          day_button: "relative isolate z-10 flex aspect-square size-auto w-full min-w-(--cell-size) flex-col items-center justify-center gap-1 rounded-lg border-0 leading-none font-normal hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 outline-none",
          range_start: "[&>button]:rounded-(--cell-radius) [&>button]:bg-primary [&>button]:text-primary-foreground [&>button:hover]:bg-primary",
          range_end: "[&>button]:rounded-(--cell-radius) [&>button]:bg-primary [&>button]:text-primary-foreground [&>button:hover]:bg-primary",
          range_middle: "[&>button]:rounded-none [&>button]:bg-muted [&>button]:text-foreground",
          today: "rounded-(--cell-radius) bg-muted text-foreground", outside: "text-muted-foreground",
        }}
        components={{ Chevron: ({ orientation }) => (orientation === "left" ? <ChevronLeft className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />) }}
      />
      <div className="flex flex-col gap-3 border-t p-3">
        <div className="flex items-end gap-3">
          <label className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground" htmlFor="range-start-hour">Start hour
            <select id="range-start-hour" className={sel} value={startHour} onChange={(e) => setStartHour(Number(e.target.value))}>{hours(23)}</select>
          </label>
          <label className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground" htmlFor="range-end-hour">End hour
            <select id="range-end-hour" className={sel} value={endHour} onChange={(e) => setEndHour(Number(e.target.value))}>{hours(24)}</select>
          </label>
        </div>
        <p data-testid="range-summary" className="text-sm tabular-nums">{summary}</p>
        <p className="text-xs text-muted-foreground">Hours are in your time zone. The start hour is included, the end hour is not{sameDay ? "; same day: the end hour must be after the start" : ""}.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => { setPick({ start: null, end: null, next: "start" }); setStartHour(0); setEndHour(24); }}>Clear</Button>
          <Button size="sm" disabled={!result} onClick={() => result && onApply(result)}>Apply</Button>
        </div>
      </div>
    </>
  );
}
