"use client";
// Machines table (cards on a phone): search from 7 machines, 10 rows then Show all (v4 SpecUiB1, GenUiD5).
import { Monitor } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { compact } from "@/lib/format";
import { activeText, agoText, machineRows, personLabel, SEARCH_FROM, SHOW_FIRST, type MachineRow } from "@/lib/machines-view";
import { newestVersion } from "@/lib/pc-status";

export const SHELL = "flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 sm:p-5";
export const Head = ({ title, children }: { title: string; children?: React.ReactNode }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2"><h2 className="text-sm font-semibold">{title}</h2>{children}</div>
);
export const Loading = ({ rows = 3 }: { rows?: number }) => (
  <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i} className="h-9 animate-pulse rounded-md bg-muted" />)}</div>
);
export function PanelError({ what, message, onRetry }: { what: string; message?: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      <p className="font-medium text-sm">Could not load {what}.</p>
      {message ? <p className="text-sm text-muted-foreground">{message}</p> : null}
      <button type="button" onClick={onRetry} className="h-10 rounded-lg border bg-background px-3 text-sm hover:bg-muted">Retry</button>
    </div>
  );
}

const CHIP = "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs whitespace-nowrap";
const TONE = { live: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-300", stale: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200", off: "bg-muted text-muted-foreground" } as const;
const LABEL = { live: "Live", stale: "Stale", off: "Off" } as const;

function Status({ r, local }: { r: MachineRow; local: boolean }) {
  return (
    <span className="flex shrink-0 flex-wrap items-center gap-1.5">
      <span data-state={r.state} className={`${CHIP} ${TONE[r.state]}`}>{LABEL[r.state]}</span>
      {r.outdated && local ? <span className={`${CHIP} ${TONE.stale}`}>Older plugin</span> : r.outdated ? <Link href="/install" className={`${CHIP} ${TONE.stale} underline-offset-4 hover:underline`}>Update plugin</Link> : null}
    </span>
  );
}
const Pc = ({ pc }: { pc: string }) => <span className="inline-flex min-w-0 items-center gap-1" title={`Computer ${pc}`} data-source="computer"><Monitor className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{pc}</span></span>;

export function MachinesCard({ d, now, local = false, onRetry }: { d: DashboardResponse; now: number; local?: boolean; onRetry?: () => void }) {
  const [text, setText] = useState("");
  const [all, setAll] = useState(false);
  const names = d.names;
  const rows = useMemo(() => machineRows(d.pcs, (d.pcUsage ?? []) as { pc: string; tokens: number; active_minutes: number }[], newestVersion(d.pcs, d.pluginVersion), now), [d, now]);
  const q = text.trim().toLowerCase();
  const found = q ? rows.filter((r) => r.pc.toLowerCase().includes(q) || personLabel(r.person, names).toLowerCase().includes(q)) : rows;
  const shown = !q && !all ? found.slice(0, SHOW_FIRST) : found;
  void onRetry;
  return (
    <section aria-label="Machines" className={SHELL}>
      <Head title="Machines">{local ? null : <Link href="/install" className="inline-flex h-10 items-center rounded-lg border px-3 text-sm hover:bg-muted">Install on a new machine</Link>}</Head>
      {!rows.length ? <p className="font-medium text-sm">No machine has uploaded yet.</p> : (
        <div className="flex flex-col gap-3">
          {rows.length >= SEARCH_FROM ? <input type="search" placeholder="Find a machine" aria-label="Find a machine" value={text} onChange={(e) => setText(e.target.value)} className="h-10 rounded-lg border bg-background px-3 text-sm" /> : null}
          {!found.length ? <p className="text-sm text-muted-foreground">No machine matches &quot;{text.trim()}&quot;.</p> : (
            <>
              <table data-testid="machines-table" className="hidden w-full table-fixed text-sm sm:table">
                <thead><tr className="border-b text-left text-muted-foreground">
                  <th className="w-[26%] py-2 pr-2 font-medium">Machine</th><th className="w-[12%] py-2 pr-2 font-medium">Person</th><th className="w-[10%] py-2 pr-2 font-medium">Plugin</th>
                  <th className="w-[15%] py-2 pr-2 font-medium">Last upload</th><th className="w-[11%] py-2 pr-2 text-right font-medium">Active hours</th><th className="w-[10%] py-2 pr-2 text-right font-medium">Tokens</th><th className="py-2 pl-3 font-medium">Status</th>
                </tr></thead>
                <tbody>{shown.map((r) => (
                  <tr key={r.pc} className="border-b last:border-0">
                    <td className="overflow-hidden py-2 pr-2 font-semibold"><Pc pc={r.pc} /></td>
                    <td className="truncate py-2 pl-2 pr-2">{personLabel(r.person, names)}</td>
                    <td className="py-2 pr-2 tabular-nums">{r.version ?? "unknown"}</td>
                    <td className="py-2 pr-2">{agoText(r.lastUpload, now)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{activeText(r.minutes)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{compact(r.tokens)}</td>
                    <td className="py-2 pl-3"><Status r={r} local={local} /></td>
                  </tr>))}</tbody>
              </table>
              <ul data-testid="machines-cards" className="flex flex-col gap-2 sm:hidden">{shown.map((r) => (
                <li key={r.pc} className="flex flex-col gap-1.5 rounded-lg border p-3">
                  <div className="flex items-center justify-between gap-2"><span className="min-w-0 flex-1 truncate font-semibold"><Pc pc={r.pc} /></span><Status r={r} local={local} /></div>
                  <p className="text-sm text-muted-foreground">{personLabel(r.person, names)} · plugin {r.version ?? "unknown"} · last upload {agoText(r.lastUpload, now)}</p>
                  <p className="text-sm tabular-nums">{activeText(r.minutes)} active · {compact(r.tokens)} tokens</p>
                </li>))}</ul>
              {!q && !all && found.length > SHOW_FIRST ? <button type="button" onClick={() => setAll(true)} className="flex min-h-11 items-center text-sm text-primary hover:underline sm:min-h-9">Show all {found.length}</button> : null}
            </>
          )}
        </div>
      )}
    </section>
  );
}
