"use client";
// Quality tab cards: What to do next, Recent PRs, Cost per task, PR quality (v4 ScreenQuality, ScreenQualityPRs).
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { useState } from "react";
import { CardError } from "@/components/spend/card-error";
import { useDash } from "@/components/dashboard/state";
import { periodName } from "@/lib/filters";
import { usd } from "@/lib/format";
import { MIN_N, settlingNote } from "@/lib/honest";
import { type Delta, type DeltaKey, deltaText, lastSeen } from "@/lib/limit-view";
import { nextSteps } from "@/lib/next-steps";
import { type Metric, ciCell, partialText, reworkCell, sampleLines, sparkPoints } from "@/lib/quality-view";
import { stamp } from "@/lib/spend-format";
import { useCard } from "@/lib/use-card";
import type { DashboardResponse } from "@/lib/dashboard-types";

type Cur = { merged: number; good: number; reworked: number; reverted: number; rework_pending: number; ci_known: number; ci_pass: number; tasks: number; escalations: number; first_try_ci: number | null; rework_rate: number | null };
type Pr = { repo: string; number: number; title: string; status: string; first_ci_pass: boolean | null; cost_usd: number; fixed_by: number | null; reverted_by: number | null };
type Cov = { scanned_at: string; finished: boolean; planned: number; ok: string[]; failed: { repo: string }[]; cut: string[]; accounts: string[]; partial: boolean };
export type Q = {
  weeks: { first_try_ci: number | null; rework_rate: number | null; escalation_rate: number | null; cost_per_good: number | null }[];
  deltas: Record<string, Delta>; prs: Pr[]; reworked: Pr[]; coverage: Cov | null; scanned_at: string | null; corrections: Delta; totals: { prs: number }; compare_label: string; cur: Cur;
};
type Task = { key: string; repo: string; kind: string; number: number; cost_usd: number; sessions: number; last_ts: string; sessions_list: { session_id: string }[] };
type Tasks = { tasks: Task[]; totals: { tasks: number; cost_usd: number; unattributed_usd: number; retries: number; duplicates: number; escalations: number; stalled: number } };

const SHELL = "min-w-0 rounded-xl border bg-card p-4 sm:p-5";
const TONE = { better: "text-green-600 dark:text-green-500", worse: "text-red-600 dark:text-red-500", same: "text-muted-foreground" } as const;
const short = (repo: string) => repo.split("/").pop() ?? repo;
const Skel = ({ label }: { label: string }) => <section className="min-h-40 animate-pulse rounded-xl border bg-card" aria-busy="true" aria-label={label} />;
const Time = ({ iso, text }: { iso: string; text: string }) => <time className="whitespace-nowrap" title={iso}>{text}</time>;
const ShowMore = ({ n, what, open, toggle }: { n: number; what: string; open: boolean; toggle: () => void }) =>
  n > 0 || open ? <button type="button" onClick={toggle} className="mt-2 flex min-h-11 items-center text-sm text-primary hover:underline focus-visible:outline-2 sm:min-h-9">{open ? "Show fewer" : `Show ${n} more ${what}`}</button> : null;

export function useQuality(d: DashboardResponse | null) {
  const { account, tz } = useDash();
  return useCard<Q>("quality", d, account, tz);
}

export function NextSteps({ q }: { q: Q }) {
  const cov = q.coverage && { ...q.coverage, ok: q.coverage.ok.length };
  const steps = nextSteps({ cur: q.cur, coverage: cov as never });
  return (
    <section aria-label="What to do next" data-testid="next-steps" className={SHELL}>
      <h2 className="text-base font-semibold">What to do next</h2>
      {steps.length ? (
        <ul className="mt-2 space-y-1 text-sm" data-testid="next-steps-list">
          {steps.map((s) => <li key={s.id} className={s.tone === "warn" ? "text-amber-600 dark:text-amber-500" : "text-muted-foreground"}>{s.text}</li>)}
        </ul>
      ) : <p className="mt-2 text-sm text-muted-foreground" data-testid="next-steps-empty">{`No suggestions yet: every sample is under ${MIN_N}, so any advice would be noise.`}</p>}
    </section>
  );
}

