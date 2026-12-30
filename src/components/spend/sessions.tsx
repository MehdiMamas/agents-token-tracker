"use client";
// Filter loaded rows as you type. Only an explicit submit searches beyond them.
import { Monitor } from "lucide-react";
import { useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { Button } from "@/components/ui/button";
import type { DashboardRequest, DashboardResponse } from "@/lib/dashboard-types";
import { MAX_VALUE_LENGTH } from "@/lib/filters";
import { compact, int } from "@/lib/format";
import { matchSessions, SESSION_PAGE_SIZE, type SessionPage, type SessionWire } from "@/lib/session-list";
import { duration, stamp } from "@/lib/spend-format";

const SHOWN = 5;
type Props = { d: DashboardResponse; onOpen: (id: string, pc: string) => void };
type Search = Pick<DashboardRequest, "range" | "account" | "tz" | "filters"> & { query: string; bucket?: string };

export function Sessions({ d, onOpen }: Props) {
  const { tz, filters, account, loading, error } = useDash();
  const [all, setAll] = useState(false);
  const [history, setHistory] = useState(false);
  const [query, setQuery] = useState("");
  const edit = (value: string) => { setQuery(value); setHistory(false); };
  const rows = d.sessions.top as unknown as SessionWire[];
  const scope = `${rows.length} loaded ${rows.length === 1 ? "session" : "sessions"}`;
  const matches = matchSessions(rows, query);
  const searching = query.trim().length > 0;
  const expanded = searching || all;
  const search = { query, account, tz, filters, range: { from: d.range.from, to: d.range.to } };
  return (
    <section id="sessions" className="min-w-0 scroll-mt-20 rounded-xl border bg-card p-4 sm:p-5" aria-label="Sessions">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-base">{history ? "Session history" : "Biggest sessions"}</h2>
        {history ? <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setHistory(false)}>Back to biggest</button>
          : !searching && rows.length > SHOWN ? <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setAll(!all)}>{all ? "Show fewer" : `All ${rows.length} sessions`}</button> : null}
      </div>
      <form className="mb-3 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); setHistory(true); }}>
        <input type="search" placeholder="Project, machine or model" aria-label="Search sessions by project, machine or model"
          className="h-9 min-w-36 flex-1 rounded-lg border bg-background px-3 text-sm" value={query} maxLength={MAX_VALUE_LENGTH} onChange={(e) => edit(e.target.value)} />
        {query && <Button type="button" size="sm" variant="ghost" onClick={() => edit("")}>Clear</Button>}
        {!history && <Button type="submit" size="sm" variant="outline" disabled={loading || !!error}>Search history</Button>}
      </form>
      {history ? (
        error ? <p role="alert" className="text-sm">Could not load the current filters.</p> :
        loading ? <p role="status" className="text-sm">Updating filters…</p> :
        <History key={JSON.stringify(search)} search={search} d={d} onOpen={onOpen} />
      ) : (
        <>
          <p role="status" className="mb-3 text-xs text-muted-foreground">
            {searching ? `${matches.length || "No"} ${matches.length === 1 ? "match" : "matches"} in ${scope}.` : `Search covers ${scope}.`} Use Search history to include models and all sessions in this range.
          </p>
          <SessionRows d={d} onOpen={onOpen} shown={expanded ? matches : matches.slice(0, SHOWN)} expanded={expanded} machines={searching} />
        </>
      )}
    </section>
  );
}

