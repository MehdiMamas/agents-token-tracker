"use client";
// Spend card 10: Opus by session type, who spent each model's tokens, the Opus workers, the routing baseline (v4 ScreenSpend).
import { Monitor } from "lucide-react";
import { useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { TierBar } from "@/components/dashboard/shared";
import { Button } from "@/components/ui/button";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { periodName } from "@/lib/filters";
import { compact, usd } from "@/lib/format";
import { modelColor, modelName, sortModels } from "@/lib/model-names";
import { useCard } from "@/lib/use-card";
import { CardError } from "./card-error";

const KINDS = [["main", "Main sessions", "Chats you talk to directly", "main sessions"], ["worker", "Workers", "Started by session-manager", "workers"], ["subagent", "Subagents", "Started inside a chat (Task tool)", "subagents"], ["router", "Mod calls", "Classifier calls of model-router and session-manager, no transcript", "mod calls"]] as const;
type Kind = (typeof KINDS)[number][0];
type Row = { day: string; tier: string; kind: Kind; cost_usd: number; calls: number; tokens: number; models?: Record<string, number> };
type Shares = Record<Kind, { usd: number; share: number }>;
type Kinds = {
  rows: Row[]; opus_by_kind: Shares;
  opus_workers: { pc: string; session_id: string; project: string; cost_usd: number; calls: number }[];
  since_routing: { from: string; days: number; avg_opus_usd_per_day: number; avg_by_kind_per_day: Record<Kind, number> } | null;
  baselines: { id: number; name: string; from_day: string; to_day: string; snapshot: { avg_opus_usd_per_day: number } }[];
};
const days = (from: string, to: string) => Math.max(1, Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 864e5) + 1);
const Dot = ({ t }: { t: string }) => <i aria-hidden className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: modelColor(t) }} />;