export function RecentPrs({ q }: { q: Q }) {
  const { otherTool, tool } = useDash();
  const [all, setAll] = useState(false);
  const rows = all ? q.prs : q.prs.slice(0, 6);
  const link = (p: Pr) => `https://github.com/${p.repo}/pull/${p.number}`;
  return (
    <section aria-label="Recent PRs" data-testid="recent-prs" className={SHELL}>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold">Recent PRs</h2>
        <span className="text-xs text-muted-foreground">{q.prs.length} of {q.totals.prs}</span>
      </div>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full text-sm" data-testid="recent-prs-table">
          <thead><tr className="text-left text-xs text-muted-foreground">
            <th className="py-2 pr-3 font-medium">PR</th><th className="py-2 pr-3 font-medium">Project</th><th className="py-2 pr-3 text-right font-medium">Cost ($)</th><th className="py-2 pr-3 font-medium">CI passed first try</th><th className="py-2 font-medium">Needed rework</th>
          </tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={`${p.repo}#${p.number}`} className="border-t">
              <td className="py-2 pr-3"><a className="text-primary hover:underline" href={link(p)}>#{p.number}</a></td>
              <td className="max-w-40 truncate py-2 pr-3" title={p.repo}>{short(p.repo)}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{p.cost_usd > 0 ? usd(p.cost_usd) : "-"}</td>
              <td className="py-2 pr-3">{ciCell(p.first_ci_pass)}</td>
              <td className="py-2">{reworkCell(p)}</td>
            </tr>))}</tbody>
        </table>
      </div>
      <ul className="sm:hidden" data-testid="recent-prs-rows">{rows.map((p) => (
        <li key={`${p.repo}#${p.number}`} className="border-t first:border-t-0">
          <a className="flex min-h-[52px] items-center justify-between gap-2 py-1.5" href={link(p)}>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">#{p.number} · {short(p.repo)}</span>
              <span className="block text-xs text-muted-foreground">CI first try: {ciCell(p.first_ci_pass)} · Rework: {reworkCell(p)}</span>
            </span>
            <b className="tabular-nums">{p.cost_usd > 0 ? usd(p.cost_usd) : "-"}</b>
          </a>
        </li>))}</ul>
      <ShowMore n={q.prs.length - 6} what="PRs" open={all} toggle={() => setAll(!all)} />
      <p className="mt-2 text-xs text-muted-foreground">{otherTool ? `Only PRs with ${tool.name} spend linked to them; the others were not made with ${tool.name}.` : "Cost is the Claude spend linked to the PR; \"-\" means none was linked."}</p>
    </section>
  );
}

