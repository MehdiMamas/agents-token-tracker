"use client";
// Spend card 8: mechanical work (tests, CI waits, git, lookups) on pricier models, and the Haiku targets (v4 ScreenSpend).
import { useDash } from "@/components/dashboard/state";
import { TIER_NAME, TierBar } from "@/components/dashboard/shared";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { periodName } from "@/lib/filters";
import { compact, int, usd } from "@/lib/format";
import { type MechBar, groupBy, roleBars } from "@/lib/mechanical-view";
import { sourceLabel } from "@/lib/source";
import { stamp } from "@/lib/spend-format";
import { useCard } from "@/lib/use-card";
import { CardError } from "./card-error";

type Row = { day: string; person: string | null; pc: string; category: string; model: string; cost_usd: number; calls: number; tokens: number };
type Period = { haiku_usd: number; total_usd: number; haiku_jobs: number; helper_jobs: number; opus_helper_jobs: number };
type Mech = { rows: Row[]; totals: { opus_usd: number; sonnet_usd: number; haiku_usd: number; saved_if_haiku_usd: number }; roles: { role: "main" | "worker" | "subagent"; tier: "opus" | "sonnet" | "haiku"; cost_usd: number; prev_cost_usd: number }[]; sessions: Sess[]; haiku: { current: Period; previous: Period; target: { cost_min_pct: number; cost_max_pct: number; jobs_pct: number } } };
type Sess = { pc: string; session_id: string; project: string | null; cost_usd: number; calls: number; tokens: number; last_ts: string; models: { tier: string; tokens: number }[] };
const TIERS = ["opus", "sonnet", "haiku"] as const;
const NAME = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" } as const;
const tierOf = (m: string) => TIERS.find((t) => m.toLowerCase().includes(t));
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
const Dot = ({ t, dashed }: { t: string; dashed?: boolean }) => <i aria-hidden className={`inline-block size-2.5 shrink-0 rounded-full${dashed ? " border border-dashed" : ""}`} data-testid={dashed ? "saved-marker" : undefined} style={dashed ? { borderColor: `var(--tier-${t})` } : { background: `var(--tier-${t})` }} />;