export function KindCard({ d, onOpen }: { d: DashboardResponse; onOpen: (id: string) => void }) {
  const { account, tz, range, otherTool, viewOnly } = useDash();
  const c = useCard<Kinds>("kind-spend", d, account, tz);
  const [name, setName] = useState("");
  if (c.failed) return <CardError label="Opus by session type" onRetry={c.reload} />;
  if (!c.data) return <section className="min-h-40 animate-pulse rounded-xl border bg-card" aria-busy="true" aria-label="Opus by session type" />;
  const { rows, opus_workers, since_routing: sr, baselines } = c.data;
  const kinds = otherTool ? KINDS.filter(([k]) => k === "main" || k === "subagent") : KINDS;
  const tok = (k: Kind, t?: string) => rows.filter((r) => r.kind === k && (!t || r.tier === t)).reduce((s, r) => s + r.tokens, 0);
  const opusTok = KINDS.map(([k]) => tok(k, "opus")), opusAll = opusTok.reduce((a, b) => a + b, 0);
  const grand = KINDS.reduce((s, [k]) => s + tok(k), 0);
  const n = days(d.range.from, d.range.to);
  const opusUsd = KINDS.reduce((s, [k]) => s + c.data!.opus_by_kind[k].usd, 0) / n;
  const helpers = (opusTok[1] + opusTok[2]) / n;
  const table = (
    <ul className="flex flex-col gap-1.5">
      {kinds.map(([k, label, hint]) => {
        const by: Record<string, number> = {};
        for (const r of rows) if (r.kind === k) for (const [m, n] of Object.entries(r.models ?? { [r.tier]: r.tokens })) by[m] = (by[m] ?? 0) + n;
        return (
          <li key={k}><div className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 text-left">
            <span className="flex min-w-0 items-center gap-2 text-sm"><span className="truncate" title={otherTool ? label : `${label} (${hint})`}>{otherTool ? label : `${label} (${hint})`}</span></span>
            <span className="text-sm tabular-nums">{compact(tok(k))}</span>
            <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">{grand > 0 ? Math.round((tok(k) / grand) * 100) : 0}%</span>
            <span className="col-span-3 h-1.5 overflow-hidden rounded-full bg-muted"><TierBar by={by} fmt={compact} /></span>
          </div></li>
        );
      })}
    </ul>
  );
  const shown = sortModels(rows.flatMap((r) => Object.entries(r.models ?? { [r.tier]: r.tokens }).filter(([, n]) => n > 0).map(([m]) => m)));
  const legend = <ul className="mt-3 flex flex-wrap gap-x-4 px-2 text-xs text-muted-foreground" aria-label="Models">{shown.map((t) => <li key={t} className="flex items-center gap-1.5"><Dot t={t} />{modelName(t)}</li>)}</ul>;
  if (otherTool) {
    return (
      <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Tokens by session type" data-testid="kind-card">
        <div className="mb-3"><h2 className="font-semibold text-base">Tokens by session type</h2><p className="text-xs text-muted-foreground">Main sessions and the subagents they started, last {periodName(range, tz)}.</p></div>
        {table}{legend}
      </section>
    );
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await fetch(`/api/kind-spend/baselines?account=${account ?? ""}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim(), from: d.range.from, to: d.range.to, tz, account }) });
    if (r.ok) { setName(""); c.reload(); }
  };
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Opus by session type" data-testid="kind-card">
      <div className="mb-3"><h2 className="font-semibold text-base">Opus by session type</h2><p className="text-xs text-muted-foreground">Who spent the tokens on each model, last {periodName(range, tz)}. Opus on workers and subagents is the part the router should shrink.</p></div>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {KINDS.map(([k, , , short], i) => (
          <div key={k}><p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Dot t="opus" />Opus in {short}</p>
            <p className="font-semibold text-xl tabular-nums" data-testid={`kind-opus-${k}`}>{compact(opusTok[i])}</p>
            <p className="text-xs tabular-nums text-muted-foreground">{opusAll > 0 ? Math.round((opusTok[i] / opusAll) * 100) : 0}% of Opus</p></div>
        ))}
      </div>
      {table}
      {legend}
      {opus_workers.length ? (
        <div className="mt-4" data-testid="kind-opus-workers">
          <p className="mb-1 px-2 text-xs text-muted-foreground">Workers that ran on Opus (biggest first, cost)</p>
          <ul className="flex flex-col">
            {opus_workers.map((w) => (
              <li key={w.session_id}>
                <button type="button" onClick={() => onOpen(w.session_id)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 rounded-md px-2 py-1.5 text-left hover:bg-muted/60 focus-visible:outline-2">
                  <span className="flex min-w-0 items-baseline gap-1.5 text-sm" title={`${w.project} ${w.session_id}`}><Dot t="opus" /><span className="truncate">{w.project || "(no project)"}</span><span className="shrink-0 font-mono text-xs text-muted-foreground">{w.session_id.slice(0, 8)}</span></span>
                  <span className="text-right font-medium text-sm text-tier-opus tabular-nums">{usd(w.cost_usd)}</span>
                  <span className="col-span-2 flex items-center gap-1 text-xs text-muted-foreground"><span className="inline-flex min-w-0 items-center gap-1" title={`Computer ${w.pc}`}><Monitor className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{w.pc}</span></span> · {w.calls} Opus calls</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {sr ? (
        <div className="mt-4 border-t pt-3" data-testid="kind-routing-baseline">
          <p className="mb-1 text-xs text-muted-foreground">Since routing went live ({sr.from.slice(0, 10)} onward, average Opus cost per day)</p>
          <p className="text-sm"><span className="font-semibold tabular-nums">{usd(sr.avg_opus_usd_per_day)}</span> / day over {sr.days} days, {usd(sr.avg_by_kind_per_day.worker + sr.avg_by_kind_per_day.subagent)} / day on workers and subagents. This range: <span className="font-semibold tabular-nums">{usd(opusUsd)}</span> / day ({opusUsd >= sr.avg_opus_usd_per_day ? "+" : "-"}{sr.avg_opus_usd_per_day > 0 ? Math.round(Math.abs(opusUsd / sr.avg_opus_usd_per_day - 1) * 100) : 0}% vs since routing).</p>
        </div>
      ) : null}
      {!viewOnly && <div className="mt-4 border-t pt-3" data-testid="kind-baselines">
        <p className="mb-1 text-xs text-muted-foreground">Baselines: save a period to compare later (average Opus tokens per day, this range: <span className="font-medium text-foreground tabular-nums">{compact(opusAll / n)}</span>; on workers and subagents: <span className="font-medium text-foreground tabular-nums">{compact(helpers)}</span>)</p>
        {baselines.length ? (
          <ul className="mb-2 flex flex-col gap-0.5 text-sm">{baselines.map((b) => <li key={b.id} className="flex justify-between gap-3"><span className="truncate" title={`${b.from_day} to ${b.to_day}`}>{b.name} <span className="text-xs text-muted-foreground">({b.from_day} to {b.to_day})</span></span><span className="tabular-nums">{usd(b.snapshot.avg_opus_usd_per_day)} Opus / day</span></li>)}</ul>
        ) : <p className="mb-2 text-sm text-muted-foreground">No baseline saved yet. Save the period after routing went live (Oct 15 onward) to compare against.</p>}
        <form className="flex gap-2" onSubmit={save}>
          <input className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm" aria-label="Baseline name" placeholder="Name, e.g. After routing" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="outline" size="sm" disabled={!name.trim()}>Save this range as baseline</Button>
        </form>
      </div>}
    </section>
  );
}