export function TasksCard({ d, onOpen }: { d: DashboardResponse; onOpen: (id: string) => void }) {
  const { account, tz, range } = useDash();
  const c = useCard<Tasks>("tasks", d, account, tz);
  const [all, setAll] = useState(false);
  if (c.failed) return <CardError label="Cost per task" onRetry={c.reload} />;
  if (!c.data) return <Skel label="Cost per task" />;
  const { tasks, totals: t } = c.data, rows = all ? tasks : tasks.slice(0, 8);
  const tiles: [string, React.ReactNode, string?][] = [["Tasks found", t.tasks], ["Spend on tasks", usd(t.cost_usd)], ["Not linked", usd(t.unattributed_usd), "Sessions with no issue or PR number in the branch or prompt, or hidden from you"]];
  return (
    <section aria-label="Cost per task" data-testid="tasks-card" className={SHELL}>
      <div className="mb-3"><h2 className="text-base font-semibold">Cost per task</h2>
        <p className="text-xs text-muted-foreground">Sessions grouped by the GitHub issue or PR in their branch name or first prompt, last {periodName(range, tz)}</p></div>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(([l, v, hint]) => <div key={l}><p className="text-xs text-muted-foreground" title={hint}>{l}</p><p className="text-xl font-semibold tabular-nums">{v}</p></div>)}
        <div><p className="text-xs text-muted-foreground">Retries / duplicates / escalations / stalled</p>
          <p className="text-xl font-semibold tabular-nums" data-testid="tasks-signals">{t.retries} / {t.duplicates} / {t.escalations} / {t.stalled}</p></div>
      </div>
      <ul className="flex flex-col" data-testid="tasks-list">{rows.map((k) => (
        <li key={k.key}>
          <button type="button" onClick={() => onOpen(k.sessions_list[0].session_id)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5 rounded-md px-2 py-1.5 text-left hover:bg-muted/60 focus-visible:outline-2">
            <span className="truncate text-sm" title={`${k.repo}#${k.number}`}>{short(k.repo)} {k.kind} #{k.number}</span>
            <span className="text-right text-sm font-medium tabular-nums">{usd(k.cost_usd)}</span>
            <span className="text-xs text-muted-foreground">{k.sessions} {k.sessions === 1 ? "session" : "sessions"}</span>
            <span className="text-right text-xs text-muted-foreground"><Time iso={k.last_ts} text={stamp(k.last_ts, tz)} /></span>
          </button>
        </li>))}</ul>
      <ShowMore n={tasks.length - 8} what="tasks" open={all} toggle={() => setAll(!all)} />
      <p className="mt-3 px-2 text-xs text-muted-foreground">Merged PRs as verified tasks need GitHub data and are not shown yet.</p>
    </section>
  );
}

const TILES: { m: Metric; key: DeltaKey; testid: string; label: string; hint: string; value: (c: Cur) => string }[] = [
  { m: "cost_per_good", key: "cost_per_good", testid: "cost_per_good", label: "Cost per good PR", hint: "All spend of this account type on the PRs merged in this period, divided by those merged without a revert or quick fix. Lower is better.", value: () => "" },
  { m: "first_try_ci", key: "first_try_ci", testid: "first_try_ci", label: "First-try CI pass", hint: "Merged PRs whose first pushed commit passed every check that finished (cancelled and skipped runs ignored). Higher is better.", value: (c) => (c.first_try_ci === null ? "-" : `${Math.round(c.first_try_ci * 100)}%`) },
  { m: "rework", key: "rework", testid: "rework", label: "Rework rate", hint: "Merged PRs that were reverted or needed a follow-up fix within 7 days. Recent PRs can still rise. Lower is better.", value: (c) => (c.rework_rate === null ? "-" : `${Math.round(c.rework_rate * 100)}%`) },
  { m: "escalation", key: "cost_per_good", testid: "escalation", label: "Escalation rate", hint: "Tasks retried on a pricier model. Lower is better.", value: (c) => (c.tasks ? `${Math.round((c.escalations / c.tasks) * 100)}%` : "-") },
];
const Delta_ = ({ k, dl, label }: { k: DeltaKey; dl: Delta | undefined; label: string }) => {
  const tone = dl?.tone ?? null, ch = dl?.change ?? 0;
  if (!dl || tone === null) return <span className="text-xs text-muted-foreground">no change data yet</span>;
  const Icon = ch > 0 && tone !== "same" ? ArrowUpRight : ch < 0 && tone !== "same" ? ArrowDownRight : Minus;
  return <span className={`inline-flex items-center gap-1 text-xs ${TONE[tone]}`}><Icon className="size-3.5" aria-hidden /><span className="tabular-nums">{deltaText(k, dl, label, usd)}</span></span>;
};

