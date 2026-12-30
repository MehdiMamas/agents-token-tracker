"use client";
// Spend cards 6 and 7: Cost by source (interactive, helper jobs, CI) and the CI card it opens (v4 ScreenSpend and ScreenSpendCI).
import { ExternalLink } from "lucide-react";
import { useDash } from "@/components/dashboard/state";
import type { BreakdownRow, DashboardResponse } from "@/lib/dashboard-types";
import { periodName } from "@/lib/filters";
import { TierBar } from "@/components/dashboard/shared";
import { compact, int, usd } from "@/lib/format";
import { stampLong } from "@/lib/spend-format";
import { useCard } from "@/lib/use-card";

type CiSource = { pc: string; repo: string; credential: string; account: string | null; runs: number; last_run: string | null; workflows: string[]; actors: string[]; events: string[]; runner_os: string[]; last_run_url: string | null };
type Workflow = { repo: string; workflow: string; runs: number; cost_usd: number };
type Recent = { repo: string; workflow: string; job: string; run_id: string; attempt: number; run_url: string | null; started_at: string | null; duration_ms: number; usage_known: boolean; conclusion: string | null; tokens: Record<string, number>; models?: Record<string, number> };
export type Ci = { sources: CiSource[]; workflows: Workflow[]; recent?: Recent[]; coverage: { total: number; reporting: number; missing: number; days: number; scanned_at: string | null } | null };

export const useCi = (d: DashboardResponse | null, account: string | null, tz: string) => useCard<Ci>("ci", d, account, tz);

export function CostBySource({ d, ci, open, onToggle }: { d: DashboardResponse; ci: Ci | null; open: boolean; onToggle: () => void }) {
  const kinds = (d.breakdowns as unknown as Record<string, BreakdownRow[]>).agent_kind ?? [];
  const sum = (f: (k: BreakdownRow) => boolean, g: (k: BreakdownRow) => number) => kinds.filter(f).reduce((s, k) => s + g(k), 0);
  const inter = { cost: sum((k) => k.key === "main", (k) => k.cost), n: sum((k) => k.key === "main", (k) => k.sessions) };
  const help = { cost: sum((k) => k.key !== "main", (k) => k.cost), n: sum((k) => k.key !== "main", (k) => k.sessions) };
  const runs = (ci?.workflows ?? []).reduce((s, w) => s + w.runs, 0), ciCost = (ci?.workflows ?? []).reduce((s, w) => s + w.cost_usd, 0);
  const rows = [["Interactive sessions", inter.cost, `${int(inter.n)} sessions`], ["Helper jobs (scouts, workers)", help.cost, `${int(help.n)} sessions`], ["CI (GitHub runners)", ciCost, `${int(runs)} runs`]] as const;
  return (
    <section id="cost-by-source" className="scroll-mt-20 rounded-xl border bg-card p-4 sm:p-5" aria-label="Cost by source" data-testid="cost-by-source">
      <div className="mb-3"><h2 className="font-semibold text-base">Cost by source</h2><p className="text-xs text-muted-foreground">CI lives here now</p></div>
      <table className="w-full table-fixed text-sm">
        <thead><tr className="text-left text-xs text-muted-foreground"><th className="pb-1.5 font-normal">Source</th><th className="w-16 pb-1.5 text-right font-normal">Cost</th><th className="w-24 pb-1.5 text-right font-normal">Count</th></tr></thead>
        <tbody>
          {rows.map(([name, cost, n]) => (
            <tr key={name} className="border-t"><td className="py-2 pr-2"><span className="block truncate" title={name}>{name}</span></td><td className="py-2 text-right tabular-nums">{usd(cost)}</td><td className="py-2 text-right tabular-nums text-muted-foreground">{n}</td></tr>
          ))}
          <tr className="border-t font-medium"><td className="py-2">Total</td><td className="py-2 text-right tabular-nums">{usd(inter.cost + help.cost + ciCost)}</td><td /></tr>
        </tbody>
      </table>
      <button type="button" className="mt-3 text-xs text-muted-foreground underline" aria-expanded={open} onClick={onToggle}>{open ? "Hide CI details" : "CI details"}</button>
    </section>
  );
}

const GitHub = () => <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="currentColor" aria-hidden><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" /></svg>;

