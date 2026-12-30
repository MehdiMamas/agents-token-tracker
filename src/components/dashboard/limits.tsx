"use client";
import { GitBranch, Monitor } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { ResetsBlock } from "@/components/dashboard/resets-block";
import { Tip } from "@/components/ui/tooltip";
import { type AccountInfo, accountLabel, accountTitle } from "@/lib/accounts-shared";
import { isClaudeAccount, toolOf } from "@/lib/tools";
import { usd } from "@/lib/format";
import { modelColor, modelName } from "@/lib/model-names";
import { countdown, ago, shownWindows, type PlanSource } from "@/lib/limit-math";
import { ALERT_TEXT, dayLong, elapsedPct, paceChip, shareText, whenShort } from "@/lib/limit-view";
import { sourceLabel } from "@/lib/source";

type Share = { key: string; cost: number; pct: number };
type Person = { person: string; cost: number; pct: number; models: Share[]; pcs: Share[] };
type Win = {
  name: string; label: string; status: "none" | "expired" | "live" | "ended";
  pct: number | null; start: string | null; resetsAt: string | null; capturedAt: string | null; fromPc: string | null;
  atResetPct: number | null; runsOutAt: string | null; alert: "none" | "reserve" | "runs_out"; people: Person[];
};
type Week = { start: string; resetsAt: string; usedPct: number; capturedAt: string; pc: string; peak: number; early?: boolean };
type CapAcc = { label: string; plan: string | null; pct: number | null; spendUsd: number; capUsd: number | null; basis: "measured" | "plan" | "unknown"; windows: number };
type Comb = { name: string; label: string; spendUsd: number; pct: number | null; capUsd: number | null; accounts: CapAcc[]; reference: { label: string; windows: number; basis: string } | null; reason: string | null };
type View = { multi?: { accounts: AccountInfo[]; combined: Comb[] }; limits: Win[] | null; limitPast: Record<string, Win | null> | null; limitHistory: { weeks: Week[] } | null; account: { account: string; email: string | null; displayName: string | null } | null; names: Record<string, string> };

const useNow = () => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(id); }, []);
  return now;
};

function Source({ pc }: { pc: string }) {
  const s = sourceLabel(pc), Icon = s.kind === "github" ? GitBranch : Monitor;
  return <span className="inline-flex min-w-0 items-center gap-1" title={s.title} data-source={s.kind}><Icon className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{s.label}</span></span>;
}

/** Some tools count a limit down from 100% left, Claude counts it up to 100% used: each account shows its own app's way. */
function LeftBar({ w, now }: { w: Win; now: number }) {
  const left = 100 - (w.pct ?? 0);
  const time = w.start && w.resetsAt && w.status === "live" ? 100 - elapsedPct(w.start, w.resetsAt, now) : null;
  return (
    <div className="relative py-1">
      <div role="meter" aria-label={`${w.label} left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(left)} className="h-3 overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full bg-primary" style={{ width: `${left}%` }} />
      </div>
      {time !== null ? (
        <Tip text={`Time left in this window: ${Math.round(time)}%`}>
          <span tabIndex={0} aria-label={`Time left in this window: ${Math.round(time)}%`} className="absolute top-0 bottom-0 -ml-2 flex w-4 justify-center" style={{ left: `${time}%` }}>
            <span className="h-full w-0.5 rounded-full bg-muted-foreground ring-2 ring-card" />
          </span>
        </Tip>
      ) : null}
    </div>
  );
}

function Bar({ w, names, now }: { w: Win; names: Record<string, string>; now: number }) {
  const el = w.start && w.resetsAt && w.status === "live" ? elapsedPct(w.start, w.resetsAt, now) : null;
  return (
    <div className="relative py-1">
      <div role="meter" aria-label={`${w.label} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(w.pct ?? 0)} className="flex h-3 overflow-hidden rounded-full bg-muted">
        {w.people.flatMap((p, pi) => p.models.map((m, mi) => (
          <Tip key={`${p.person}-${m.key}`} text={`${names[p.person] ?? p.person} · ${modelName(m.key)} ${usd(m.cost)} · ${shareText(m.pct)}`}>
            <span tabIndex={0} data-testid="limit-segment" data-person={p.person} data-model={m.key} data-pct={m.pct}
              className={`h-full ${pi + mi > 0 ? "border-l border-card/60" : ""}`} style={{ width: `${m.pct}%`, minWidth: 2, background: modelColor(m.key), opacity: 1 }} />
          </Tip>
        )))}
      </div>
      {el !== null ? (
        <Tip text={`Time elapsed in this window: ${Math.round(el)}%`}>
          <span tabIndex={0} aria-label={`Time elapsed in this window: ${Math.round(el)}%`} className="absolute top-0 bottom-0 -ml-2 flex w-4 justify-center" style={{ left: `${el}%` }}>
            <span className="h-full w-0.5 rounded-full bg-muted-foreground ring-2 ring-card" />
          </span>
        </Tip>
      ) : null}
    </div>
  );
}