function BarRows({ rows }: { rows: MechBar[] }) {
  const max = Math.max(...rows.map((r) => r.value), 1e-9), total = rows.reduce((a, r) => a + r.value, 0) || 1;
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((r) => (
        <li key={r.key}>
          <div className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 text-left">
            <span className="flex min-w-0 items-center gap-2 text-sm"><span className="truncate" title={r.label ?? r.key}>{r.label ?? r.key}</span></span>
            <span className="tabular-nums text-sm">{usd(r.value)}</span>
            <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">{Math.round((r.value / total) * 100)}%</span>
            <span className="col-span-3 h-1.5 overflow-hidden rounded-full bg-muted">
              <span className="flex h-full gap-px overflow-hidden rounded-full" style={{ width: `${Math.max(1.5, (r.value / max) * 100)}%` }}>
                {r.segments.map((g) => <span key={g.tier} data-tier={g.tier} title={`${TIER_NAME[g.tier]}: ${usd(g.value)}`} className="block h-full" style={{ flexGrow: g.value, flexBasis: 0, minWidth: 2, background: `var(--tier-${g.tier})` }} />)}
              </span>
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function TopSessions({ sessions, tz, onOpen }: { sessions: Sess[]; tz: string; onOpen: (id: string) => void }) {
  if (!sessions.length) return null;
  return (
    <div className="mt-4" data-testid="mechanical-sessions">
      <p className="mb-1 px-2 text-xs text-muted-foreground">Top sessions (biggest mechanical spend)</p>
      <ul className="flex flex-col">
        {sessions.map((s) => {
          const total = s.models.reduce((a, m) => a + m.tokens, 0);
          return (
            <li key={`${s.pc}/${s.session_id}`}>
              <button type="button" onClick={() => onOpen(s.session_id)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5 rounded-md px-2 py-1.5 text-left hover:bg-muted/60 focus-visible:outline-2">
                <span className="flex min-w-0 items-baseline gap-1.5 text-sm" title={`${s.project ?? "(no project)"} ${s.session_id}`}>
                  <span className="truncate">{s.project ?? "(no project)"}</span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground" data-testid="session-id">{s.session_id.slice(0, 8)}</span>
                </span>
                <span className="text-right font-medium text-sm tabular-nums">{usd(s.cost_usd)}</span>
                <span className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground">
                  <span aria-label="Model mix" className="mt-1 flex h-1.5 w-10 shrink-0 gap-px overflow-hidden rounded-full bg-muted">
                    {s.models.map((m) => <span key={m.tier} data-tier={m.tier} title={`${TIER_NAME[m.tier as keyof typeof TIER_NAME]}: ${compact(m.tokens)} tokens`} style={{ flexGrow: m.tokens, flexBasis: 0, background: `var(--tier-${m.tier})` }} />)}
                  </span>
                  <span className="min-w-0">{s.models.map((m) => `${TIER_NAME[m.tier as keyof typeof TIER_NAME]} ${total ? Math.round((m.tokens / total) * 100) : 0}%`).join(" · ")} · {sourceLabel(s.pc).label} · {compact(s.tokens)} tok</span>
                </span>
                <span className="text-right text-xs text-muted-foreground">{int(s.calls)} calls · {stamp(s.last_ts, tz)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Mechanical({ d, onOpen }: { d: DashboardResponse; onOpen: (id: string) => void }) {
  const { account, tz, range } = useDash();
  const c = useCard<Mech>("mechanical-spend", d, account, tz);
  if (c.failed) return <CardError label="Mechanical work on pricier models" onRetry={c.reload} />;
  if (!c.data) return <section className="min-h-40 animate-pulse rounded-xl border bg-card" aria-busy="true" aria-label="Mechanical work on pricier models" />;
  const live = "preset" in range && (range.preset === "week" || range.preset === "5h");
  const { rows, totals, haiku } = c.data, cur = haiku.current, prev = haiku.previous;
  const calls = rows.reduce((s, r) => s + r.calls, 0), tokens = rows.reduce((s, r) => s + r.tokens, 0);
  const hTokens = rows.filter((r) => tierOf(r.model) === "haiku").reduce((s, r) => s + r.tokens, 0);
  const tokBy = { opus: 0, sonnet: 0, haiku: 0 } as Record<(typeof TIERS)[number], number>;
  for (const r of rows) { const t = tierOf(r.model); if (t) tokBy[t] += r.tokens; }
  const days: string[] = [];
  for (let t = Date.parse(d.range.from.slice(0, 10)); t <= Date.parse(d.range.to.slice(0, 10)); t += 864e5) days.push(new Date(t).toISOString().slice(0, 10)); // shortcut: daily bars only, no hourly view for 1-2 day ranges
  const per = days.map((day) => { const o = { opus: 0, sonnet: 0, haiku: 0 } as typeof tokBy; for (const r of rows.filter((x) => x.day === day)) { const t = tierOf(r.model); if (t) o[t] += r.cost_usd; } return { day, ...o, sum: o.opus + o.sonnet + o.haiku }; });
  const max = Math.max(0, ...per.map((p) => p.sum));
  const share = pct(cur.haiku_usd, cur.total_usd), band = share < haiku.target.cost_min_pct ? "under target" : share > haiku.target.cost_max_pct ? "over target" : "on target";
  const tiles: [string, string, string, string?][] = [["On Opus", usd(totals.opus_usd), "opus"], ["On Sonnet", usd(totals.sonnet_usd), "sonnet"], ["On Haiku", usd(totals.haiku_usd), "haiku"], ["Saved if moved to Haiku (up to)", usd(totals.saved_if_haiku_usd), "haiku", "saved"]];
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Mechanical work on pricier models" data-testid="mechanical-card">
      <div className="mb-3"><h2 className="font-semibold text-base">Mechanical work by model</h2><p className="text-xs text-muted-foreground">Tests, CI/deploy waiting, git/PR and lookups, last {periodName(range, tz)}, {int(calls)} calls</p></div>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(([l, v, t, s]) => (
          <div key={l}><p className="flex items-center gap-1.5 text-xs text-muted-foreground" title={s ? "Upper bound: assumes every one of these calls could have run on Haiku with the same context." : undefined}><Dot t={t} dashed={!!s} />{l}</p>
            <p className="font-semibold text-xl tabular-nums" data-testid={s ? "mechanical-saved" : undefined} title={s ? "Upper bound: assumes every call could run on Haiku at the same context." : undefined}>{v}</p></div>
        ))}
      </div>
      <div className="mb-4 space-y-1.5" data-testid="mechanical-tokens">
        <p className="text-xs text-muted-foreground">Tokens: <span className="font-medium text-foreground tabular-nums">{compact(tokens)}</span></p>
        <TierBar by={tokBy} fmt={compact} />
        <p className="text-xs text-muted-foreground" data-testid="mechanical-haiku-share">Haiku share: <span className="font-medium text-foreground tabular-nums">{pct(hTokens, tokens)}%</span> of tokens, <span className="font-medium text-foreground tabular-nums">{pct(totals.haiku_usd, totals.opus_usd + totals.sonnet_usd + totals.haiku_usd)}%</span> of cost</p>
      </div>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="mechanical-haiku-target">
        <div><p className="text-xs text-muted-foreground">Haiku share of all spend</p><p className="font-semibold text-xl tabular-nums" data-testid="haiku-cost-share">{share}%</p>
          <p className="text-xs text-muted-foreground" data-testid="haiku-cost-band">{band}, target {haiku.target.cost_min_pct}-{haiku.target.cost_max_pct}% (before: {pct(prev.haiku_usd, prev.total_usd)}%)</p></div>
        <div><p className="text-xs text-muted-foreground">Haiku share of helper jobs</p><p className="font-semibold text-xl tabular-nums" data-testid="haiku-jobs-share">{pct(cur.haiku_jobs, cur.helper_jobs)}%</p>
          <p className="text-xs text-muted-foreground">{cur.haiku_jobs} of {cur.helper_jobs} workers and subagents, target about {haiku.target.jobs_pct}% (before: {pct(prev.haiku_jobs, prev.helper_jobs)}%)</p></div>
        <div><p className="text-xs text-muted-foreground">Helpers on Opus</p><p className="font-semibold text-xl tabular-nums" data-testid="opus-helpers">{cur.opus_helper_jobs}</p>
          <p className="text-xs text-muted-foreground">workers and subagents that ran on Opus (before: {prev.opus_helper_jobs}). Counted by model that ran, the requested model is not recorded.</p></div>
      </div>
      {per.length ? (
        <div data-testid="mechanical-trend">
          <p className="mb-1 flex justify-between text-[10px] text-muted-foreground"><span>Per day</span><span>max {max > 0 ? usd(max) : "$0.000"}</span></p>
          <ol className="flex h-20 items-end gap-px border-b" aria-label="Mechanical spend per day">
            {per.map((p) => (
              <li key={p.day} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${p.day}: ${usd(p.sum)} (${TIERS.map((t) => `${NAME[t]} ${usd(p[t])}`).join(" / ")})`}>
                <span className="flex w-full flex-col-reverse overflow-hidden rounded-t-sm" style={{ height: `${max > 0 ? (p.sum / max) * 100 : 0}%`, minHeight: p.sum > 0 ? 2 : 0 }}>
                  {TIERS.map((t) => <span key={t} data-tier={t} style={{ flexGrow: p[t], flexBasis: 0, background: `var(--tier-${t})` }} />)}
                </span>
              </li>
            ))}
          </ol>
          <ol className="mt-1 flex gap-px text-[10px] text-muted-foreground">{per.map((p) => <li key={p.day} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">{Number(p.day.slice(8))}</li>)}</ol>
        </div>
      ) : null}
      {rows.length ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div data-testid="mechanical-roles"><p className="mb-1 px-2 text-xs text-muted-foreground">By role (main, worker, subagent)</p><BarRows rows={roleBars(c.data.roles, live)} /></div>
          <div data-testid="mechanical-categories"><p className="mb-1 px-2 text-xs text-muted-foreground">By kind of work</p><BarRows rows={groupBy(rows, (r) => r.category)} /></div>
          <div><p className="mb-1 px-2 text-xs text-muted-foreground">By person</p><BarRows rows={groupBy(rows, (r) => (r.person ? d.names[r.person] ?? r.person : "Unknown"))} /></div>
          <div><p className="mb-1 px-2 text-xs text-muted-foreground">By PC</p><BarRows rows={groupBy(rows, (r) => r.pc).map((r) => ({ ...r, label: sourceLabel(r.key).label }))} /></div>
        </div>
      ) : <p className="mt-4 text-sm text-muted-foreground">No mechanical calls in this range.</p>}
      <TopSessions sessions={c.data.sessions} tz={tz} onOpen={onOpen} />
      <ul className="mt-3 flex gap-x-4 px-2 text-xs text-muted-foreground" aria-label="Model tiers">{TIERS.map((t) => <li key={t} className="flex items-center gap-1.5"><Dot t={t} />{NAME[t]}</li>)}</ul>
    </section>
  );
}
