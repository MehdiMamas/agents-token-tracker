"use client";
// The session drawer: one session's cost, tokens, models, categories and (when uploaded) its chat (v4 ScreenSpendDrawer).
import { Copy, Monitor, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { useDash } from "@/components/dashboard/state";
import { TierBar, TierLegend } from "@/components/dashboard/shared";
import { Button } from "@/components/ui/button";
import { compact, int, usd } from "@/lib/format";
import { duration, stamp, stampLong } from "@/lib/spend-format";
import { useCard } from "@/lib/use-card";
import { Chat } from "./chat";
import { modelColor, modelKey, modelName } from "@/lib/model-names";

type Key = { key: string | null; cost: number; tokens: number; messages: number };
type TokenCounts = {
  tokens?: number | null;
  input?: number | null; cache_read?: number | null; cache_write?: number | null;
  output?: number | null; thinking?: number | null;
};
type Session = TokenCounts & {
  session_id: string; pc: string; person: string; project: string; branch: string | null; kind: string | null; category: string | null; first_prompt: string | null;
  started: string | null; last_active: string | null; cost: number; messages: number;
  web_search: number; web_fetch: number; byModel: Key[]; byCategory: Key[]; byWake: Key[]; series: { t: string; cost: number }[];
};
const CAT: Record<string, string> = { planning: "Replies (no tools)" };
const WAKE: Record<string, string> = { user: "You" };
const cum = (r: { t: string; cost: number }[]) => { let c = 0; return r.map((p) => ({ t: p.t, cost: (c += p.cost) })); };
const ends = (r: { t: string }[]) => (r.length ? [r[0].t, r[r.length - 1].t] : []);
const yTicks = (max: number) => { const st = Math.max(0.05, Math.ceil((max / 4) * 20) / 20); return [0, 1, 2, 3, 4].map((i) => +(i * st).toFixed(2)); };
const share = (v: number, t: number) => `${t > 0 ? Math.round((v / t) * 100) : 0}%`;

/** Input is already net of cache reads. Reasoning is included in output. */
export function TokenKinds({ counts: s }: { counts: TokenCounts }) {
  const parts = [["Fresh input", s.input], ["Cache reads", s.cache_read], ["Cache writes", s.cache_write], ["Output", s.output]] as const;
  const count = (v?: number | null) => v == null ? "unknown" : int(v);
  const percent = (v?: number | null) => {
    if (v == null || !s.tokens) return null;
    return v > 0 && v / s.tokens < 0.005 ? "<1%" : share(v, s.tokens);
  };
  return (
    <ul className="space-y-1 text-sm tabular-nums" aria-label="By kind of token" data-testid="token-kinds">
      {parts.map(([label, value]) => (
        <li key={label}>
          <div className="flex items-baseline gap-2">
            <span className="flex-1 text-muted-foreground">{label}</span>
            <span className="wrap-anywhere">{count(value)}</span>
            <span className="w-9 shrink-0 text-right text-xs text-muted-foreground">
              {percent(value)}
            </span>
          </div>
          {label === "Output" && s.thinking !== 0 && (
            <div className="flex justify-between gap-2 pl-3 pr-11 text-xs text-muted-foreground">
              <span>of which reasoning</span><span className="wrap-anywhere">{count(s.thinking)}</span>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function Rows({ title, rows, total, label, note, testid, tiered }: { tiered?: boolean; title: string; rows: Key[]; total: number; label: (k: Key) => string; note?: string; testid?: string }) {
  if (!rows.length) return null;
  return (
    <section className="space-y-1" data-testid={testid}>
      <h2 className="font-semibold text-sm">{title}</h2>
      <ul className="flex flex-col gap-1.5">
        {rows.map((r) => (
          <li key={r.key ?? "none"}><div className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 text-left">
            <span className="flex min-w-0 items-center gap-2 text-sm">{tiered ? <i aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: modelColor(modelKey(r.key)) }} /> : null}<span className="truncate" title={label(r)}>{label(r)}</span></span>
            <span className="text-sm tabular-nums">{usd(r.cost)}</span>
            <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">{share(r.cost, total)}</span>
            <span className="col-span-3 h-1.5 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full" style={{ width: `${(100 * r.cost) / Math.max(...rows.map((x) => x.cost), 1e-9)}%`, background: tiered ? modelColor(modelKey(r.key)) : "var(--bar)" }} /></span>
          </div></li>
        ))}
      </ul>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </section>
  );
}

export function SessionDrawer({ id, pc, onClose }: { id: string | null; pc?: string; onClose: () => void }) {
  const { tz, data, account, viewOnly } = useDash();
  const c = useCard<Session>(id ? `session/${encodeURIComponent(id)}` : "session/none", id ? data : null, account, tz, false, pc);
  const s = c.data;
  const [more, setMore] = useState(false);
  const names = data?.names ?? {};
  return (
    <Dialog.Root open={!!id} onOpenChange={(o) => { if (!o) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        <Dialog.Content data-side="right" className="fixed inset-y-0 right-0 z-50 flex h-full w-3/4 flex-col gap-4 overflow-y-auto border-l bg-popover bg-clip-padding text-popover-foreground text-sm shadow-lg sm:max-w-sm">
          <div className="flex flex-col gap-0.5 p-4">
            <Dialog.Title className="font-heading font-medium text-base text-foreground">{s?.project ?? "Session"}</Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-sm">{s ? `Session ${s.session_id} on ${s.pc}` : c.failed ? "Could not load this session." : "Loading..."}</Dialog.Description>
          </div>
          {s ? (
            <div className="space-y-6 px-4 pb-8">
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs" title={s.session_id}>{s.session_id}</code>
                <button type="button" className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs hover:bg-muted" onClick={() => void navigator.clipboard?.writeText(s.session_id)}><Copy className="size-3.5" aria-hidden />Copy</button>
              </div>
              {s.first_prompt ? (
                <div className="rounded-lg border bg-muted/50 px-3 py-2" data-testid="first-prompt">
                  <p className="mb-0.5 font-medium text-muted-foreground text-xs">First prompt</p>
                  <p className={`whitespace-pre-wrap break-words text-sm${more ? "" : " line-clamp-6"}`}>{s.first_prompt}</p>
                  <button type="button" className="mt-1 text-muted-foreground text-xs underline" onClick={() => setMore(!more)}>{more ? "Show less" : "Show more"}</button>
                </div>
              ) : null}
              <div><p className="font-semibold text-3xl tabular-nums tracking-tight">{usd(s.cost)}</p><p className="text-muted-foreground text-sm tabular-nums">{s.tokens == null ? "unknown" : compact(s.tokens)} tokens in {int(s.messages)} messages</p></div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                {([
                  ["Project", <>{s.project}{s.branch ? <span className="text-muted-foreground"> on {s.branch}</span> : null}</>],
                  ["Source", <span key="s" className="inline-flex min-w-0 items-center gap-1" title={`Computer ${s.pc}`}><Monitor className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{s.pc}</span></span>],
                  ["Person", names[s.person] ?? s.person],
                  ["Agent", `${s.kind ?? "main"}${s.category ? ` (${s.category})` : ""}`],
                  ["Started", s.started ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: tz }).format(new Date(s.started)) : "-"],
                  ["Last activity", s.last_active ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: tz }).format(new Date(s.last_active)) : "-"],
                  ["Duration", duration(s.started, s.last_active)],
                  ["Web calls", `${s.web_search} searches, ${s.web_fetch} fetches`],
                ] as [string, React.ReactNode][]).map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>)}
              </dl>
              <section className="space-y-2">
                <h2 className="font-semibold text-sm">Tokens</h2>
                {(() => { const by: Record<string, number> = {}; for (const m of s.byModel) { const k = modelKey(m.key); by[k] = (by[k] ?? 0) + m.tokens; } return <><TierBar by={by} fmt={compact} thick /><TierLegend by={by} fmt={compact} /></>; })()}
                <TokenKinds counts={s} />
              </section>
              <section className="space-y-2">
                <h2 className="font-semibold text-sm">Cost over time</h2>
                <div className="flex h-36 justify-center text-xs" style={{ ["--color-total" as string]: "var(--foreground)" }}>
                  <ResponsiveContainer width="100%" height={144}>
                    <AreaChart data={cum(s.series)} margin={{ top: 8, right: 24, bottom: 0, left: 0 }}>
                      <CartesianGrid vertical={false} stroke="var(--grid)" />
                      <XAxis dataKey="t" tickLine={false} axisLine={false} ticks={ends(s.series)} tickFormatter={(t: string) => stampLong(t, tz)} tick={{ fill: "var(--muted-foreground)" }} interval={0} />
                      <YAxis width={44} ticks={yTicks(s.cost)} interval={0} domain={[0, yTicks(s.cost)[4]]} tickLine={false} axisLine={false} tickFormatter={usd} tick={{ fill: "var(--muted-foreground)" }} />
                      <Area type="stepAfter" dataKey="cost" stroke="var(--color-total)" strokeWidth={2} fill="var(--color-total)" fillOpacity={0.08} dot={false} isAnimationActive={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </section>
              <Rows tiered title="Cost by model" rows={s.byModel} total={s.cost} label={(k) => modelName(modelKey(k.key))} />
              <Rows title="What started each turn" rows={s.byWake} total={s.cost} label={(k) => `${WAKE[k.key ?? ""] ?? k.key} · ${k.messages} messages`} note="Percent is the share of this session's cost." testid="wake-sources" />
              <Rows title="Cost by category" rows={s.byCategory} total={s.cost} label={(k) => CAT[k.key ?? ""] ?? k.key ?? "none"} />
              {!viewOnly && <Chat key={JSON.stringify([s.pc, s.session_id])} id={s.session_id} pc={s.pc} />}
            </div>
          ) : null}
          <Dialog.Close className="absolute top-3 right-3 inline-flex size-7 items-center justify-center rounded-md hover:bg-muted" aria-label="Close"><X className="size-4" /><span className="sr-only">Close</span></Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