/** With a person filter on: the picked people's share of this window next to the window total (old app: "Name: ~38% of 38% · $0.66 of $0.66"). */
function Picked({ w, names }: { w: Win; names: Record<string, string> }) {
  const { filters } = useDash();
  const sel = w.people.filter((p) => filters.person.includes(p.person));
  if (!sel.length || w.pct === null) return null;
  const pct = sel.reduce((a, p) => a + p.pct, 0), cost = sel.reduce((a, p) => a + p.cost, 0), all = w.people.reduce((a, p) => a + p.cost, 0);
  return (
    <p className="text-sm" data-testid="limit-picked">
      {sel.map((p) => names[p.person] ?? p.person).join(", ")}: <span className="font-medium tabular-nums">~{Math.round(pct)}% of {Math.round(w.pct)}%</span>{" "}
      <span className="text-xs text-muted-foreground">· {usd(cost)} of {usd(all)}</span>
    </p>
  );
}

function Legend({ w, names, down }: { w: Win; names: Record<string, string>; down: boolean }) {
  return (
    <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2" data-testid="limit-legend">
      {w.people.map((p) => (
        <li key={p.person} className="min-w-0" data-testid="limit-person" data-person={p.person}>
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{names[p.person] ?? p.person}</span>
            <span className="tabular-nums">~{Math.round(p.pct)}%{down ? " used" : ""}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{usd(p.cost)}</span>
          </div>
          <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
            {p.models.map((m) => (
              <span key={m.key} className="inline-flex items-center gap-1 tabular-nums"><i aria-hidden className="size-2 rounded-full" style={{ background: modelColor(m.key) }} />{modelName(m.key)} {usd(m.cost)} · {shareText(m.pct)}</span>
            ))}
          </div>
          {p.pcs.length > 1 || (p.pcs.length > 0 && p.pcs.every((c) => sourceLabel(c.key).kind === "github")) ? <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
            {p.pcs.map((c) => <span key={c.key} className="inline-flex items-center gap-1"><Source pc={c.key} /> {usd(c.cost)} · {shareText(c.pct)}</span>)}
          </div> : null}
        </li>
      ))}
    </ul>
  );
}

