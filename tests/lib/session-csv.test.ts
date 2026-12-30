import { expect, it } from "vitest";
import { sessionCsv } from "@/lib/session-csv";
import { historyTotals } from "@/lib/session-list";

const row = {
  session_id: "root", pc: "Laptop", project: "Atlas", person: "private", otherProjects: 0,
  started: null, last_active: null, models: ["gpt-6.3-astra"], tokens: 10, cost: 0.000001,
  incomplete: false, own: true, counts: { input: 1, cache_read: 2, cache_write: 3, output: 4, thinking: 2 },
  title: "private title", first_prompt: "private prompt", chat: "private chat",
};

it("exports only explicit columns and escapes quotes, commas and line breaks", () => {
  const csv = sessionCsv([{ ...row, project: 'One, "two"\r\nthree' }], "Codex");
  expect(csv).toContain('"One, ""two""\r\nthree","Codex","GPT-6.3 Astra",1,2,3,4,10,0.000001,estimated\r\n');
  expect(csv).not.toMatch(/private|prompt|title|chat|thinking/);
});

it("neutralizes spreadsheet formulas in every text column, including after whitespace", () => {
  for (const prefix of ["=", "+", "-", "@", "\r", "\n", "\t", "  =", "\uFEFF+"]) {
    const value = prefix + "SUM(1,2)";
    const csv = sessionCsv([{ ...row, pc: value, project: value, session_id: value, models: [value] }], value);
    expect(csv.split('"\'' + value + '"')).toHaveLength(6);
  }
});

it("detects changes in totals before saving a download", () => {
  const page = { total: 1, tokens: 10, cost: 0.1 + 0.2, incomplete: false, rows: [row] };
  expect(historyTotals(page)).toBe(historyTotals({ ...page, cost: 0.3 }));
  for (const change of [{ total: 2 }, { tokens: 11 }, { cost: 2 }, { incomplete: true }]) {
    expect(historyTotals(page)).not.toBe(historyTotals({ ...page, ...change }));
  }
});
