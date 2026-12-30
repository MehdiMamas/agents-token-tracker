"use client";
// Spend card 5: the biggest sessions by tokens; "All N sessions" opens the rest in place, "Open" shows one in the drawer (v4 ScreenSpendSessions).
import { Monitor } from "lucide-react";
import { useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { Button } from "@/components/ui/button";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { matchSessions, sessionCsv } from "@/lib/session-list";
import { compact } from "@/lib/format";
import { duration, stamp } from "@/lib/spend-format";

// The wire rows are not the SessionRow type: the route sends session_id, last_active and a project name.
export type SessionWire = { session_id: string; pc: string; person: string; project: string; otherProjects: number; started: string | null; last_active: string | null; tokens: number };
const SHOWN = 5;

export function Sessions({ d, onOpen }: { d: DashboardResponse; onOpen: (id: string) => void }) {
  const { tz, canExportSessions } = useDash();
  const [all, setAll] = useState(false);
  const rows = d.sessions.top as unknown as SessionWire[];
  const [query, setQuery] = useState("");
  const matches = matchSessions(rows, query);
  const searching = query.trim().length > 0;
  const expanded = searching || all;
  const shown = expanded ? matches : matches.slice(0, SHOWN);

  function download() {
    const url = URL.createObjectURL(new Blob([sessionCsv(matches)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "session-totals.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section id="sessions" className="scroll-mt-20 rounded-xl border bg-card p-4 sm:p-5" aria-label="Sessions">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-base">Biggest sessions</h2>
        {!searching && rows.length > SHOWN ? <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setAll(!all)}>{all ? "Show fewer" : `All ${rows.length} sessions`}</button> : null}
      </div>
      {rows.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input type="search" placeholder="Search project or machine" aria-label="Search loaded sessions by project or machine"
            className="h-9 min-w-0 flex-1 rounded-lg border bg-background px-3 text-sm" value={query} onChange={(e) => setQuery(e.target.value)} />
          {searching && <Button type="button" size="sm" variant="ghost" onClick={() => setQuery("")}>Clear</Button>}
          {canExportSessions && <Button type="button" size="sm" variant="outline" disabled={!matches.length} onClick={download}>CSV ({matches.length})</Button>}
          <p role="status" className="w-full text-xs text-muted-foreground">
            {searching ? (matches.length ? `${matches.length} of ${rows.length} loaded sessions match.` : "No matches in loaded sessions.") : `Search covers ${rows.length} loaded sessions.`}
            {canExportSessions && " CSV includes UTC times and tokens for all matches."}
          </p>
        </div>
      )}
      <div className={expanded ? "max-h-[32rem] overflow-y-auto" : undefined}>
        <table className="w-full table-fixed text-sm">
          <thead className="sticky top-0 bg-card">
            <tr className="text-left text-xs text-muted-foreground">
              <th className="w-[5.5rem] pb-1.5 font-normal sm:w-28">Started</th><th className="pb-1.5 font-normal">Project</th>
              <th className="hidden w-24 pb-1.5 font-normal sm:table-cell">Person</th><th className="hidden w-44 pb-1.5 font-normal xl:table-cell">Machine</th>
              <th className="hidden w-20 pb-1.5 text-right font-normal sm:table-cell">Duration</th><th className="w-16 pb-1.5 text-right font-normal">Tokens</th>
              <th className="w-16 pb-1.5"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => {
              const person = d.names[s.person] ?? s.person;
              return (
                <tr key={JSON.stringify([s.pc, s.session_id])} className="border-t align-top" data-testid="session-row">
                  <td className="py-2 pr-2 text-muted-foreground">{s.started ? <time className="whitespace-nowrap" dateTime={s.started} title={s.started}>{stamp(s.started, tz)}</time> : "-"}</td>
                  <td className="py-2 pr-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium" title={s.project}>{s.project}</span>
                      {s.otherProjects > 0 ? <span className="shrink-0 text-xs text-muted-foreground" title={`${s.otherProjects} more projects`}>+{s.otherProjects}</span> : null}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground sm:hidden">{person}</span>
                  </td>
                  <td className="hidden py-2 pr-2 sm:table-cell"><span className="block truncate">{person}</span></td>
                  <td className="hidden overflow-hidden py-2 pr-2 xl:table-cell">
                    <span className="inline-flex min-w-0 items-center gap-1 text-sm" title={`Computer ${s.pc}`} data-source="computer"><Monitor className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{s.pc}</span></span>
                  </td>
                  <td className="hidden py-2 pr-2 text-right tabular-nums sm:table-cell">{duration(s.started, s.last_active)}</td>
                  <td className="py-2 text-right tabular-nums">{compact(s.tokens)}</td>
                  <td className="py-2 pl-2 text-right"><Button variant="outline" size="sm" className="h-8 px-2.5" aria-label={`Open session of ${s.project}`} onClick={() => onOpen(s.session_id)}>Open</Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
