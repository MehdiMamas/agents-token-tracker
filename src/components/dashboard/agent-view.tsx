"use client";
import { useState, type ReactNode } from "react";
import { useChooseAccount } from "@/components/shell/account-button";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { accountLabel, type AccountInfo } from "@/lib/accounts-shared";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { int } from "@/lib/format";
import { TOOLS, toolById, toolOf } from "@/lib/tools";
import { useAgents } from "./agent-selection";
import { MainChart } from "./main-chart";
import { useDash } from "./state";

function Choices({ accounts, ids, apply }: { accounts: AccountInfo[]; ids: string[]; apply: (ids: string[]) => void }) {
  const [picked, setPicked] = useState(ids);
  return (
    <>
      <p className="text-xs text-muted-foreground">Choose one account per agent. The first selection sets the dates and limits.</p>
      {TOOLS.map((tool) => {
        const group = accounts.filter((a) => toolOf(a.account) === tool);
        if (!group.length) return null;
        return (
          <fieldset key={tool.id} className="grid min-w-0 gap-1">
            {group.length > 1 ? <legend className="font-medium">{tool.name}</legend> : null}
            {group.map((a) => {
              const id = a.account, checked = picked.includes(id), label = group.length > 1 ? accountLabel(a) : tool.name;
              return (
                <div className="flex items-center gap-2" key={id}>
                  <label className="flex min-h-9 min-w-0 flex-1 items-center gap-2">
                    <input type="checkbox" checked={checked} onChange={() => {
                      const rest = picked.filter((k) => toolOf(k) !== tool);
                      setPicked(checked ? rest : [...rest, id]);
                    }} />
                    <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: tool.color }} />
                    <span className="truncate">{label}</span>
                  </label>
                  <Button size="sm" variant="outline" aria-label={`Only ${label}`} onClick={() => apply([id])}>Only</Button>
                </div>
              );
            })}
          </fieldset>
        );
      })}
      <Button disabled={!picked.length} onClick={() => apply(picked)}>Apply selection</Button>
    </>
  );
}

export function AgentMix({ series }: { series: NonNullable<DashboardResponse["agentSeries"]> }) {
  const sums = series.map(({ id, values }) => ({ tool: toolById(id), tokens: values.reduce((n, v) => n + v.tokens, 0) }));
  const total = sums.reduce((n, row) => n + row.tokens, 0);
  return (
    <section aria-label="Agent mix" className="grid gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="font-semibold">Agent mix</h2>
        <span className="tabular-nums">{int(total)} tokens</span>
      </div>
      {total > 0 ? <div aria-hidden className="flex h-2 gap-px overflow-hidden rounded-full">
        {sums.map(({ tool, tokens }) => tool && tokens > 0 ? <span key={tool.id} style={{ flex: tokens, background: tool.color }} /> : null)}
      </div> : <p>No tokens in this selection.</p>}
      <ul className="flex flex-wrap gap-x-8 gap-y-2 text-sm tabular-nums">
        {sums.map(({ tool, tokens }) => tool ? (
          <li key={tool.id} className="flex flex-wrap items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-sm" style={{ background: tool.color }} />
            {tool.name} <strong>{int(tokens)}</strong>
            {total > 0 ? <span className="text-muted-foreground">{tokens && tokens / total < 0.005 ? "<1%" : `${Math.round(100 * tokens / total)}%`}</span> : null}
          </li>
        ) : null)}
      </ul>
    </section>
  );
}

export function AgentView({ d, children }: { d: DashboardResponse; children: ReactNode }) {
  const { account, tool, loading, error, metric, setMetric } = useDash();
  const { accounts, ids, compare, select } = useAgents(account);
  const choose = useChooseAccount();
  const [open, setOpen] = useState(false);
  if (!account || new Set(accounts.map((a) => toolOf(a.account))).size < 2) return children;
  const apply = (picked: string[]) => {
    setOpen(false);
    select(picked);
    if (picked[0] !== account) choose(picked[0]);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild><Button variant="outline">Agent · {compare ? `${ids.length} selected` : tool.name} ▾</Button></PopoverTrigger>
          <PopoverContent className="max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] overflow-auto p-4">
            <Choices accounts={accounts} ids={ids} apply={apply} />
          </PopoverContent>
        </Popover>
        {compare ? <p className="text-sm text-muted-foreground">Dates and account limits follow {tool.name}. Filters apply to all selected agents.</p> : null}
      </div>
      {loading && (compare || d.agentSeries) ? <p role="status">Loading usage…</p>
        : error && d.agentSeries ? <p role="alert">Usage unavailable. Retry the current selection.</p>
        : !compare ? children
        : metric === "pct" ? <p>Limit percentages belong to individual accounts. <Button variant="outline" onClick={() => setMetric("tokens")}>Compare tokens</Button></p>
        : error || !d.agentSeries ? <p role="alert">Comparison unavailable. Check the selected accounts.</p>
        : <><AgentMix series={d.agentSeries} /><MainChart d={d} /></>}
    </>
  );
}
