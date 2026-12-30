"use client";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { usd } from "@/lib/format";
import { type Delta, type DeltaKey, deltaText } from "@/lib/limit-view";

type Card = { deltas: Record<string, Delta>; compare_label: string };
const ITEMS: { key: DeltaKey; label: string; hint: string; value: (d: Delta) => string }[] = [
  { key: "cost_per_good", label: "Cost per good PR", hint: "All spend of this account type on the PRs merged in this period, divided by those merged without a revert or quick fix. Lower is better.", value: (d) => usd(d.cur ?? 0) },
  { key: "first_try_ci", label: "First-try CI pass", hint: "Merged PRs whose first pushed commit passed every check that finished (cancelled and skipped runs ignored). Higher is better.", value: (d) => (d.cur === null ? "–" : `${Math.round(d.cur * 100)}%`) },
  { key: "rework", label: "Rework rate", hint: "Merged PRs that were reverted or needed a follow-up fix within 7 days. Recent PRs can still rise. Lower is better.", value: (d) => (d.cur === null ? "–" : `${Math.round(d.cur * 100)}%`) },
  { key: "corrections", label: "Corrections per session", hint: "Prompts where you pushed back (no, wrong, revert, why did you...) per session. Lower is better.", value: (d) => (d.cur === null ? "–" : d.cur.toFixed(2)) },
];
// "better" is green-600 (dark green-500), read from the old app on a seed with better deltas (golden seed PRs); worse red, same muted.
const TONE = { better: "text-green-600 dark:text-green-500", worse: "text-red-600 dark:text-red-500", same: "text-muted-foreground" } as const;

// On Home each number links to the Quality tab; on the tab itself it is a plain block.
const Tile = ({ linked, title, children }: { linked: boolean; title: string; children: React.ReactNode }) =>
  linked ? <Link href="/quality" title={title} className="rounded-md hover:bg-muted/60 focus-visible:outline-2">{children}</Link> : <div title={title}>{children}</div>;

export function Scorecard({ linked = true }: { linked?: boolean }) {
  const { account, tz, otherTool } = useDash();
  const [card, setCard] = useState<Card | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    const q = new URLSearchParams({ tz }); if (account) q.set("account", account);
    fetch(`/api/quality?${q}`, { signal: ac.signal }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.deltas) setCard({ deltas: { ...d.deltas, corrections: d.corrections }, compare_label: d.compare_label ?? "last week" }); }).catch(() => {});
    return () => ac.abort();
  }, [account, tz]);
  if (!card) return null;
  return (
    <section aria-label="This week vs last" data-testid="scorecard" className="min-w-0 rounded-xl border bg-card p-4 sm:p-5">
      <h2 className="mb-3 text-base font-semibold">This week vs last</h2>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {ITEMS.map((it) => {
          const d = card.deltas[it.key];
          const tone = d?.tone ?? "same", Icon = (d?.change ?? 0) > 0 && tone !== "same" ? ArrowUpRight : (d?.change ?? 0) < 0 && tone !== "same" ? ArrowDownRight : Minus;
          return (
            <Tile key={it.key} linked={linked} title={it.hint}>
              <p className="text-xs text-muted-foreground">{it.label}</p>
              <p className="text-xl font-semibold tabular-nums">{d && !(otherTool && d.cur === null) ? it.value(d) : "–"}</p>
              <span data-tone={tone} className={`inline-flex items-center gap-1 text-xs ${TONE[tone]}`}>
                <Icon className="size-3.5" aria-hidden /><span className="tabular-nums">{d ? deltaText(it.key, d, card.compare_label, usd) : ""}</span>
              </span>
            </Tile>
          );
        })}
      </div>
    </section>
  );
}
