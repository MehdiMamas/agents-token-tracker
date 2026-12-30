"use client";
import { useEffect, useState } from "react";

type Answer<T> = { key: string; data?: T; failed?: true };

// Only a transient error can keep the last answer for this exact request.
export function failedReport<T>(previous: Answer<T> | undefined, key: string, status?: number): Answer<T> {
  const temporary = status === undefined || status === 429 || status >= 500;
  const data = temporary && previous?.key === key ? previous.data : undefined;
  return { key, data, failed: true };
}

// Refresh in place when the dashboard polls. Keep private search terms in POST bodies.
export function useReport<T>(path: string, lastAt: number | null, body?: string, delay = 0) {
  const [answer, setAnswer] = useState<Answer<T>>();
  const [attempt, setAttempt] = useState(0);
  const key = path + ":" + (body ?? "");
  useEffect(() => {
    const ac = new AbortController();
    const fail = (status?: number) => {
      if (!ac.signal.aborted) setAnswer((prev) => failedReport(prev, key, status));
    };
    const timer = setTimeout(async () => {
      try {
        const request = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body } : {};
        const r = await fetch(path, { ...request, signal: ac.signal });
        if (!r.ok) return fail(r.status);
        const data: T = await r.json();
        if (!ac.signal.aborted) setAnswer({ key, data });
      } catch {
        fail();
      }
    }, delay);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [path, body, key, lastAt, delay, attempt]);

  const current = answer?.key === key ? answer : undefined;
  return { data: current?.data, failed: current?.failed, retry: () => setAttempt((n) => n + 1) };
}
