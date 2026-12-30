"use client";
import { ArrowLeft, CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { useDash } from "@/components/dashboard/state";
import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/dropdown";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { Metric, PctWindow, RangePreset, RangeState } from "@/lib/dashboard-types";
import { MAX_WEEK_SHIFT, periodName, shiftRange } from "@/lib/filters";
import { type PlanSource, showPctWindow } from "@/lib/limit-math";
import { boundLabel, rangeZone } from "@/lib/range-pick";
import { RangePicker } from "./range-picker";

const QUICK: { id: RangePreset; label: string; short: string }[] = [
  { id: "7", label: "7 days", short: "7D" }, { id: "14", label: "14 days", short: "14D" },
  { id: "30", label: "30 days", short: "30D" }, { id: "week", label: "Week window", short: "Week" },
];
const MORE: { id: RangePreset; label: string; short: string }[] = [
  { id: "1", label: "Today", short: "Today" },
  { id: "5h", label: "5-hour window", short: "5h" }, { id: "90", label: "90 days", short: "90D" }, { id: "365", label: "1 year", short: "1Y" },
];
const WIDE = "(min-width: 640px)";
const useWide = () => useSyncExternalStore(
  (f) => { const m = matchMedia(WIDE); m.addEventListener("change", f); return () => m.removeEventListener("change", f); },
  () => matchMedia(WIDE).matches, () => true);

function customLabel(r: { from: string; to: string }, tz: string) {
  if (r.from.length > 10 || r.to.length > 10) return `${boundLabel(r.from, false, tz)} to ${boundLabel(r.to, true, tz)} ${rangeZone(r, tz)}`;
  return `${r.from} to ${r.to}`; // v4 frames: ISO days, also for one day
}

export function weekArrows(range: RangeState) {
  const shift = "preset" in range && range.preset === "week" ? range.shift ?? 0 : null;
  return { previous: shift === null || shift > -MAX_WEEK_SHIFT, next: shift === null || shift < 0 };
}

export function RangeBar() {
  const { range, setRange, tz, weekEnd, fiveEnd } = useDash();
  const wide = useWide();
  const [open, setOpen] = useState(false);
  const custom = !("preset" in range);
  const preset = "preset" in range ? range.preset : "";
  const step = preset === "week" ? "week window" : periodName(range, tz);
  const arrows = weekArrows(range);
  const shift = (dir: 1 | -1) => setRange(shiftRange(range, dir, new Date(), "preset" in range && range.preset === "5h" ? fiveEnd : weekEnd, tz));
  const more = MORE.find((p) => p.id === preset);
  const stepClass = "flex h-full w-9 max-[355px]:w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-35 sm:w-8";
  const segment = "flex h-full min-w-0 flex-auto items-center justify-center rounded-md px-1 text-xs font-medium whitespace-nowrap text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:bg-primary aria-pressed:text-primary-foreground sm:flex-none sm:px-2.5 sm:text-[.8125rem]";
  return (
    <div role="group" aria-label="Date range" className="period flex h-11 w-full items-center gap-0.5 rounded-lg border bg-card p-[3px] sm:h-10 sm:w-auto">
      <div className="quick contents">
        {QUICK.map((p) => (
          <button key={p.id} type="button" aria-pressed={preset === p.id} aria-label={p.label} title={p.label} className={segment}
            onClick={() => setRange({ preset: p.id })}>
            {p.short}{p.id === "week" && <span className="hidden sm:inline">&nbsp;window</span>}
          </button>
        ))}
      </div>
      <div className="stepper contents">
        <button type="button" className={stepClass} data-testid="range-prev" disabled={!arrows.previous} aria-label={`Previous ${step}`} title={`Previous ${step}`} onClick={() => shift(-1)}><ChevronLeft className="size-4" /></button>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverAnchor asChild>
            <span className="flex h-full shrink-0">
              <Menu>
                <MenuTrigger asChild>
                  <button type="button" aria-label="More ranges" title={custom ? customLabel(range, tz) : more?.label ?? "More ranges"} aria-pressed={custom || !!more} className={`${segment} flex-none gap-0.5`}>
                    {custom || !more ? <CalendarDays className="size-4" /> : more.short}
                    <ChevronDown className="size-3.5" />
                  </button>
                </MenuTrigger>
                <MenuContent className="w-48" onCloseAutoFocus={(e) => { if (open) e.preventDefault(); }}>
                  <MenuRadioGroup value={preset} onValueChange={(v) => setRange({ preset: v as RangePreset })}>
                    {MORE.map((p) => <MenuRadioItem key={p.id} className="min-h-10" value={p.id}>{p.label}</MenuRadioItem>)}
                  </MenuRadioGroup>
                  <MenuSeparator />
                  <MenuItem className="min-h-10" onSelect={() => setTimeout(() => setOpen(true), 0)}><CalendarDays />Custom range</MenuItem>
                </MenuContent>
              </Menu>
            </span>
          </PopoverAnchor>
          <PopoverContent className="w-auto max-w-[calc(100vw-1rem)]"><RangePicker range={range} tz={tz} wide={wide} onApply={(r) => { setRange(r); setOpen(false); }} /></PopoverContent>
        </Popover>
        <button type="button" className={stepClass} data-testid="range-next" disabled={!arrows.next} aria-label={`Next ${step}`} title={`Next ${step}`} onClick={() => shift(1)}><ChevronRight className="size-4" /></button>
      </div>
    </div>
  );
}

export function backName(r: RangeState) {
  if (!("preset" in r)) return `${r.from} to ${r.to}`;
  if (r.preset === "week" || r.preset === "5h") return periodName(r);
  if (r.preset === "1") return "today";
  return r.preset === "365" ? "last year" : `last ${r.preset} days`;
}
export function BackButton() {
  const { back, setRange } = useDash();
  if (!back) return null;
  return <Button variant="outline" size="sm" className="min-h-11 max-w-full self-start gap-1.5 px-2.5 whitespace-normal sm:min-h-8" onClick={() => setRange(back)}><ArrowLeft aria-hidden />Back to {backName(back)}</Button>;
}

export function MeasureBar({ header = false }: { header?: boolean }) {
  const page = usePathname();
  const { metric, setMetric, pctWindow, setPctWindow, data } = useDash();
  if (header && ["/", "/history", "/spend"].includes(page)) return null;
  // Hidden when no selected account has a 5-hour limit (Ultra): the % view is weekly only.
  const acc = data as { account?: PlanSource; multi?: { accounts: PlanSource[] } } | null;
  const showWindow = showPctWindow(acc?.account, acc?.multi?.accounts);
  const name = metric === "tokens" ? "Tokens" : metric === "cost" ? "Cost ($)" : showWindow && pctWindow === "five_hour" ? "% 5-hour" : "% weekly";
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label={`Measure, ${name}`} className="measure picker">
          {name}<ChevronDown className="size-3.5 text-muted-foreground" />
        </button>
      </MenuTrigger>
      <MenuContent className="w-48">
        <MenuLabel>Measure</MenuLabel>
        <MenuRadioGroup value={metric} onValueChange={(v) => setMetric(v as Metric)}>
          <MenuRadioItem className="min-h-10" value="tokens">Tokens</MenuRadioItem>
          <MenuRadioItem className="min-h-10" value="cost">Cost ($)</MenuRadioItem>
          <MenuRadioItem className="min-h-10" value="pct">% of limit</MenuRadioItem>
        </MenuRadioGroup>
        {metric === "pct" && showWindow && <>
          <MenuSeparator />
          <MenuLabel>Limit window</MenuLabel>
          <MenuRadioGroup value={pctWindow} onValueChange={(v) => setPctWindow(v as PctWindow)}>
            <MenuRadioItem className="min-h-10" value="five_hour">5-hour</MenuRadioItem>
            <MenuRadioItem className="min-h-10" value="seven_day">Weekly</MenuRadioItem>
          </MenuRadioGroup>
        </>}
      </MenuContent>
    </Menu>
  );
}
