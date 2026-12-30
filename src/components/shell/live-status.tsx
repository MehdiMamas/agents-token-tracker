"use client";
import { Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { useDash } from "@/components/dashboard/state";
import { Button } from "@/components/ui/button";

const IDLE_MS = 30 * 60_000;
// shortcut: the age label is "just now" under 10 s, else Ns/Nm/Nh, golden masks it.
const ago = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 10 ? "just now" : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`; };

export function LiveStatus() {
  const [paused, setPaused] = useState(false);
  const [idle, setIdle] = useState(false);
  const { data, lastAt, setStopPoll } = useDash();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let last = Date.now();
    const id = setInterval(() => { const n = Date.now(); setNow(n); setIdle(n - last >= IDLE_MS); }, 1000);
    const wake = () => { last = Date.now(); setIdle(false); };
    for (const e of ["mousemove", "keydown"]) window.addEventListener(e, wake);
    return () => { clearInterval(id); for (const e of ["mousemove", "keydown"]) window.removeEventListener(e, wake); };
  }, []);
  const stopped = paused || idle;
  useEffect(() => { setStopPoll(stopped); }, [stopped, setStopPoll]);
  const text = paused ? "Paused" : idle ? "Paused (idle)" : !data ? "Loading" : `Updated ${ago(now - (lastAt ?? now))}`;
  const label = paused ? "Resume live updates" : "Pause live updates";
  return (
    <div role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground" title={idle && !paused ? "Live updates stop after 30 minutes without activity; move the mouse or press a key to resume" : undefined}>
        <i aria-hidden className={`size-2 rounded-full ${stopped ? "bg-muted-foreground/50" : "bg-tier-haiku"}`} />
        <span suppressHydrationWarning className="hidden whitespace-nowrap sm:inline">{text}</span>
      <Button variant="ghost" size="sm" aria-label={label} title={label} onClick={() => setPaused(!paused)} className="min-h-11 sm:min-h-8">
        {paused ? <Play /> : <Pause />}
        <span className="hidden sm:inline">{paused ? "Resume" : "Pause"}</span>
      </Button>
    </div>
  );
}
