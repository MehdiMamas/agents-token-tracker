"use client";
import { useEffect, useState } from "react";

type Answer<T> = { key: string; data?: T; failed?: true };

// Only a transient error can keep the last answer for this exact request.
export function failedReport<T>(previous: Answer<T> | undefined, key: string, status?: number): Answer<T> {
  const temporary = status === undefined || status === 429 || status >= 500;
  const data = temporary && previous?.key === key ? previous.data : undefined;
  return { key, data, failed: true };
}

// A stale card is usable immediately. Give its background refresh one chance to finish.
// The same abort signal covers the delay, the second fetch and both JSON reads.
export async function readReport<T>(
  path: string, body: string | undefined, signal: AbortSignal,
  receive: (data: T, followUp: boolean) => void, fail: (error: unknown, status?: number) => void,
) {
  const request = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body } : {};
  async function read(followUp: boolean) {
    if (signal.aborted) return;
    try {
      const r = await fetch(path, { ...request, signal });
      if (!r.ok) {
        const error = (await r.json().catch(() => null)) as { error?: string } | null;
        if (!signal.aborted) fail(new Error(error?.error ?? `HTTP ${r.status}`), r.status);
        return;
      }
      const data: T = await r.json();
      if (signal.aborted) return;
      receive(data, followUp);
      if (!followUp && r.headers.get("x-card-stale") === "1" && !signal.aborted) {
        const timer = setTimeout(() => void read(true), 3_000);
        signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      }
    } catch (e) {
      if (!signal.aborted) fail(e);
    }
  }
  await read(false);
}

// Refresh in place when the dashboard polls. Keep private search terms in POST bodies.
export function useReport<T>(path: string, lastAt: number | null, body?: string, delay = 0) {
  const [answer, setAnswer] = useState<Answer<T>>();
  const [attempt, setAttempt] = useState(0);
  const key = path + ":" + (body ?? "");
  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(() => {
      void readReport<T>(path, body, ac.signal, (data) => setAnswer({ key, data }),
        (_, status) => setAnswer((prev) => failedReport(prev, key, status)));
    }, delay);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [path, body, key, lastAt, delay, attempt]);

  const current = answer?.key === key ? answer : undefined;
  return { data: current?.data, failed: current?.failed, retry: () => setAttempt((n) => n + 1) };
}