export function PrQuality({ q }: { q: Q }) {
  const { tz, otherTool } = useDash();
  const cov = q.coverage, c = q.cur, lines = sampleLines(c), settle = settlingNote(c.rework_pending, c.merged, "merged PRs", "7-day rework window");
  const none = otherTool && c.good === 0;
  const cost = (c as Cur & { cost_per_good?: number }).cost_per_good ?? q.deltas.cost_per_good?.cur ?? 0;
  return (
    <section aria-label="PR quality" data-testid="quality-card" className={SHELL}>
      <div className="mb-3"><h2 className="text-base font-semibold">PR quality</h2>
        <p className="text-xs text-muted-foreground">Did the work hold up? Merged PRs of the selected period, from the daily GitHub scan{q.scanned_at ? <>, last run <Time iso={q.scanned_at} text={lastSeen(q.scanned_at, new Date(), tz)} /></> : null}.</p></div>
      {cov ? (
        <div className={`mb-3 rounded-md px-3 py-2 text-xs ${cov.partial ? "bg-muted/40 text-amber-600 dark:text-amber-500" : "bg-muted/40 text-muted-foreground"}`} data-testid="coverage-banner">
          <p>Last PR scan <Time iso={cov.scanned_at} text={lastSeen(cov.scanned_at, new Date(), tz)} />: {cov.ok.length} of {cov.planned} repos scanned for {cov.accounts.join(", ")}.{partialText(cov)}</p>
        </div>
      ) : null}
      <div className="mb-4" data-testid="quality-corrections">
        <p className="text-xs text-muted-foreground">Corrections per session</p>
        <p className="text-xl font-semibold tabular-nums">{q.corrections.cur === null ? "-" : q.corrections.cur.toFixed(2)}</p>
        <Delta_ k="corrections" dl={q.corrections} label={q.compare_label} />
        <p className="text-xs text-muted-foreground">Prompts where you pushed back (no, wrong, revert, why did you...) per session. Lower is better.</p>
      </div>
      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {TILES.map((t) => {
          const dl = t.m === "escalation" ? q.deltas.escalation : q.deltas[t.key], pts = sparkPoints(q.weeks, t.m);
          return (
            <div key={t.m} data-testid={`quality-${t.testid}`}>
              <p className="text-xs text-muted-foreground">{t.label}</p>
              <p className="text-xl font-semibold tabular-nums">{t.m === "cost_per_good" ? (none ? "-" : usd(cost)) : t.value(c)}</p>
              <Delta_ k={t.key} dl={dl} label={q.compare_label} />
              <p className="text-xs tabular-nums text-amber-600 dark:text-amber-500" data-testid={`quality-${t.testid}-sample`}>{lines[t.m]}</p>
              {t.m === "rework" && settle ? <p className="text-xs text-amber-600 dark:text-amber-500" data-testid="settling-note">{settle}</p> : null}
              {pts ? <svg viewBox="0 0 100 32" className="h-8 w-full text-primary" aria-hidden><polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /></svg> : <p className="text-xs text-muted-foreground">Not enough weeks yet for a trend.</p>}
              <p className="text-xs text-muted-foreground">{t.hint}</p>
            </div>
          );
        })}
      </div>
      <div className="mb-4 rounded-md bg-muted/40 px-3 py-2" data-testid="rework-explain">
        <p className="text-xs font-medium">What counts as rework</p>
        <p className="text-xs text-muted-foreground">A merged PR counts as reworked when a later PR in the same repo within 7 days names it or changes the same code files with a fix title, and as reverted when a later PR reverts it.</p>
        {q.reworked.length ? (
          <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">{q.reworked.map((p) => {
            const by = p.reverted_by ?? p.fixed_by;
            return <li key={`${p.repo}#${p.number}`}>{short(p.repo)} <a className="text-primary hover:underline" href={`https://github.com/${p.repo}/pull/${p.number}`}>#{p.number}</a> {p.title}{by ? <> · {p.reverted_by ? "Reverted" : "Reworked"} by <a className="text-primary hover:underline" href={`https://github.com/${p.repo}/pull/${by}`}>#{by}</a></> : null}</li>;
          })}</ul>
        ) : <p className="mt-1 text-xs text-muted-foreground">No reworked or reverted PRs in this period.</p>}
      </div>
    </section>
  );
}
