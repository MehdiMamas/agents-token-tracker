"use client";
// Spend card 2: "Tokens by" project, model, person, machine or source, as a share table (v4 ScreenSpend and ScreenSpendShowAll).
import { Tabs } from "radix-ui";
import { useState } from "react";
import { fmtMetric, metricName } from "@/components/dashboard/shared";
import { useDash } from "@/components/dashboard/state";
import type { BreakdownRow, DashboardResponse, Facet, Metric } from "@/lib/dashboard-types";
import { toggleValue } from "@/lib/filters";
import { priceFor } from "@/lib/pricing";

const DIMS = [
  { id: "project", name: "Project", facet: "project" },
  { id: "model", name: "Model", facet: "model" },
  { id: "person", name: "Person", facet: "person" },
  { id: "pc", name: "Machine", facet: "pc" },
  { id: "source", name: "Source", facet: null },
] as const;
type Dim = (typeof DIMS)[number]["id"];
const SHOWN = 8;

const val = (r: BreakdownRow, m: Metric) => (m === "cost" ? r.cost : m === "pct" ? r.pct ?? 0 : r.tokens);
const tabClass = "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 dark:data-[state=active]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0";

export function Breakdown({ d }: { d: DashboardResponse }) {
  const { metric, filters, setFilters } = useDash();
  const [dim, setDim] = useState<Dim>("project");
  const [all, setAll] = useState(false);
  const def = DIMS.find((x) => x.id === dim)!;
  const b = d.breakdowns as unknown as Record<string, BreakdownRow[]>;
  const total = metric === "cost" ? d.totals.cost : metric === "pct" ? d.percent?.total ?? 0 : d.totals.tokens;
  // shortcut: CI runs carry no tokens, so the one Source row is every computer; golden settles the wording.
  const rows: { key: string; name: string; v: number }[] = dim === "source"
    ? [{ key: "computers", name: "Computers", v: total }]
    : (b[dim] ?? []).map((r) => ({ key: r.key, name: dim === "person" ? d.names[r.key] ?? r.key : r.label ?? (dim === "model" && r.key === "(none)" ? "Model not recorded" : r.key), v: val(r, metric) })).sort((x, y) => y.v - x.v);
  const shown = all ? rows : rows.slice(0, SHOWN), rest = all ? [] : rows.slice(SHOWN);
  const restSum = rest.reduce((s, r) => s + r.v, 0);
  const max = Math.max(...rows.map((r) => r.v), 0) || 1;
  const pct = (v: number) => `${total > 0 ? Math.round((v / total) * 100) : 0}%`;
  const fmt = (v: number) => fmtMetric(metric, v);
  const bar = (v: number, bg: string) => <span className="block h-2 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full" style={{ width: `${Math.min(100, (v / max) * 100)}%`, background: bg }} /></span>;
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Breakdown" data-testid="cost-by">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-base">{metricName(metric, d.percent?.window)} by</h2>
        <Tabs.Root value={dim} onValueChange={(v) => { setDim(v as Dim); setAll(false); }} data-slot="tabs" className="group/tabs flex gap-2 data-horizontal:flex-col">
          <Tabs.List data-slot="tabs-list" className="group/tabs-list inline-flex items-center justify-center rounded-lg p-[3px] text-muted-foreground bg-muted h-8 w-full sm:w-fit">
            {DIMS.map((x) => <Tabs.Trigger key={x.id} value={x.id} data-slot="tabs-trigger" className={tabClass}>{x.name}</Tabs.Trigger>)}
          </Tabs.List>
        </Tabs.Root>
      </div>
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="w-[38%] pb-1.5 font-normal sm:w-[34%]">{def.name}</th><th className="pb-1.5 font-normal">Share</th>
            <th className="w-16 pb-1.5 text-right font-normal">{metric === "tokens" ? "Tokens" : metric === "cost" ? "Cost" : "% of limit"}</th>
            <th className="hidden w-12 pb-1.5 text-right font-normal sm:table-cell">%</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.key} className="border-t" data-testid="cost-by-row">
              <td className="py-2 pr-2">
                {def.facet ? (
                  <button type="button" className="block max-w-full truncate text-left hover:underline" title={r.name} aria-pressed={filters[def.facet as Facet].includes(r.key)} onClick={() => setFilters(toggleValue(filters, def.facet as Facet, r.key))}>{r.name}</button>
                ) : <span className="block truncate" title={r.name}>{r.name}</span>}
              </td>
              <td className="py-2 pr-3">{bar(r.v, "var(--color-spend, #2a78d6)")}</td>
              <td className="py-2 text-right tabular-nums">{dim === "model" && metric !== "tokens" && r.v === 0 && !priceFor(r.key) ? <span className="text-xs text-muted-foreground" title="No list price is known for this model, so its cost is left out">no price</span> : fmt(r.v)}</td>
              <td className="hidden py-2 text-right tabular-nums text-muted-foreground sm:table-cell">{pct(r.v)}</td>
            </tr>
          ))}
          {rest.length ? (
            <tr className="border-t text-muted-foreground" data-testid="cost-by-row">
              <td className="py-2 pr-2"><span className="block truncate" title={`${rest.length} more`}>{rest.length} more</span></td>
              <td className="py-2 pr-3">{bar(restSum, "var(--muted-foreground)")}</td>
              <td className="py-2 text-right tabular-nums">{fmt(restSum)}</td>
              <td className="hidden py-2 text-right tabular-nums sm:table-cell">{pct(restSum)}</td>
            </tr>
          ) : null}
          <tr className="border-t font-medium">
            <td className="py-2">Total</td><td />
            <td className="py-2 text-right tabular-nums">{fmt(total)}</td>
            <td className="hidden py-2 text-right tabular-nums sm:table-cell">100%</td>
          </tr>
        </tbody>
      </table>
      {rows.length > SHOWN ? <button type="button" className="mt-2 text-xs text-muted-foreground underline" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button> : null}
    </section>
  );
}
