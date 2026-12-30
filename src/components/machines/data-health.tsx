"use client";
// Data health card: uploads, PR scan coverage, prices, what is not collected, and the plan form (v4 GenUiC7).
import { CircleCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { useQuality } from "@/components/quality/cards";
import { PlanForm, type PlanInfo as Info, type PlanValue as Value, type StoredPlan as Stored } from "@/components/dashboard/plan-form";
import { PLAN_LABEL, planDefaults, singleAccount } from "@/lib/account-plan";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { agoText, machineState } from "@/lib/machines-view";
import { Head, Loading, PanelError, SHELL } from "./machines-card";

const SIGNALS = [
  ["Tool errors and failed commands", "Shows where sessions waste tokens on failing calls.", "collected, shown in the session drawer"],
  ["Interrupts and rejected tool calls", "Shows where you stop Claude, a sign the work went the wrong way.", "collected, shown in the session drawer"],
  ["Context overhead at session start", "Tokens spent before the first prompt (instructions, tools, memory).", "collected, shown on the Efficiency page"],
  ["Plan and monthly price", "Turns $ into value used vs paid.", "collected through the form above once set"],
  ["Wall time vs active time", "Separates time Claude worked from time spent waiting.", "collected, shown in the session drawer"],
  ["Time to merge and review comments", "Shows how long PRs wait and how much review they need.", "collected, shown on the Quality page"],
] as const;

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return <div className="min-w-0"><p className="text-sm text-muted-foreground">{label}</p><p className="text-xl font-semibold tabular-nums">{value}</p><p className="text-xs text-muted-foreground">{sub}</p></div>;
}

export function DataHealth({ d, now }: { d: DashboardResponse; now: number }) {
  const { account, data, tool, viewOnly } = useDash();
  const q = useQuality(data);
  const one = singleAccount(account);
  const [infos, setInfos] = useState<Info[] | null>(null);
  const [plan, setPlan] = useState<{ plan: Stored; value: Value } | null | "none">(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    fetch("/api/accounts").then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status)))).then((j: { accounts: Info[] }) => setInfos(j.accounts)).catch(() => setFailed(true));
    if (one) fetch(`/api/account-plan?account=${encodeURIComponent(one)}`).then((r) => (r.ok ? r.json() : "none" as const)).then(setPlan).catch(() => setPlan("none"));
  }, [one]);
  useEffect(() => { load(); }, [load]);
  const live = d.pcs.filter((p) => machineState(p.last_upload_at, now) === "live").length;
  const newest = Math.max(0, ...d.pcs.map((p) => Date.parse(p.last_upload_at ?? "") || 0));
  const cov = q.data?.coverage;
  const planned = cov?.planned ?? 0;
  const info = infos?.find((a) => a.account === one);
  const pv = plan && plan !== "none" ? plan : null;
  const stored = pv ? pv.plan : null;
  const planName = !one ? "pick one account" : PLAN_LABEL[stored?.plan ?? planDefaults(info?.plan, info?.organization, tool).plan];
  if (failed) return <section aria-label="Data health" className={SHELL}><Head title="Data health" /><PanelError what="the data health" onRetry={() => { setFailed(false); load(); }} /></section>;
  if (!infos) return <section aria-label="Data health" className={SHELL}><Head title="Data health" /><Loading rows={2} /></section>;
  return (
    <section aria-label="Data health" className={SHELL}>
      <Head title="Data health" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Uploads" value={d.pcs.length ? `${live} of ${d.pcs.length} live` : "None yet"}
          sub={d.pcs.length ? `Newest upload ${agoText(new Date(newest).toISOString(), now)}${live < d.pcs.length ? `; ${d.pcs.length - live} not reporting` : ""}` : "No machine has uploaded"} />
        <div className="min-w-0">
          {q.failed ? <PanelError what="the PR scan coverage" onRetry={q.reload} /> : !q.data ? <Loading rows={1} /> : (
            <Stat label="PR scan coverage" value={cov && planned ? `${Math.round((cov.ok.length / planned) * 100)}%` : "Not collected yet"}
              sub={cov ? `${cov.ok.length} of ${planned} repos scanned${cov.partial ? " (partial)" : ""}; ${agoText(cov.scanned_at, now)}` : "No PR scan has recorded it yet"} />
          )}
        </div>
        <Stat label="Prices used" value="List prices" sub={`Plan: ${planName}${one && !stored ? ", not saved yet" : ""}`} />
      </div>
      {cov?.partial ? <p className="text-sm text-amber-600 dark:text-amber-500">The last scan was partial{cov.failed.length ? `; failed: ${cov.failed.map((f) => f.repo).join(", ")}` : ""}.</p> : null}
      <p className="text-sm text-muted-foreground">Not collected: prompt text and file contents stay on the machine. Chats are sent only when chat sharing is on.</p>
      <details className="rounded-lg border px-3 py-2 text-sm">
        <summary className="cursor-pointer py-1 font-medium">What else is not collected yet</summary>
        <ul className="mt-2 divide-y">{SIGNALS.map(([name, why, status]) => (
          <li key={name} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
            <div className="min-w-0"><p className="font-medium">{name}</p><p className="text-xs text-muted-foreground">{why.replace("Claude", tool.short)}</p></div>
            <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><CircleCheck className="size-3.5" aria-hidden />{status}</p>
          </li>))}</ul>
      </details>
      {!viewOnly && plan !== "none" && (pv || !one) ? (
        <details className="rounded-lg border px-3 py-2 text-sm">
          <summary className="cursor-pointer py-1 font-medium">Plan and price</summary>
          <div className="mt-2">
            {one ? <PlanForm key={one} account={one} info={info} stored={stored} value={pv ? pv.value : null} reload={load} />
              : <p className="text-sm text-muted-foreground">A plan belongs to one account: pick a single account to set it.</p>}
          </div>
        </details>
      ) : null}
    </section>
  );
}
