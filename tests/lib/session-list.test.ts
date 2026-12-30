import { expect, it } from "vitest";
import { failedSearch, matchSessions } from "../../src/lib/session-list";

const rows = Array.from({ length: 6 }, (_, i) => ({
  project: i === 5 ? "Atlas" : "Studio", pc: i === 5 ? "Notebook" : "Desktop",
  session_id: "internal", first_prompt: "private", person: "owner",
}));

it("searches all loaded sessions, preserving order and ignoring unrelated fields", () => {
  expect(matchSessions(rows, "  ATLas ")).toEqual([rows[5]]);
  expect(matchSessions(rows, "book")).toEqual([rows[5]]);
  expect(matchSessions(rows, "private")).toEqual([]);
  expect(matchSessions(rows, " ")).toEqual(rows);
  expect(matchSessions(rows, "studio")).toEqual(rows.slice(0, 5));
  expect(matchSessions(rows, "internal")).toEqual([]);
});

it("keeps the last history page only for a transient failure of the same search", () => {
  const result = { rows: [], tokens: 0, cost: 0, total: 0, incomplete: false };
  const body = JSON.stringify({ account: "A", query: "Atlas", page: 0 });
  const previous = { body, result };
  const offline = failedSearch(previous, body);
  expect(offline).toEqual({ ...previous, failed: true });
  expect(failedSearch(offline, body, 503).result).toBe(result);
  expect(failedSearch(undefined, body, 503).result).toBeUndefined();
  for (const status of [400, 401, 403]) expect(failedSearch(previous, body, status).result).toBeUndefined();
  for (const change of [{ account: "B" }, { query: "Studio" }, { page: 1 }]) {
    const next = JSON.stringify({ ...JSON.parse(body), ...change });
    expect(failedSearch(previous, next, 503).result).toBeUndefined();
  }
});
