"use client";
// Busiest apps and helpers: power per machine, apps and departments this month (v4 GenUiC7 "apps-card").
import { useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { usd } from "@/lib/format";
import { agoText } from "@/lib/machines-view";
import { Head, Loading, PanelError, SHELL } from "./machines-card";

type Power = { rate_usd_per_kwh: number; rate_label: string; pcs: { pc: string; watts_now: number; as_of: string; measured: boolean; today_wh: number; month_wh: number }[]; apps: { name: string; wh: number }[]; departments: { name: string; wh: number }[] };
const kwh = (wh: number) => { const k = wh / 1000; return `${k >= 10 ? k.toFixed(1) : k.toFixed(2)} kWh`; };

const List = ({ rows, empty, cost }: { rows: { name: string; wh: number }[]; empty: string; cost: (wh: number) => string }) => rows.length ? (
  <ul className="divide-y">{rows.map((r) => (
    <li key={r.name} className="flex items-baseline justify-between gap-3 py-2 text-sm"><span className="min-w-0 truncate font-medium" title={r.name}>{r.name}</span><span className="shrink-0 tabular-nums text-muted-foreground">{kwh(r.wh)} · {cost(r.wh)}</span></li>))}</ul>
) : <p className="py-2 text-sm text-muted-foreground">{empty}</p>;

export function PowerCard({ now }: { now: number }) {
  const { tz } = useDash();
  const [p, setP] = useState<Power | null>(null);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    fetch(`/api/power?tz=${encodeURIComponent(tz)}`, { signal: ac.signal }).then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status)))).then((j: Power) => { setP(j); setFailed(false); }).catch(() => { if (!ac.signal.aborted) setFailed(true); });
    return () => ac.abort();
  }, [tz, n]);
  const rate = p?.rate_usd_per_kwh ?? 0;
  const cost = (wh: number) => usd((wh / 1000) * rate);
  return (
    <section aria-label="Busiest apps and helpers" className={SHELL}>
      <Head title="Busiest apps and helpers" />
      {failed ? <PanelError what="the power data" onRetry={() => setN(n + 1)} /> : !p ? <Loading /> : !p.pcs.length ? (
        <p className="text-sm text-muted-foreground">No power data collected yet. Run <code className="rounded bg-muted px-1">tracker.py power --loop</code> on a machine to start.</p>
      ) : (
        <div className="flex flex-col gap-4">
          <ul className="divide-y" aria-label="Power per machine">{p.pcs.map((m) => (
            <li key={m.pc} className="py-2 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3"><span className="min-w-0 truncate font-medium" title={m.pc}>{m.pc}</span><span className="text-xs text-muted-foreground">{m.measured ? "measured" : "estimate"} · {agoText(m.as_of, now)}</span></div>
              <p className="text-muted-foreground tabular-nums">{Math.round(m.watts_now)} W now · today {kwh(m.today_wh)} ({cost(m.today_wh)}) · month {kwh(m.month_wh)} ({cost(m.month_wh)})</p>
            </li>))}</ul>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="min-w-0"><h3 className="mb-1 text-xs font-medium text-muted-foreground">Busiest apps · this month</h3><List cost={cost} rows={p.apps} empty="No apps yet." /></div>
            <div className="min-w-0"><h3 className="mb-1 text-xs font-medium text-muted-foreground">Helpers and departments · this month</h3><List cost={cost} rows={p.departments} empty="No apps yet." /></div>
          </div>
          <p className="text-xs text-muted-foreground">Rate {+(rate * 100).toFixed(2)}¢/kWh ({p.rate_label}).</p>
        </div>
      )}
    </section>
  );
}
