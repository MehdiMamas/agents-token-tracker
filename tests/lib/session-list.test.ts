import { expect, it } from "vitest";
import { matchSessions, sessionCsv } from "../../src/lib/session-list";

const rows = Array.from({ length: 6 }, (_, i) => ({
  project: i === 5 ? "Atlas" : "Studio", pc: i === 5 ? "Notebook" : "Desktop",
  started: "2026-02-10T12:00:00+02:00", last_active: null, tokens: i,
  session_id: "internal", first_prompt: "private", person: "owner",
}));

it("searches all loaded sessions, preserving order and ignoring unrelated fields", () => {
  expect(matchSessions(rows, "  ATLas ")).toEqual([rows[5]]);
  expect(matchSessions(rows, "book")).toEqual([rows[5]]);
  expect(matchSessions(rows, "private")).toEqual([]);
  expect(matchSessions(rows, " ")).toEqual(rows);
});

it("exports only the matching normalized times and token count", () => {
  expect(sessionCsv(matchSessions(rows, "atlas"))).toBe("started_utc,last_active_utc,tokens\r\n2026-02-10T10:00:00.000Z,,5\r\n");
  expect(sessionCsv([])).toBe("started_utc,last_active_utc,tokens\r\n");
});

it("keeps zero distinct from missing values and excludes arbitrary strings", () => {
  const row = { ...rows[0], project: "=FORMULA()", started: "invalid" };
  expect(sessionCsv([row, { ...row, tokens: NaN }])).toBe("started_utc,last_active_utc,tokens\r\n,,0\r\n,,\r\n");
});
