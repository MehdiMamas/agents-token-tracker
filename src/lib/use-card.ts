"use client";
// Fetch one Spend card's data for the current range and account; null while loading or when the card fails (the card then hides or says so).
import { useEffect, useState } from "react";
import type { DashboardResponse } from "@/lib/dashboard-types";

export function useCard<T>(path: string, d: DashboardResponse | null, account: string | null, tz: string, withRange = true, pc?: string): { data: T | null; failed: boolean; reload: () => void } {
  const [state, set] = useState<{ key: string; data: T | null; failed: boolean }>({ key: "", data: null, failed: false });
  const [n, setN] = useState(0);
  const q = new URLSearchParams(withRange && d ? { from: d.range.from, to: d.range.to } : {});
  if (account) q.set("account", account);
  if (withRange) q.set("tz", tz);
  if (pc != null) q.set("pc", pc);
  const key = `${d ? "" : "wait:"}${path}?${q}#${n}`;
  useEffect(() => {
    if (!d) return;
    const ac = new AbortController();
    fetch(`/api/${path}?${q}`, { signal: ac.signal }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: T) => set({ key, data, failed: false })).catch(() => { if (!ac.signal.aborted) set({ key, data: null, failed: true }); });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key already carries every input
  }, [key]);
  return { data: state.key === key ? state.data : null, failed: state.key === key && state.failed, reload: () => setN((x) => x + 1) };
}