export function History({ search, d, onOpen }: Props & { search: Search }) {
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<SessionPage | "failed" | null>(null);
  const [retry, setRetry] = useState(0);
  const body = JSON.stringify({ ...search, page });
  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/session-search", { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: ac.signal })
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((data: SessionPage) => { if (!ac.signal.aborted) setResult(data); })
      .catch(() => { if (!ac.signal.aborted) setResult("failed"); });
    return () => ac.abort();
  }, [body, retry]);
  const go = (next: number) => { setResult(null); setPage(next); };
  if (result === "failed") return (
    <p role="alert" className="text-sm">Could not load history. <button type="button" className="underline" onClick={() => { setResult(null); setRetry(retry + 1); }}>Retry</button></p>
  );
  const offset = page * SESSION_PAGE_SIZE;
  const count = result?.rows.length ?? 0;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p role="status" className="mr-auto text-xs text-muted-foreground">
          {!result ? "Searching this range…" : !result.total ? "No matches in this range." :
            `${count ? int(offset + 1) + "–" + int(offset + count) + " of " : ""}${int(result.total)} ${result.total === 1 ? "match" : "matches"} in this range · Latest first`}
        </p>
        <nav aria-label="Session pages" className="flex gap-2">
          <Button size="sm" variant="outline" disabled={!result || !page} onClick={() => go(page - 1)}>Previous</Button>
          <Button size="sm" variant="outline" disabled={!result || offset + count >= result.total} onClick={() => go(page + 1)}>Next</Button>
        </nav>
      </div>
      {result && count > 0 && <SessionRows d={d} onOpen={onOpen} shown={result.rows} expanded machines history />}
    </>
  );
}

function SessionRows({ d, onOpen, shown, expanded, machines, history }: Props & { shown: SessionWire[]; expanded: boolean; machines: boolean; history?: boolean }) {
  const { tz } = useDash();
  return (
    <div className={expanded ? "max-h-[32rem] overflow-y-auto" : undefined}>
      <table className="w-full table-fixed text-sm">
        <thead className="sticky top-0 bg-card">
          <tr className="text-left text-xs text-muted-foreground">
            <th className="w-[5.5rem] pb-1.5 font-normal sm:w-28">{history ? "Last active" : "Started"}</th><th className="pb-1.5 font-normal">Project</th>
            <th className="hidden w-24 pb-1.5 font-normal sm:table-cell">Person</th><th className="hidden w-44 pb-1.5 font-normal xl:table-cell">Machine</th>
            <th className="hidden w-20 pb-1.5 text-right font-normal sm:table-cell">Duration</th><th className="w-16 pb-1.5 text-right font-normal">Tokens</th>
            <th className="w-16 pb-1.5"><span className="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => {
            const person = d.names[s.person] ?? s.person;
            const when = history ? s.last_active : s.started;
            return (
              <tr key={JSON.stringify([s.pc, s.session_id])} className="border-t align-top" data-testid="session-row">
                <td className="py-2 pr-2 text-muted-foreground">{when ? <time className="whitespace-nowrap" dateTime={when} title={when}>{stamp(when, tz)}</time> : "-"}</td>
                <td className="py-2 pr-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium" title={s.project}>{s.project}</span>
                    {s.otherProjects > 0 ? <span className="shrink-0 text-xs text-muted-foreground" title={`${s.otherProjects} more projects`}>+{s.otherProjects}</span> : null}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground sm:hidden">{person}</span>
                  {machines && <span className="block truncate text-xs text-muted-foreground xl:hidden" title={s.pc}>{s.pc}</span>}
                </td>
                <td className="hidden py-2 pr-2 sm:table-cell"><span className="block truncate">{person}</span></td>
                <td className="hidden overflow-hidden py-2 pr-2 xl:table-cell">
                  <span className="inline-flex min-w-0 items-center gap-1 text-sm" title={`Computer ${s.pc}`} data-source="computer"><Monitor className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{s.pc}</span></span>
                </td>
                <td className="hidden py-2 pr-2 text-right tabular-nums sm:table-cell">{duration(s.started, s.last_active)}</td>
                <td className="py-2 text-right tabular-nums">{compact(s.tokens)}</td>
                <td className="py-2 pl-2 text-right"><Button variant="outline" size="sm" className="h-8 px-2.5" aria-label={`Open session of ${s.project} on ${s.pc}`} onClick={() => onOpen(s.session_id, s.pc)}>Open</Button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
