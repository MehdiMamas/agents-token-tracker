"use client";
import { Check, X } from "lucide-react";
import { Checkbox, Dialog } from "radix-ui";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDash } from "@/components/dashboard/state";
import { Button, buttonClass } from "@/components/ui/button";
import { BANK_MAX } from "@/lib/limit-math";
import { whenShort } from "@/lib/limit-view";

type Reset = { at: string; source: string; marked: boolean; tookBank: boolean; removable: boolean };
type Toast = { text: string; undoAt?: string; undoTook?: boolean };

const OVERLAY = "fixed inset-0 z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0";
const CONTENT = "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95";
const FOOT = "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end";
const BTN = "min-h-11 sm:min-h-9 h-8 px-2.5";
const SHEET = "fixed inset-x-0 bottom-0 z-50 flex flex-col gap-4 rounded-t-2xl border-t bg-popover bg-clip-padding p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-sm text-popover-foreground shadow-lg outline-none duration-200 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-10 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-bottom-10";
const PHONE = "(max-width: 639px)";
/** Below the sm breakpoint the mark dialog is a bottom sheet, as the old app. */
const usePhone = () => useSyncExternalStore((f) => { const m = matchMedia(PHONE); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, () => matchMedia(PHONE).matches, () => false);
const left = (n: number) => `${n} ${n === 1 ? "reset" : "resets"} left`;

function Modal({ open, onClose, title, desc, srOnly, sheet, children }: { open: boolean; onClose: () => void; title: string; desc: string; srOnly?: boolean; sheet?: boolean; children: React.ReactNode }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={OVERLAY} />
        <Dialog.Content className={sheet ? SHEET : CONTENT} aria-describedby="reset-dialog-desc">
          {sheet ? <div className="mx-auto h-1 w-10 rounded-full bg-muted-foreground/40" /> : null}
          <div className={`flex flex-col ${sheet ? "gap-0.5" : "gap-2"}`}>
            <Dialog.Title className={`font-heading text-base font-medium ${sheet ? "text-foreground" : "leading-none"}`}>{title}</Dialog.Title>
            <Dialog.Description id="reset-dialog-desc" className={`text-sm text-muted-foreground ${srOnly ? "sr-only" : ""}`}>{desc}</Dialog.Description>
          </div>
          {children}
          {sheet ? null : <Dialog.Close className={buttonClass("ghost", "sm", "absolute top-2 right-2 size-7 px-0")}><X /><span className="sr-only">Close</span></Dialog.Close>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Resets left to claim, the early or manual resets of this week (Remove), and "Missed one? Mark a reset". Reads and writes /api/limit-reset. */
export function ResetsBlock({ account, label, since, now, tz, bankable = true }: { account: string; label: string; since: string | null; now: number; tz: string; bankable?: boolean }) {
  const { refetch } = useDash();
  const phone = usePhone();
  const [bank, setBank] = useState<number | null>(null);
  const [resets, setResets] = useState<Reset[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [mark, setMark] = useState<{ at: number; use: boolean } | null>(null);
  const [drop, setDrop] = useState<Reset | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const url = `/api/limit-reset?account=${account}`;

  const load = useCallback((signal?: AbortSignal) =>
    fetch(`/api/limit-windows?account=${account}`, { signal, cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d: { banked?: number; resets?: Reset[] } | null) => {
      if (typeof d?.banked === "number") setBank(d.banked);
      if (d?.resets) setResets(d.resets);
    }).catch(() => {}), [account]);
  useEffect(() => { const ac = new AbortController(); load(ac.signal); return () => ac.abort(); }, [load]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const say = (t: Toast) => { setToast(t); clearTimeout(timer.current); timer.current = setTimeout(() => setToast(null), 10_000); };
  /** Runs one write; a failure becomes the red line under the button, a success refreshes the block and the dashboard. */
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await f(); await load(); refetch(); } catch (e) { setError(e instanceof Error ? e.message : "Could not save"); } finally { setBusy(false); }
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(typeof j?.error === "string" ? j.error : "Could not save");
    return j as { available?: number };
  };

  /** The server takes one from the bank when it can; "use" off puts the count back. */
  const doMark = (use: boolean, at?: string) => run(async () => {
    const before = bank ?? 0;
    const j = await call("POST", url, at ? { at } : {});
    let after = typeof j.available === "number" ? j.available : before;
    if (!use && after < before) after = (await call("PUT", url, { available: before })).available ?? before;
    setBank(after);
    say({ text: bankable ? `Reset marked just now · ${left(after)}` : "Reset marked just now" });
  });
  const doRemove = (r: Reset) => run(async () => {
    await call("DELETE", `${url}&at=${encodeURIComponent(r.at)}`);
    say({ text: r.tookBank ? "Reset removed · gave the reset back" : "Reset removed", undoAt: r.at, undoTook: r.tookBank });
  });
  const undo = (t: Toast) => { setToast(null); run(async () => {
    const before = bank ?? 0;
    const j = await call("POST", url, { at: t.undoAt });
    // A reset that had not taken from the bank must not take now.
    if (!t.undoTook && typeof j.available === "number" && j.available < before) await call("PUT", url, { available: before });
  }); };
  const put = (next: number) => {
    const prev = bank;
    setBank(next); setError(null);
    call("PUT", url, { available: next, account }).catch(() => setBank(prev));
  };

  const v = bank ?? 0;
  const rows = resets.filter((r) => r.removable && (!since || r.at >= since));
  return (
    <div className="space-y-2" data-testid="resets-block">
      {rows.map((r) => (
        <div key={r.at} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm" data-testid="reset-row">
          <p className="min-w-0">
            <span className="font-medium">Reset detected {whenShort(r.at, tz)}</span>{" "}
            <span className="text-muted-foreground">· {r.marked || r.source === "manual" ? "marked by you" : "found automatically"}{r.tookBank ? " · took 1 from resets left" : ""}</span>
          </p>
          <Button variant="outline" size="sm" className="min-h-11 px-2.5 sm:min-h-9" disabled={busy} onClick={() => setDrop(r)}>Remove</Button>
        </div>
      ))}
      {bankable ? <div className="flex items-center justify-between gap-2 border-t border-dashed pt-2 text-sm">
        <span>Resets left to claim</span>
        <span className="flex items-center gap-1">
          <Button variant="outline" aria-label="One fewer reset left" disabled={bank === null || v <= 0} onClick={() => put(v - 1)} className="size-11 sm:size-9">−</Button>
          <strong className="w-6 text-center tabular-nums" data-testid="resets-left">{v}</strong>
          <Button variant="outline" aria-label="One more reset left" disabled={bank === null || v >= BANK_MAX} onClick={() => put(v + 1)} className="size-11 sm:size-9">+</Button>
        </span>
      </div> : null}
      <button type="button" disabled={busy} onClick={() => setMark({ at: now, use: v > 0 })} className="inline-flex h-auto min-h-11 w-full items-center justify-start gap-1.5 rounded-lg font-medium border border-transparent px-0 text-left text-sm text-primary underline-offset-4 hover:underline sm:min-h-0 sm:w-auto">Missed one? Mark a reset</button>
      {error ? <p className="text-sm text-red-700 dark:text-red-400" role="alert">{error}</p> : null}

      <Modal open={!!mark} onClose={() => setMark(null)} title="Mark a reset now?" desc="Close the open weekly window now" srOnly sheet={phone}>
        {mark ? (<>
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">The open weekly window closes now ({whenShort(new Date(mark.at).toISOString(), tz)}) and a new one starts at {bankable ? "0%" : "100% left"}. Resets are found automatically; use this only when one was missed.</p>
            {bankable ? <label className="flex min-h-11 items-center gap-2">
              <Checkbox.Root checked={mark.use && v > 0} disabled={v <= 0} onCheckedChange={(c) => setMark({ ...mark, use: c === true })} aria-label="Use one of my resets left"
                className="peer relative flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input outline-none transition-colors after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground dark:bg-input/30">
                <Checkbox.Indicator className="grid place-content-center text-current [&>svg]:size-3.5"><Check /></Checkbox.Indicator>
              </Checkbox.Root>
              <span>Use one of my resets left ({v} → {mark.use && v > 0 ? v - 1 : v})</span>
            </label> : null}
            <p className="text-xs text-muted-foreground">Account: {label}. Costs before and after the reset are kept apart in the chart.</p>
          </div>
          <div className={phone ? "mt-auto flex flex-col gap-2" : FOOT}>
            <Button variant="outline" className={BTN} onClick={() => setMark(null)}>Cancel</Button>
            <Button className={BTN} onClick={() => { const u = mark.use && v > 0; setMark(null); doMark(u); }}>Yes, mark the reset</Button>
          </div>
        </>) : null}
      </Modal>

      <Modal open={!!drop} onClose={() => setDrop(null)} title="Remove this reset?" desc={drop ? `${whenShort(drop.at, tz)}. ${drop.tookBank ? "It gives the reset back to your resets left." : "Resets left stays as it is."} You can undo it right after.` : ""}>
        {drop ? (<>
          <div className={FOOT}>
            <Button variant="outline" className={BTN} onClick={() => setDrop(null)}>Cancel</Button>
            <Button className={BTN} onClick={() => { const r = drop; setDrop(null); doRemove(r); }}>Yes, remove it</Button>
          </div>
        </>) : null}
      </Modal>

      {toast ? (
        <div role="status" className="fixed inset-x-4 bottom-20 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-lg border bg-popover px-4 py-3 text-sm shadow-lg">
          <span>{toast.text}</span>
          {toast.undoAt ? <Button variant="outline" size="sm" className="min-h-11 px-2.5 sm:min-h-9" onClick={() => undo(toast)}>Undo</Button> : null}
        </div>) : null}
    </div>
  );
}
