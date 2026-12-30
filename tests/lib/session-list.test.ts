import { expect, it } from "vitest";
import { matchSessions } from "../../src/lib/session-list";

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
