"use client";
import { TIER_NAME as NAMES } from "@/lib/tiers";
import { Command } from "cmdk";
import { Check, GitBranch, ListFilter, Minus, Monitor, Search, X } from "lucide-react";
import { useDash } from "@/components/dashboard/state";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { FACETS, type Facet, type FacetOption, NO_PROJECT } from "@/lib/dashboard-types";
import { clearFilters, groupModelsByTier, hasFilters, pills, removeValue, tierState, toggleTier, toggleValue } from "@/lib/filters";
import { sourceLabel } from "@/lib/source";

export const FACET_LABEL: Record<Facet, string> = { person: "Person", pc: "Source", project: "Project", category: "Category", model: "Model", kind: "Agent" };
const TIER_NAME: Record<string, string> = NAMES;
const tierVar = (t: string) => `var(--tier-${t in TIER_NAME ? t : "other"})`;

const row = "group/command-item relative flex min-h-9 cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[selected=true]:bg-muted data-[selected=true]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";
function Box({ state }: { state: "none" | "some" | "all" }) {
  return (
    <span aria-hidden className={`flex size-4 shrink-0 items-center justify-center rounded-[4px] border ${state === "none" ? "border-input" : "border-primary bg-primary text-primary-foreground"}`}>
      {state === "all" ? <Check className="size-3.5" /> : state === "some" ? <Minus className="size-3.5" /> : null}
    </span>
  );
}
const Count = ({ n }: { n: number }) => <span className="text-xs tabular-nums text-muted-foreground">{n}</span>;

function Item({ facet, o, on, indent, toggle }: { facet: Facet; o: FacetOption; on: boolean; indent?: boolean; toggle: () => void }) {
  const src = facet === "pc" ? sourceLabel(o.value) : null;
  return (
    <Command.Item value={`${facet}:${o.value}`} keywords={[o.label]} onSelect={toggle} data-checked={on} className={`${row} ${indent ? "pl-8" : ""}`}>
      <Box state={on ? "all" : "none"} />
      {src ? (src.kind === "github" ? <GitBranch className="size-3.5" aria-hidden /> : <Monitor className="size-3.5" aria-hidden />) : null}
      <span className="min-w-0 flex-1 truncate">{src ? src.label : o.label}</span>
      <Count n={o.count} />
      <Check className={`ml-auto ${on ? "opacity-100" : "opacity-0"}`} aria-hidden />
    </Command.Item>
  );
}

function Groups() {
  const { facets, filters, setFilters } = useDash();
  if (!facets) return null;
  return FACETS.map((facet) => {
    let opts = facets[facet];
    if (!opts?.length) return null;
    if (facet === "project") opts = [...opts.filter((o) => o.value === NO_PROJECT), ...opts.filter((o) => o.value !== NO_PROJECT)];
    const picked = filters[facet];
    return (
      <Command.Group key={facet} heading={FACET_LABEL[facet]} className="overflow-hidden p-1 text-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground">
        {facet === "model"
          ? groupModelsByTier(opts).flatMap(({ tier, options }) => {
              const ids = options.map((o) => o.value), st = tierState(ids, picked);
              return [
                <Command.Item key={`t-${tier}`} value={`model-tier:${tier}`} keywords={[TIER_NAME[tier] ?? tier, ...ids]} onSelect={() => setFilters({ ...filters, model: toggleTier(picked, ids) })} className={row}>
                  <Box state={st} />
                  <i aria-hidden className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: tierVar(tier) }} />
                  <span className="min-w-0 flex-1 truncate">{TIER_NAME[tier] ?? "Other"}</span>
                  <Count n={options.reduce((n, o) => n + o.count, 0)} />
                  <Check className="ml-auto opacity-0" aria-hidden />
                </Command.Item>,
                ...options.map((o) => <Item key={o.value} facet="model" o={o} indent on={picked.includes(o.value)} toggle={() => setFilters(toggleValue(filters, "model", o.value))} />),
              ];
            })
          : opts.map((o) => <Item key={o.value} facet={facet} o={o} on={picked.includes(o.value)} toggle={() => setFilters(toggleValue(filters, facet, o.value))} />)}
      </Command.Group>
    );
  });
}

/** Short path to one device. The filter popover still supports arbitrary subsets. */
export function DevicePicker() {
  const { facets, filters, setFilters } = useDash();
  const options = [...new Set([...(facets?.pc.map((o) => o.value) ?? []), ...filters.pc])];
  const many = filters.pc.length > 1;
  return (
    <select className="picker max-w-36 flex-1 truncate px-2 max-[550px]:text-[.8125rem] sm:flex-none"
      aria-label="Device" value={many ? "group" : filters.pc.length ? "pc:" + filters.pc[0] : ""}
      onChange={(e) => setFilters({ ...filters, pc: e.target.value ? [e.target.value.slice(3)] : [] })}>
      <option value="">All devices</option>
      {many && <option disabled value="group">{filters.pc.length} devices</option>}
      {options.map((pc) => <option key={pc} value={"pc:" + pc}>{pc}</option>)}
    </select>
  );
}

export function FilterButton() {
  const { filters } = useDash();
  const n = FACETS.reduce((s, f) => s + filters[f].length, 0);
  return (
    <div className="facets shrink-0">
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" aria-label="Filter" title="Filter by person, device, project, model and more" className="picker px-2.5">
            <ListFilter className="size-4" aria-hidden /><span className="sr-only">Filter</span>
            {n > 0 ? <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{n}</span> : null}
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-[min(22rem,calc(100vw-2rem))]">
          <Command className="flex size-full flex-col overflow-hidden rounded-xl bg-popover p-1 text-popover-foreground">
            <div className="p-1 pb-0">
              <div className="relative flex h-8 w-full min-w-0 items-center rounded-lg border border-input/30 bg-input/30">
                <Search className="ml-2 size-4 shrink-0 opacity-50" aria-hidden />
                <Command.Input placeholder="Search filters" className="w-full bg-transparent pl-1.5 text-sm outline-hidden" />
              </div>
            </div>
            <Command.List className="max-h-[min(24rem,60vh)] scroll-py-1 overflow-x-hidden overflow-y-auto outline-none">
              <Command.Empty className="py-6 text-center text-sm">No matching values.</Command.Empty>
              <Groups />
            </Command.List>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function FilterPills() {
  const { filters, setFilters, facets } = useDash();
  if (!hasFilters(filters)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="scrollbar-thin flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0 sm:pr-0">
        {pills(filters, facets).map((p) => (
          <span key={`${p.facet}:${p.value}`} data-testid="filter-pill" className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border bg-card pl-2.5 pr-1 text-sm">
            <span className="text-muted-foreground">{FACET_LABEL[p.facet]}:</span>
            <span className="max-w-[16rem] truncate">{p.label}</span>
            <button type="button" aria-label={`Remove ${FACET_LABEL[p.facet]} ${p.label}`} className="grid size-5 place-items-center rounded-full hover:bg-muted" onClick={() => setFilters(removeValue(filters, p.facet, p.value))}><X className="size-3" aria-hidden /></button>
          </span>
        ))}
        <button type="button" className="h-7 shrink-0 rounded-md px-2 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => setFilters(clearFilters())}>Clear all</button>
      </div>
    </div>
  );
}
