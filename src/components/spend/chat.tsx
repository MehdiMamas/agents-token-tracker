"use client";
// The drawer's chat: pages of turns (the API's `next` cursor) in a virtualized list that fetches the next page near the end (v4 ScreenSpendDrawer).
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { Button } from "@/components/ui/button";
import { stamp } from "@/lib/spend-format";

type Item = { role?: string; text?: string };
type Turn = { turn: number; ts: string | null; items: Item[] };
type Page = { turns: Turn[]; next: number | null; total_turns: number };
type State = "idle" | "loading" | "none" | "error" | { turns: Turn[]; next: number | null; total: number; more: "idle" | "busy" | "error" };

export function Chat({ id, pc }: { id: string; pc: string }) {
  const { tz, otherTool } = useDash();
  const [state, set] = useState<State>("idle");
  const url = (after: number) => `/api/session/${encodeURIComponent(id)}/chat?after=${after}&limit=20&pc=${encodeURIComponent(pc)}`;
  const first = () => {
    set("loading");
    fetch(url(-1)).then((r) => (r.status === 404 ? "none" : r.ok ? (r.json() as Promise<Page>).then((p): State => ({ turns: p.turns, next: p.next, total: p.total_turns, more: "idle" })) : "error")).then(set).catch(() => set("error"));
  };
  const more = (after: number) => {
    set((s) => (typeof s === "object" ? { ...s, more: "busy" } : s));
    fetch(url(after)).then((r) => (r.ok ? (r.json() as Promise<Page>) : Promise.reject(new Error("bad")))).then(
      (p) => set((s) => (typeof s === "object" ? { ...s, turns: [...s.turns, ...p.turns], next: p.next, more: "idle" } : s)),
      () => set((s) => (typeof s === "object" ? { ...s, more: "error" } : s)));
  };
  return (
    <section className="space-y-2">
      <h2 className="font-semibold text-sm">Chat</h2>
      {state === "idle" ? <Button variant="outline" size="sm" onClick={first}>Show chat</Button> : state === "loading" ? <p className="text-sm text-muted-foreground">Loading...</p>
        : state === "none" ? <p className="text-sm text-muted-foreground">Chat not uploaded. To turn it on, {otherTool ? "" : "type /share-chats in Claude Code, or "} right-click the token tracker tray icon and tick Upload chats.</p>
        : state === "error" ? <p role="alert" className="text-sm text-muted-foreground">Could not load the chat. <button type="button" className="underline" onClick={first}>Retry</button></p>
        : (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground"><span>{state.total} turns</span><button type="button" className="underline" onClick={() => set("idle")}>Hide chat</button></div>
            <List turns={state.turns} tz={tz} next={state.next} busy={state.more !== "idle"} failed={state.more === "error"} more={more} />
          </div>
        )}
    </section>
  );
}

function List({ turns, tz, next, busy, failed, more }: { turns: Turn[]; tz: string; next: number | null; busy: boolean; failed: boolean; more: (after: number) => void }) {
  const { tool } = useDash();
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: turns.length, getScrollElement: () => ref.current, estimateSize: () => 153, overscan: 4 });
  const items = v.getVirtualItems();
  const last = items.length ? items[items.length - 1].index : -1;
  // Fetch the next page once the rendered window reaches the last few loaded turns.
  useEffect(() => { if (next !== null && !busy && last >= turns.length - 5) more(next); }, [next, busy, last, turns.length, more]);
  return (
    <div ref={ref} className="h-[70vh] overflow-y-auto rounded-lg border p-2" data-testid="chat-scroll">
      <div className="relative w-full" style={{ height: v.getTotalSize() }}>
        {items.map((vi) => {
          const t = turns[vi.index];
          return (
            <div key={t.turn} data-index={vi.index} ref={v.measureElement} className="absolute top-0 left-0 w-full" style={{ transform: `translateY(${vi.start}px)` }}>
              <div className="space-y-1.5 px-1 pb-3">
                {t.ts ? <p className="text-xs text-muted-foreground"><time dateTime={t.ts} title={t.ts} className="whitespace-nowrap">{stamp(t.ts, tz)}</time></p> : null}
                {(Array.isArray(t.items) ? t.items : []).map((o, i) => o.role === "user" || o.role === "assistant" ? (
                  <div key={i} className={`rounded-lg border px-3 py-2 ${o.role === "user" ? "mr-6 ml-0 bg-muted/60" : "mr-0 ml-6 bg-card"}`}>
                    <p className="mb-0.5 font-medium text-muted-foreground text-xs">{o.role === "user" ? "You" : tool.short}</p>
                    <p className="whitespace-pre-wrap break-words text-sm">{o.text}</p>
                  </div>
                ) : <p key={i} className="mx-6 truncate rounded bg-muted px-2 py-0.5 font-mono text-muted-foreground text-xs" title={o.text}>{o.text}</p>)}
              </div>
            </div>
          );
        })}
      </div>
      {failed && next !== null ? <p role="alert" className="pt-2 text-center text-muted-foreground text-xs">Could not load more. <button type="button" className="underline" onClick={() => more(next)}>Retry</button></p> : null}
    </div>
  );
}
