"use client";
// Dashboard state the header and the Home body share. Range, measure and window live in the browser (localStorage
// ctt.dashboard.v1), never in the URL; filters reset on every load (v4 SpecUiA2).
import { useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ByChoice, DashboardResponse, Facets, FilterState, Metric, PctWindow, RangeState } from "@/lib/dashboard-types";
import { type Persisted, clearFilters, loadPerson, loadPersisted, normalizePersisted, savePerson, savePersisted } from "@/lib/filters";
import { chooseAccount, normalizeAccountSpec } from "@/lib/accounts-shared";
import { CLAUDE, isClaudeAccount, type Tool, toolOf } from "@/lib/tools";
import { normalizeTz } from "@/lib/tz";

type Dash = {
  range: RangeState; setRange: (r: RangeState) => void;
  /** The range a chart click zoomed away from (null when not zoomed), and the zoom itself. Any other range change drops it. */
  back: RangeState | null; zoomDay: (day: string) => void;
  filters: FilterState; setFilters: (f: FilterState) => void;
  metric: Metric; setMetric: (m: Metric) => void;
  pctWindow: PctWindow; setPctWindow: (w: PctWindow) => void;
  by: ByChoice; setBy: (b: ByChoice) => void;
  facets: Facets | null; tz: string; account: string | null;
  data: DashboardResponse | null; loading: boolean; error: string | null; refetch: () => void;
  /** Time of the last good response, and whether the 5-minute poll is switched off (paused or idle). */
  lastAt: number | null; stopPoll: boolean; setStopPoll: (v: boolean) => void;
  /** The account's own reset times, which the week and 5-hour windows (and their arrows) are anchored to. */
  weekEnd: string | null; fiveEnd: string | null;
  /** The tool of the picked account, and whether it is another one than Claude Code: cards only Claude Code can fill step aside then. */
  tool: Tool; otherTool: boolean;
  /** Claude Code is used too: only then is it worth saying what another tool does not record. */
  hasClaude: boolean;
  /** The npm package on the owner's PC, which has no install page. */
  local: boolean;
  viewOnly: boolean;
};
const Ctx = createContext<Dash | null>(null);
export const useDash = () => {
  const d = useContext(Ctx);
  if (!d) throw new Error("useDash outside DashboardProvider");
  return d;
};

const KEY = "ctt.dashboard.v1";
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); window.addEventListener("storage", f); return () => { listeners.delete(f); window.removeEventListener("storage", f); }; };
const raw = () => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } };
const browserTz = () => normalizeTz(Intl.DateTimeFormat().resolvedOptions().timeZone);