function WindowBlock({ w, v, now, tz }: { w: Win; v: View; now: number; tz: string }) {
  const { viewOnly } = useDash();
  const weekly = w.name === "seven_day", tool = toolOf(v.account?.account), down = tool.countsDown;
  if (w.status === "none" || w.status === "expired" || w.pct === null) {
    return (
      <div className="min-w-0 flex-1 space-y-2" data-testid="limit-window" data-window={w.name}>
        <span className="text-sm font-medium">{w.label}</span>
        <p className="text-sm text-muted-foreground">{w.status === "expired" && w.resetsAt && down ? `Reset on ${dayLong(w.resetsAt, tz)} at ${whenShort(w.resetsAt, tz).split(" ").slice(1).join(" ")}. Waiting for a new reading from a computer signed in to ${tool.name}.` : w.status === "expired" && w.resetsAt ? `The window reset at ${whenShort(w.resetsAt, tz).split(" ").slice(1).join(" ")}. Waiting for a new reading from a PC.` : down ? "No reading yet. It comes from Codex on a computer that has the tracker." : "No reading yet. It comes from the status line installed with the tracker (Pro and Max only)."}</p>
      </div>
    );
  }
  const live = w.status === "live", chip = live ? paceChip(w.atResetPct, w.runsOutAt, tz, down) : null;
  const chipClass = "rounded-full bg-muted px-2.5 py-1 text-xs";
  const pace = live && w.atResetPct !== null ? (w.atResetPct >= 100 && w.runsOutAt ? ` · at this pace it runs out around ${whenShort(w.runsOutAt, tz)}` : w.atResetPct < 100 ? ` · ~${Math.round(down ? 100 - w.atResetPct : w.atResetPct)}% ${down ? "left " : ""}at reset at this pace` : "") : "";
  return (
    <div className="min-w-0 flex-1 space-y-2" data-testid="limit-window" data-window={w.name}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium">{w.label}</span>
        {live && w.resetsAt ? (
          <span className="flex flex-wrap justify-end gap-1.5" data-testid="limit-chips">
            <span className={chipClass}>Resets in <time dateTime={w.resetsAt}>{countdown(Date.parse(w.resetsAt) - now)}</time>{weekly ? ` · ${whenShort(w.resetsAt, tz)}` : ""}</span>
            {chip ? <span className={`${chipClass} tabular-nums`}>{chip}</span> : null}
          </span>
        ) : <span className="text-xs text-muted-foreground">Ended</span>}
      </div>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <span className="text-3xl leading-none font-semibold tracking-tight tabular-nums" data-testid="limit-total">{Math.round(down ? 100 - w.pct : w.pct)}<span className="text-xl font-medium text-muted-foreground">% {down ? "left" : "used"}</span></span>
        <span className="text-xs text-muted-foreground">
          {live && w.capturedAt ? <>as of <time dateTime={w.capturedAt}>{ago(now - Date.parse(w.capturedAt))}</time></> : w.capturedAt ? `last reported ${whenShort(w.capturedAt, tz)}` : ""}
          {w.fromPc ? ` from ${w.fromPc}` : ""}{pace}
        </span>
      </div>
      {down ? <LeftBar w={w} now={now} /> : <Bar w={w} names={v.names} now={now} />}
      {live && w.alert !== "none" ? <p role="alert" data-testid="limit-alert" data-alert={w.alert} className="rounded-lg bg-[#fef3c7] px-3 py-2 text-sm font-medium text-[#7c3a06] dark:bg-[#3a2a10] dark:text-[#fcd9a0]">{ALERT_TEXT[w.alert]}</p> : null}
      <Picked w={w} names={v.names} />
      <Legend w={w} names={v.names} down={down} />
      <p className="text-xs text-muted-foreground">{down ? `The % left is exact (${tool.maker}'s own number, read through ${tool.name}).` : "The % used is exact (read from Claude)."} Each person&apos;s share is an estimate (~) from their tokens at list prices.</p>
      {!viewOnly && weekly && live && v.account && !v.multi ? <ResetsBlock account={v.account.account} label={accountLabel(v.account)} since={w.start} now={now} tz={tz} bankable={!down} /> : null}
    </div>
  );
}

const past = (n: number) => `${n} past window${n === 1 ? "" : "s"}`;
// shortcut: the plan basis reads "from the <plan> ratio" with the account's plan label (or "plan" when it has none); golden settles the wording.
const basisText = (a: Pick<CapAcc, "basis" | "plan" | "capUsd" | "windows">) => a.basis === "unknown" || a.capUsd === null ? "capacity unknown" : `${usd(a.capUsd)} capacity from ${a.basis === "plan" ? `the ${a.plan ?? "plan"} ratio` : past(a.windows)}`;

