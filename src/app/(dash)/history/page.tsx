"use client";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { WeekLabel } from "@/components/dashboard/week-label";
import { sectionLink, SessionRows } from "@/components/usage/links";
import { estimate } from "@/components/usage/summary";
import { hourLabel } from "@/lib/buckets";
import type { DashboardRequest } from "@/lib/dashboard-types";
import { MAX_VALUE_LENGTH } from "@/lib/filters";
import { int } from "@/lib/format";
import { historyTotals, SESSION_PAGE_SIZE, type SessionPage } from "@/lib/session-list";
import { useReport } from "@/lib/use-report";
import h from "@/components/usage/history.module.css";
import s from "@/components/usage/usage.module.css";

type Scope = Pick<DashboardRequest, "range" | "account" | "tz" | "filters"> & { bucket?: string };

export default function History() {
  const { data, error, refetch, loading, range, tz, filters, account } = useDash();
  const bucket = useSearchParams().get("bucket");
  if (!data && error) return (
    <div className={s.card + " " + s.pad} role="alert">
      Could not load the current filters. <button className={s.link} onClick={refetch}>Retry</button>
    </div>
  );
  if (!data || loading) return <div aria-busy="true" className="h-96 animate-pulse rounded-xl bg-muted" />;
  const scope = {
    account, tz, filters, range: { from: data.range.from, to: data.range.to },
    bucket: bucket && data.series.some((p) => p.t === bucket) ? bucket : undefined,
  };
  return (
    <>
      {"preset" in range && (range.preset === "week" || range.preset === "5h") && <div className="mb-3"><WeekLabel /></div>}
      <Results key={JSON.stringify(scope)} scope={scope} />
    </>
  );
}

function Results({ scope }: { scope: Scope }) {
  const { account, tz, lastAt, owner } = useDash();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const { bucket } = scope;
  const body = JSON.stringify({ ...scope, query: query.trim(), page });
  const { data, failed, retry } = useReport<SessionPage>("/api/session-search", lastAt, body, query && !page ? 240 : 0);

  const offset = page * SESSION_PAGE_SIZE;
  return (
    <section className={s.card} aria-label="Session history">
      <div className={s.head + " " + h.filters}>
        <input type="search" autoComplete="off" placeholder="Project, device or model" aria-label="Search sessions"
          value={query} maxLength={MAX_VALUE_LENGTH} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
        {data && (page > 0 || data.total > SESSION_PAGE_SIZE) && (
          <nav className={h.pages} aria-label={`Session pages, page ${page + 1} of ${Math.ceil(data.total / SESSION_PAGE_SIZE)}`}>
            <small>{data.rows.length ? int(offset + 1) + "–" + int(offset + data.rows.length) + " of " + int(data.total) : "No more sessions"}</small>
            <button aria-label="Previous page" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
            <button aria-label="Next page" disabled={offset + data.rows.length >= data.total} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
          </nav>
        )}
        {owner && data && data.total > 0 && !failed && (
          <ExportCsv key={body} body={body} totals={historyTotals(data)} refresh={retry} />
        )}
      </div>
      <div className={h.stats}>
        <small role="status">
          {data && <Matches data={data} />}
          {failed ? (
            <>
              {data ? " · Update failed. Showing last results." : "Could not load history."}{" "}
              <button className={s.link} onClick={retry}>Retry</button>
            </>
          ) : !data && "Searching this range…"}
        </small>
        {bucket && <Link className={s.link} href={sectionLink("/history", account)} aria-label="Clear selected interval">
          {bucket.length === 10 ? bucket : hourLabel(bucket, tz)} ×
        </Link>}
      </div>
      {data && <SessionRows rows={data.rows} />}
    </section>
  );
}

function ExportCsv({ body, totals, refresh }: { body: string; totals: string; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [totals]);

  async function download() {
    const ac = pending.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/session-export", {
        method: "POST", headers: { "Content-Type": "application/json", "X-CTT-Action": "session-export" },
        body, signal: ac.signal,
      });
      if (!r.ok || !r.headers.get("content-type")?.startsWith("text/csv")) throw new Error();
      if (ac.signal.aborted) return;
      if (r.headers.get("x-history-totals") !== totals) {
        setError("History changed. Check the new totals and export again.");
        refresh();
        return;
      }
      const file = await r.blob();
      if (ac.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(file);
      link.download = "sessions.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    } catch {
      if (!ac.signal.aborted) setError("Could not export history. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className={h.export} onClick={download} disabled={busy}>
        <Download size={16} aria-hidden /> {busy ? "Preparing…" : "Export CSV"}
      </button>
      {error && <small role="alert" className="basis-full">{error}</small>}
    </>
  );
}

function Matches({ data }: { data: SessionPage }) {
  const { total, tokens, cost, incomplete } = data;
  const price = estimate(cost, tokens, incomplete);
  return (
    <>
      {int(total)} {total === 1 ? "session" : "sessions"} · {int(tokens)} tokens
      {total > 0 && <> · {price}{price === "no price" ? "" : incomplete ? " partial est." : " est."}</>}
    </>
  );
}