export function DashboardProvider({ remembered, accounts, local = false, viewOnly = false, children }: { remembered: string | null; accounts: { account: string }[]; local?: boolean; viewOnly?: boolean; children: React.ReactNode }) {
  const stored = useSyncExternalStore(subscribe, raw, () => "");
  const p = useMemo<Persisted>(() => { try { return stored ? normalizePersisted(JSON.parse(stored)) : loadPersisted(null); } catch { return loadPersisted(null); } }, [stored]);
  const tz = useSyncExternalStore(() => () => {}, browserTz, () => "UTC");
  // Same choice as the account button: the address, else the cookie, else the newest Claude account.
  const pick = chooseAccount(accounts, normalizeAccountSpec(useSearchParams().get("accounts")) ?? remembered);
  const account = pick.kind === "pick" ? pick.account : null;
  const [other, setOther] = useState<FilterState>(clearFilters);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const patch = useCallback((x: Partial<Persisted>) => { savePersisted({ ...p, ...x }); for (const f of listeners) f(); }, [p]);

  const { metric, pctWindow } = p;
  // The past-week shift lives in memory only: storage drops it, so a reload opens on the current window while ‹ works within the session.
  // The picked limit window of a week (period) belongs to that week, so it goes the same way.
  const [mem, setMem] = useState<{ shift?: number; period?: number }>({});
  const range = useMemo<RangeState>(() => ("preset" in p.range ? { ...p.range, ...mem } : p.range), [p.range, mem]);
  const saveRange = useCallback((r: RangeState) => { setMem("preset" in r ? { ...(r.shift ? { shift: r.shift } : {}), ...(r.period !== undefined ? { period: r.period } : {}) } : {}); patch({ range: r }); }, [patch]);
  // A zoom is temporary. An explicit Day preference would otherwise open a one-bar day.
  const [zoom, setZoom] = useState<{ from: RangeState; by: ByChoice } | null>(null);
  const back = zoom?.from ?? null, by = zoom?.by ?? p.by;
  // The person filter is remembered per account: read from storage on the client only (the server snapshot is empty, so hydration matches), written when it is picked.
  const [picked, setPicked] = useState<{ account: string | null; values: string[] } | null>(null);
  const storedPerson = useSyncExternalStore(() => () => {}, () => JSON.stringify(loadPerson(account)), () => "[]");
  const person = picked && picked.account === account ? picked.values : (JSON.parse(storedPerson) as string[]);
  const filters = useMemo<FilterState>(() => ({ ...other, person }), [other, person]);
  const setFilters = useCallback((f: FilterState) => { setOther(f); setPicked({ account, values: f.person }); savePerson(account, f.person); }, [account]);

  const body = JSON.stringify({ filters, range, by, metric, pctWindow, account, tz });
  const [loaded, setLoaded] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [lastAt, setLastAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [stopPoll, setStopPoll] = useState(false);
  const refetch = useCallback(() => setTick((n) => n + 1), []);
  // Live poll: every 5 minutes unless paused or idle. It never sets `loading`, so the page does not dim.
  // Back from a pause or idle: the data may be hours old, so fetch at once instead of waiting for the next tick (golden:resume).
  const wasStopped = useRef(false);
  useEffect(() => {
    if (stopPoll) { wasStopped.current = true; return; }
    if (wasStopped.current) { wasStopped.current = false; refetch(); }
    const id = setInterval(refetch, 5 * 60_000); return () => clearInterval(id);
  }, [stopPoll, refetch]);
  // The first commit still carries the server's tz and default range; the real ones arrive in the next render. Fetching then would be aborted at once.
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  useEffect(() => {
    if (!hydrated) return;
    const ac = new AbortController();
    fetch("/api/dashboard", { method: "POST", signal: ac.signal, headers: { "content-type": "application/json" }, body })
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${r.status}`))))
      .then((d: DashboardResponse | { unchanged: true } | null) => { setError(null); setLastAt(Date.now()); if (d && "facets" in d) { setFacets(d.facets); setData(d); } })
      .catch((e: unknown) => { if (!ac.signal.aborted) setError(e instanceof Error ? e.message : "Network error"); })
      .finally(() => { if (!ac.signal.aborted) setLoaded(body); });
    return () => ac.abort();
  }, [body, tick, hydrated]);
  const loading = loaded !== body;
  const hasClaude = accounts.some((a) => isClaudeAccount(a.account));

  const reset = (name: string) => (Array.isArray(data?.limits) ? (data.limits as { name: string; resetsAt?: string | null }[]).find((w) => w.name === name)?.resetsAt ?? null : null);
  const weekEnd = reset("seven_day"), fiveEnd = reset("five_hour");
  const value = useMemo<Dash>(() => ({
    range, setRange: (r) => { setZoom(null); saveRange(r); }, back, zoomDay: (day) => { setZoom({ from: range, by: "hour" }); saveRange({ from: day, to: day }); }, filters, setFilters, metric, setMetric: (m) => patch({ metric: m }),
    pctWindow, setPctWindow: (w) => patch({ pctWindow: w }), by, setBy: (b) => zoom ? setZoom({ ...zoom, by: b }) : patch({ by: b }), facets, tz, account, data, loading, error, refetch, lastAt, stopPoll, setStopPoll, weekEnd, fiveEnd, local, viewOnly, tool: toolOf(account), otherTool: toolOf(account) !== CLAUDE, hasClaude,
  }), [range, back, zoom, filters, setFilters, metric, pctWindow, by, facets, tz, account, data, loading, error, refetch, lastAt, stopPoll, weekEnd, fiveEnd, local, viewOnly, hasClaude, patch, saveRange]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