/** Several accounts picked: one block per window with the summed spend measured against the biggest known capacity, then each account. */
function CombinedBlock({ c }: { c: Comb }) {
  const ref = c.reference;
  return (
    <div className="min-w-0 flex-1 space-y-2" data-testid="combined-window" data-window={c.name}>
      <span className="text-sm font-medium">{c.label}, all selected accounts</span>
      {c.pct !== null && c.capUsd !== null && ref ? (
        <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
          <span className="text-3xl leading-none font-semibold tracking-tight tabular-nums" data-testid="combined-total">≈ {Math.round(c.pct)}<span className="text-xl font-medium text-muted-foreground">%</span></span>
          <span className="text-xs text-muted-foreground" data-testid="combined-basis">estimate: {usd(c.spendUsd)} spent, measured against {ref.label} ({usd(c.capUsd)} capacity, {ref.basis === "plan" ? "from the plan ratio" : `median of ${past(ref.windows)}`}). Can pass 100%.</span>
        </div>
      ) : <p className="text-sm text-muted-foreground" data-testid="combined-unknown">Capacity unknown, so no combined %{c.reason ? `: ${c.reason}` : "."} Spend so far: {usd(c.spendUsd)}.</p>}
      <ul className="space-y-0.5 text-sm" data-testid="combined-accounts">
        {c.accounts.map((a) => (
          <li key={a.label} className="flex flex-wrap items-baseline gap-x-2" data-testid="combined-account">
            <span className="font-medium">{a.label}</span>
            <span className="tabular-nums">{a.pct === null ? "no reading" : `${Math.round(a.pct)}%`}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{usd(a.spendUsd)} · {basisText(a)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const HOUR = 3_600_000;
type Part = { n: number; inst: Week | null };
type Group = { start: string; resetsAt: string; parts: Part[] };
/** Past weeks grouped by their reset hour, newest first; a week that was reset part-way lists one part per reset (Reset 1, Reset 2...). */
function groupWeeks(weeks: Week[], down: boolean): Group[] {
  if (down) return weeks.map((inst) => ({ start: inst.start, resetsAt: inst.resetsAt, parts: [{ n: 1, inst }] })); // each such window has its own start
  const by = new Map<number, Week[]>();
  for (const k of weeks) { const key = Math.round(Date.parse(k.resetsAt) / HOUR) * HOUR; by.set(key, [...(by.get(key) ?? []), k]); }
  return [...by.entries()].sort((x, y) => y[0] - x[0]).map(([end, list]) => {
    const real = list.sort((x, y) => Date.parse(x.start) - Date.parse(y.start)), weekStart = end - 7 * 86_400_000;
    const gap = Date.parse(real[0].start) - weekStart > HOUR; // the first part has no report: a placeholder
    const parts: Part[] = [...(gap ? [{ n: 1, inst: null }] : []), ...real.map((inst, i) => ({ n: i + (gap ? 2 : 1), inst }))];
    return { start: gap ? new Date(weekStart).toISOString() : real[0].start, resetsAt: real[real.length - 1].resetsAt, parts };
  });
}

function Mark({ k, tz, down }: { k: Week; tz: string; down: boolean }) {
  const early = Date.parse(k.resetsAt) - Date.parse(k.capturedAt) > 0.1 * 7 * 86_400_000;
  return (
    <>
      <span className="font-medium tabular-nums">{Math.round(down ? 100 - k.usedPct : k.usedPct)}% {down ? "left" : "used"}</span>
      {k.usedPct >= 100 || k.peak >= 100 ? <span className="ml-1 rounded bg-red-600/10 px-1 text-xs text-red-600 dark:text-red-500" title="Reached the limit">{down ? "ran out" : "hit 100%"}</span> : null}
      {early ? <span className="ml-1 text-xs text-muted-foreground">(last seen {whenShort(k.capturedAt, tz)})</span> : null}
    </>
  );
}

function History({ weeks, tz, down }: { weeks: Week[]; tz: string; down: boolean }) {
  if (!weeks.length) return <p className="mt-4 border-t pt-3 text-sm text-muted-foreground">No past weeks reported yet.</p>;
  return (
    <div className="mt-4 flex flex-col gap-4 border-t pt-3 text-sm" data-testid="limit-history">
      <div>
        <p className="mb-1 text-xs font-medium text-muted-foreground">Past weeks</p>
        <table className="w-full text-left text-sm">
          <thead className="sr-only"><tr><th>Week</th><th>Reached</th><th>Last reported</th></tr></thead>
          <tbody>
            {groupWeeks(weeks, down).map((g) => {
              const one = g.parts.length === 1 ? g.parts[0].inst : null;
              return (
                <Fragment key={`${g.start}-${g.resetsAt}`}>
                <tr data-testid="past-week-row" className="border-t first:border-t-0">
                  <td className="py-1 pr-2">{dayLong(g.start, tz)} - {dayLong(g.resetsAt, tz)}{one?.early ? <span className="ml-1 text-xs text-muted-foreground" title="The full limit came back before the planned reset">(reset early)</span> : null}</td>
                  {one ? (<>
                    <td className="py-1 pr-2"><Mark k={one} tz={tz} down={down} /></td>
                    <td className="py-1 text-xs text-muted-foreground">reported {whenShort(one.capturedAt, tz)}</td>
                  </>) : <td colSpan={2} />}
                </tr>
                {one ? null : g.parts.map((p) => (
                  <tr key={`${g.resetsAt}-${p.n}`} data-testid="past-week-part">
                    <td className="py-1 pr-2 pl-4 text-muted-foreground">Reset {p.n}</td>
                    {p.inst ? (<>
                      <td className="py-1 pr-2"><Mark k={p.inst} tz={tz} down={down} /></td>
                      <td className="py-1 text-xs text-muted-foreground">reported {whenShort(p.inst.capturedAt, tz)}</td>
                    </>) : <td colSpan={2} className="py-1 text-xs text-muted-foreground">no limit report</td>}
                  </tr>
                ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function LimitsStrip() {
  const { data, tz, loading, filters, range } = useDash();
  const now = useNow();
  const [past, setPast] = useState(false);
  if (!data) return null;
  const v = data as unknown as View;
  // A past window replaces the current one of the same name; the other windows stay as they are now.
  const cur = v.limits ?? [], past0 = v.limitPast ?? {};
  const wins = [...cur.map((w) => past0[w.name] ?? w), ...Object.values(past0).filter((w): w is Win => !!w && !cur.some((c) => c.name === w.name))];
  if (!v.account && !wins.length) return null;
  // Newest account first, Unknown last: the order of the account list, as the old banner.
  const seen = (a: AccountInfo & { lastSeen?: string | null }) => (a.account === "unknown" ? "" : a.lastSeen ?? "");
  const labels = [...(v.multi?.accounts ?? [])].sort((x, y) => (seen(x) < seen(y) ? 1 : seen(x) > seen(y) ? -1 : 0)).map(accountLabel);
  return (
    <>
    {labels.length > 1 ? <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="multi-banner">Showing {labels.length} accounts: {labels.join(", ")}.{v.multi?.combined[0]?.reference ? <> Limit % is measured against <span className="font-medium">{v.multi.combined[0].reference.label}</span> (the largest capacity).</> : " Limit % needs a known capacity."}</p> : null}
    <section aria-labelledby="limits-title" className={`rounded-xl border bg-card p-3 transition-opacity sm:p-4 ${loading ? "opacity-60" : ""}`}>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-base font-semibold"><span id="limits-title">Account limits</span></h2>
        {v.account ? <span className="text-xs text-muted-foreground" data-testid="limits-account"><span className="font-medium text-foreground">{accountTitle(v.account)}</span>{filters.person.length ? " · Person filter highlights" : ""}</span> : null}
        <button type="button" aria-expanded={past} data-testid="past-weeks-link" onClick={() => setPast(!past)} className="ml-auto min-h-11 text-sm underline underline-offset-4 sm:min-h-0">Past weeks and resets</button>
      </div>
      {v.multi?.combined.length ? <div className="mb-5 flex flex-col gap-6 md:flex-row md:gap-8" data-testid="combined-limits">{v.multi.combined.map((c) => <CombinedBlock key={c.name} c={c} />)}</div> : null}
      <div className="flex flex-col gap-6 md:flex-row md:gap-8">
        {shownWindows(wins, !isClaudeAccount(v.account?.account) ? null : v.account as PlanSource, "preset" in range && range.preset === "5h" && (range.shift ?? 0) <= -1).map((w) => <WindowBlock key={w.name} w={w} v={v} now={now} tz={tz} />)}
      </div>
      {past ? <History weeks={v.limitHistory?.weeks ?? []} tz={tz} down={toolOf(v.account?.account).countsDown} /> : null}
    </section>
    </>
  );
}
