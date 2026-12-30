"use client";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { WeekLabel } from "@/components/dashboard/week-label";
import { sectionLink, SessionRows } from "@/components/usage/links";
import { estimate } from "@/components/usage/summary";
import { hourLabel } from "@/lib/buckets";
import type { DashboardRequest } from "@/lib/dashboard-types";
import { MAX_VALUE_LENGTH } from "@/lib/filters";
import { int } from "@/lib/format";
import { failedSearch, SESSION_PAGE_SIZE, type SearchAnswer, type SessionPage } from "@/lib/session-list";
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
  const { account, tz, lastAt } = useDash();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [answer, setAnswer] = useState<SearchAnswer>();
  const { bucket } = scope;
  const body = JSON.stringify({ ...scope, query: query.trim(), page });
  const current = answer?.body === body ? answer : undefined;
  const data = current?.result;
  // Keep private search terms out of URLs and discard replies for an earlier filter or page.
  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const r = await fetch("/api/session-search", {
          method: "POST", headers: { "Content-Type": "application/json" }, body, signal: ac.signal,
        });
        if (!r.ok) {
          if (!ac.signal.aborted) setAnswer((prev) => failedSearch(prev, body, r.status));
          return;
        }
        const result: SessionPage = await r.json();
        if (!ac.signal.aborted) setAnswer({ body, result });
      } catch {
        if (!ac.signal.aborted) setAnswer((prev) => failedSearch(prev, body));
      }
    }, query && !page ? 240 : 0);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [body, query, page, retry, lastAt]);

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
      </div>
      <div className={h.stats}>
        <small role="status">
          {data && <Matches data={data} />}
          {current?.failed ? (
            <>
              {data ? " · Update failed. Showing last results." : "Could not load history."}{" "}
              <button className={s.link} onClick={() => setRetry(retry + 1)}>Retry</button>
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
