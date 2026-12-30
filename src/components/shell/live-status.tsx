"use client";
import { Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";

const IDLE_MS = 30 * 60_000;
// shortcut: the age label is "just now" under 10 s, else Ns/Nm/Nh, golden masks it.
const ago = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 10 ? "just now" : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`; };

export function LiveStatus() {
  const [paused, setPaused] = useState(false);
  const [idle, setIdle] = useState(false);
  const { data, lastAt, setStopPoll, error } = useDash();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let last = Date.now();
    const id = setInterval(() => { const n = Date.now(); setNow(n); setIdle(n - last >= IDLE_MS); }, 1000);
    const wake = () => { last = Date.now(); setIdle(false); };
    for (const e of ["pointermove", "pointerdown", "keydown"]) window.addEventListener(e, wake);
    return () => { clearInterval(id); for (const e of ["pointermove", "pointerdown", "keydown"]) window.removeEventListener(e, wake); };
  }, []);
  const stopped = paused || idle;
  useEffect(() => { setStopPoll(stopped); }, [stopped, setStopPoll]);
  const text = paused ? "Paused" : idle ? "Paused (idle)" : error ? "Update failed" : !data ? "Loading" : `Updated ${ago(now - (lastAt ?? now))}`;
  const label = paused ? "Resume live updates" : "Pause live updates";
  return (
    <div className="flex items-center sm:gap-1">
      <span role="status" suppressHydrationWarning className="sr-only text-xs whitespace-nowrap text-muted-foreground sm:not-sr-only">{text}</span>
      <button type="button" aria-label={label} title={`${text} · ${label}`} onClick={() => setPaused(!paused)} className="frame-action relative gap-1">
        <i aria-hidden className={`size-1.5 rounded-full ${error ? "bg-crit" : stopped || !data ? "bg-muted-foreground" : "bg-tier-haiku"}`} />
        {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
      </button>
    </div>
  );
}
