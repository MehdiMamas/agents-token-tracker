import { afterEach, expect, it, vi } from "vitest";
import { failedReport, readReport } from "@/lib/use-report";

const key = "/api/machine-tools:";
const previous = { key, data: [{ pc: "Desktop", tool: "codex" }] };

it("keeps device activity on temporary failures and leaves a first failure empty", () => {
  const offline = failedReport(previous, key);
  expect(offline).toEqual({ ...previous, failed: true });
  expect(failedReport(offline, key, 503).data).toBe(previous.data);
  expect(failedReport(undefined, key, 503).data).toBeUndefined();
});

it("clears the last activity after a denial, even when the next retry fails", () => {
  for (const status of [400, 401, 403]) {
    const denied = failedReport(previous, key, status);
    expect(denied.data).toBeUndefined();
    expect(failedReport(denied, key, 503).data).toBeUndefined();
  }
});

it("retains the same History result but never another account, search or page", () => {
  const search = { account: "A", query: "Atlas", page: 0 };
  const key = JSON.stringify(search);
  const previous = { key, data: { rows: [], tokens: 0 } };
  expect(failedReport(previous, key, 503).data).toBe(previous.data);
  for (const change of [{ account: "B" }, { query: "Studio" }, { page: 1 }]) {
    expect(failedReport(previous, JSON.stringify({ ...search, ...change }), 503).data).toBeUndefined();
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stale = () => Response.json({ checked: 1 }, { headers: { "x-card-stale": "1" } });

it("renders a stale answer immediately, repeats the same request once and stops even if still stale", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(stale), receive = vi.fn(), fail = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const body = JSON.stringify({ account: "A" });
  await readReport("/api/dashboard", body, new AbortController().signal, receive, fail);
  expect(receive).toHaveBeenCalledWith({ checked: 1 }, false);
  await vi.advanceTimersByTimeAsync(2_999);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(receive).toHaveBeenLastCalledWith({ checked: 1 }, true);
  expect(fetch.mock.calls[1]).toEqual(fetch.mock.calls[0]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fail).not.toHaveBeenCalled();
});

it("cancels a pending follow-up on switch and never repeats a fresh answer", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockReturnValueOnce(stale()).mockReturnValueOnce(Response.json({ checked: 2 }));
  vi.stubGlobal("fetch", fetch);
  const ac = new AbortController(), receive = vi.fn(), fail = vi.fn();
  await readReport("/api/dashboard", "A", ac.signal, receive, fail);
  ac.abort();
  await readReport("/api/dashboard", "B", new AbortController().signal, receive, fail);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(receive).toHaveBeenLastCalledWith({ checked: 2 }, false);
  expect(fail).not.toHaveBeenCalled();
});

it("ignores an in-flight follow-up after the account changes", async () => {
  vi.useFakeTimers();
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const fetch = vi.fn().mockReturnValueOnce(stale()).mockReturnValueOnce(pending);
  vi.stubGlobal("fetch", fetch);
  const ac = new AbortController(), receive = vi.fn(), fail = vi.fn();
  await readReport("/api/machine-tools", undefined, ac.signal, receive, fail);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  ac.abort();
  finish(Response.json({ checked: 3 }));
  await vi.advanceTimersByTimeAsync(1);
  expect(receive).toHaveBeenCalledTimes(1);
  expect(fail).not.toHaveBeenCalled();
});

it("passes through an access denial on a follow-up", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockReturnValueOnce(stale()).mockReturnValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  const fail = vi.fn();
  await readReport("/api/machine-tools", undefined, new AbortController().signal, vi.fn(), fail);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(fail).toHaveBeenCalledWith(expect.any(Error), 403);
});