const mins = (ms: number) => (ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} h` : `${Math.round(ms / 60_000)} min`);

export function RecentRuns({ runs, tz }: { runs: Recent[]; tz: string }) {
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted-foreground">Recent runs</p>
      <ul className="divide-y" data-testid="ci-recent">
        {runs.map((r) => {
          const total = Object.values(r.tokens).reduce((a, b) => a + b, 0);
          return (
            <li key={`${r.run_id}-${r.attempt}-${r.job}`} className="space-y-1 py-2">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate">{r.workflow} <span className="text-muted-foreground">{r.repo}</span></span>
                {r.run_url ? <a href={r.run_url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs underline-offset-2 hover:underline" aria-label={`Open run ${r.run_id}`}>#{r.run_id.slice(-6)}<ExternalLink className="size-3" aria-hidden /></a> : null}
              </div>
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                {r.started_at ? <time dateTime={r.started_at} title={r.started_at}>{stampLong(r.started_at, tz)}</time> : null}
                <span>{mins(r.duration_ms)}</span>
                {r.conclusion ? <span>{r.conclusion}</span> : null}
                <span className="tabular-nums text-foreground">{r.usage_known ? compact(total) : "usage unknown"}</span>
              </p>
              {r.usage_known ? <TierBar by={r.models ?? r.tokens} fmt={compact} /> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function CiCard({ d, ci, onChanged }: { d: DashboardResponse; ci: Ci | null; onChanged: () => void }) {
  const { tz, account, range, viewOnly } = useDash();
  const accounts = useCard<{ accounts: { account: string; email?: string | null }[] }>("accounts", d, account, tz, false).data?.accounts;
  const bind = (pc: string, account: string) => fetch("/api/ci/bind", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pc, account }) }).then(onChanged).catch(() => {});
  const cov = ci?.coverage;
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="CI usage" data-testid="ci-card">
      <div className="mb-3"><h2 className="font-semibold text-base">CI</h2><p className="text-xs text-muted-foreground">Claude in GitHub Actions, last {periodName(range, tz)}. Tokens by model.</p></div>
      {cov ? (
        <div className={`mb-4 rounded-lg border px-3 py-2 text-sm ${cov.missing > 0 ? "border-amber-500/50" : ""}`} data-testid="ci-coverage">
          <p className="font-medium">CI coverage: {cov.reporting}/{cov.total} Claude workflows reporting · {cov.missing} runs missing</p>
          <p className="text-xs text-muted-foreground">Last {cov.days} days{cov.scanned_at ? <>, scanned <time dateTime={cov.scanned_at} title={cov.scanned_at}>{stampLong(cov.scanned_at, tz)}</time></> : null}.</p>
          {cov.missing > 0 ? <p className="mt-1 text-xs text-muted-foreground">Fill the gaps with <code>node scripts/backfill-ci.mjs --repo owner/name --workflow file.yml</code>.</p> : null}
        </div>
      ) : null}
      {ci?.sources.length ? (
        <div className="mb-4 space-y-2" data-testid="ci-sources">
          <p className="text-xs text-muted-foreground">Each secret logs in to one Claude account. Pick which, so its usage counts against that account&apos;s limits.</p>
          <ul className="space-y-2">
            {ci.sources.map((s) => (
              <li key={s.pc} className="flex flex-col gap-1 rounded-lg border px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                <span className="min-w-0 text-sm">
                  <span className="flex items-center gap-2 font-medium">
                    <span className="inline-flex min-w-0 items-center gap-1" data-source="github" title={`GitHub repo ${s.repo} (secret ${s.credential})\nWorkflow: ${s.workflows.join(", ")}\nStarted by: ${s.actors.join(", ")} (${s.events.join(", ")})\nRunner: ${s.runner_os.join(", ")}\n${s.runs} runs, last ${s.last_run?.slice(0, 16).replace("T", " ")} UTC`}>
                      <GitHub /><span className="truncate">GitHub · {s.repo}</span>
                    </span>
                    <a href={`https://github.com/${s.repo}`} target="_blank" rel="noreferrer" aria-label={`Open ${s.repo} on GitHub`}><ExternalLink className="size-3" aria-hidden /></a>
                  </span>
                  <span className="block text-xs text-muted-foreground">secret {s.credential} · {s.runs} runs · last {s.last_run ? <time dateTime={s.last_run} title={s.last_run}>{stampLong(s.last_run, tz)}</time> : "-"}{s.last_run_url ? <> (<a href={s.last_run_url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">open</a>)</> : null}</span>
                  <span className="block text-xs text-muted-foreground">workflow {s.workflows.join(", ")} · by {s.actors.join(", ")} ({s.events.join(", ")}) · runner {s.runner_os.join(", ")}</span>
                </span>
                {!viewOnly && <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{s.account ? "Account" : "Account unknown, pick one"}</span>
                  <select aria-label={`Account for ${s.repo} ${s.credential}`} data-testid="ci-bind" className="max-w-48 rounded-md border bg-background px-2 py-1 text-sm text-foreground" value={s.account ?? "unknown"} onChange={(e) => bind(s.pc, e.target.value)}>
                    <option value="unknown">Unknown</option>
                    {(accounts ?? []).map((a) => <option key={a.account} value={a.account}>{a.email ?? a.account}</option>)}
                  </select>
                </label>}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {ci?.workflows.length ? (
        <div className="grid gap-6 lg:grid-cols-2">
        <table className="w-full table-fixed text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground"><th className="pb-1.5 font-normal">Workflow</th><th className="w-16 pb-1.5 text-right font-normal">Runs</th><th className="w-20 pb-1.5 text-right font-normal">Cost</th></tr></thead>
          <tbody>{ci.workflows.map((w) => <tr key={`${w.repo}/${w.workflow}`} className="border-t"><td className="py-2 pr-2"><span className="block truncate" title={`${w.repo} ${w.workflow}`}>{w.repo} · {w.workflow}</span></td><td className="py-2 text-right tabular-nums">{int(w.runs)}</td><td className="py-2 text-right tabular-nums">{usd(w.cost_usd)}</td></tr>)}</tbody>
        </table>
        <RecentRuns runs={ci.recent ?? []} tz={tz} />
        </div>
      ) : <p className="text-sm text-muted-foreground">No CI runs for this account in this range.</p>}
    </section>
  );
}
