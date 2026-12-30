"use client";
import { ArrowLeft, CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useDash } from "@/components/dashboard/state";
import { Button, buttonClass } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/dropdown";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleItem } from "@/components/ui/toggle-group";
import type { Metric, PctWindow, RangePreset, RangeState } from "@/lib/dashboard-types";
import { MAX_WEEK_SHIFT, periodName, shiftRange } from "@/lib/filters";
import { type PlanSource, showPctWindow } from "@/lib/limit-math";
import { boundLabel, rangeZone } from "@/lib/range-pick";
import { RangePicker } from "./range-picker";

const PRESETS: { id: RangePreset; label: string }[] = [
  { id: "1", label: "Today" }, { id: "7", label: "7 days" }, { id: "30", label: "30 days" }, { id: "90", label: "90 days" },
  { id: "365", label: "1 year" }, { id: "5h", label: "5-hour window" }, { id: "week", label: "Week window" },
];
const PHONE = new Set<RangePreset>(["1", "7", "week"]);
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
  const moreActive = custom || (preset !== "" && !PHONE.has(preset));
  const arrow = "size-11 sm:size-8 px-0";
  return (
    <div className="flex max-w-full items-center gap-1 overflow-x-auto">
      <Button variant="outline" size="lg" className={arrow} data-testid="range-prev" disabled={!arrows.previous} aria-label={`Previous ${step}`} title={`Previous ${step}`} onClick={() => shift(-1)}><ChevronLeft className="size-4" /></Button>
      <ToggleGroup type="single" aria-label="Date range" value={preset} onValueChange={(v) => v && setRange({ preset: v as RangePreset })} className="max-w-full overflow-x-auto">
        {PRESETS.filter((p) => wide || PHONE.has(p.id)).map((p) => (
          <ToggleItem key={p.id} className="max-sm:px-1.5 max-sm:text-xs" value={p.id} aria-label={p.label} onClick={() => { if (preset === p.id && "shift" in range && range.shift) setRange({ preset: p.id }); }}>
            {p.id === "week" || p.id === "7" ? (
              <><span className="max-[385px]:hidden">{p.label}</span><span className="min-[385px]:hidden">{p.id === "week" ? "Week" : "7d"}</span></>
            ) : p.label}
          </ToggleItem>
        ))}
      </ToggleGroup>
      <Popover open={open} onOpenChange={setOpen}>
        {wide ? (
          <PopoverTrigger asChild>
            <button type="button" aria-pressed={custom} className={buttonClass("outline", "sm", `h-9 gap-1.5 px-2.5 sm:h-8 ${custom ? "bg-muted" : ""}`)}>
              <CalendarDays className="size-3.5" aria-hidden />{custom ? customLabel(range, tz) : "Custom"}
            </button>
          </PopoverTrigger>
        ) : (
          <>
            <Menu>
              <MenuTrigger asChild>
                <Button variant="outline" aria-label="More ranges" className={`min-h-11 px-2.5 ${moreActive ? "bg-muted" : ""}`}>More</Button>
              </MenuTrigger>
              <MenuContent className="w-48" onCloseAutoFocus={(e) => e.preventDefault()}>
                {PRESETS.filter((p) => !PHONE.has(p.id)).map((p) => <MenuItem key={p.id} className="min-h-11" onSelect={() => setRange({ preset: p.id })}>{p.label}</MenuItem>)}
                <MenuItem className="min-h-11" onSelect={() => setTimeout(() => setOpen(true), 0)}><CalendarDays className="size-4" aria-hidden />{custom ? customLabel(range, tz) : "Custom range"}</MenuItem>
              </MenuContent>
            </Menu>
            <PopoverAnchor />
          </>
        )}
        <PopoverContent className="w-auto max-w-[calc(100vw-1rem)]"><RangePicker range={range} tz={tz} wide={wide} onApply={(r) => { setRange(r); setOpen(false); }} /></PopoverContent>
      </Popover>
      <Button variant="outline" size="lg" className={arrow} data-testid="range-next" disabled={!arrows.next} aria-label={`Next ${step}`} title={`Next ${step}`} onClick={() => shift(1)}><ChevronRight className="size-4" /></Button>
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
  return <Button variant="outline" size="sm" className="min-h-11 shrink-0 gap-1.5 px-2.5 sm:min-h-8" onClick={() => setRange(back)}><ArrowLeft aria-hidden />Back to {backName(back)}</Button>;
}

export function MeasureBar() {
  const { metric, setMetric, pctWindow, setPctWindow, data } = useDash();
  // Hidden when no selected account has a 5-hour limit (Ultra): the % view is weekly only.
  const acc = data as { account?: PlanSource; multi?: { accounts: PlanSource[] } } | null;
  const showWindow = showPctWindow(acc?.account, acc?.multi?.accounts);
  return (
    <>
      <ToggleGroup type="single" aria-label="Measure" value={metric} onValueChange={(v) => v && setMetric(v as Metric)} className="shrink-0">
        <ToggleItem value="tokens">Tokens</ToggleItem>
        <ToggleItem value="cost">Cost ($)</ToggleItem>
        <ToggleItem value="pct" title="Usage as a share of the 5-hour or weekly limit of the account">% of limit</ToggleItem>
      </ToggleGroup>
      {metric === "pct" && showWindow ? (
        <ToggleGroup type="single" aria-label="Limit window" value={pctWindow} onValueChange={(v) => v && setPctWindow(v as PctWindow)} className="shrink-0">
          <ToggleItem value="five_hour">5-hour</ToggleItem>
          <ToggleItem value="seven_day">Weekly</ToggleItem>
        </ToggleGroup>
      ) : null}
    </>
  );
}
