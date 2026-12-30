import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DeviceList, ToolStatus } from "@/components/usage/inventory";
import { query } from "@/lib/db";
import { loadMachineTools, type MachineTool } from "@/lib/machine-tools";
import { accountOf, CODEX } from "@/lib/tools";
import { freshDb, msg } from "./helpers-seed";

const claude = "a".repeat(64), codex = accountOf(CODEX, "b".repeat(64));
const at = (hour: number) => `2026-11-01T${hour}:00:00.000Z`;

it("keeps uploads, samples and oldest records separate by visible machine and tool", async () => {
  await freshDb();
  const add = (id: string, pc: string, account: string, person = "demo") =>
    msg({ id, pc, account, person, ts: at(10), sid: id });
  await add("a", "Desktop", claude);
  await add("b", "Desktop", codex);
  await add("c", "Desktop", accountOf(CODEX, "c".repeat(64)));
  await add("d", "Other", claude, "other");
  await add("e", "ci:job", claude);
  await query(`update messages set updated_at = case message_id when 'a' then $1::timestamptz when 'c' then $2::timestamptz else $3::timestamptz end`, [at(11), at(15), at(12)]);
  const snap = (pc: string, account: string, hour: number, person = "demo") =>
    query(`insert into limit_snapshots (account, person, pc, window_name, used_pct, captured_at, resets_at)
      values ($1, $2, $3, 'five_hour', 0, $4, $5)`, [account, person, pc, at(hour), at(18)]);
  await snap("Desktop", codex, 13);
  await snap("Desktop", codex, 14);
  await snap("Desktop", codex, 16, "other");
  await snap("Notebook", codex, 12);
  const own = { id: "demo", mode: "own" as const, accounts: [codex, claude], unknown: {} };
  expect(await loadMachineTools(own)).toEqual([
    { pc: "Desktop", tool: "claude", uploaded: at(11), reading: null, oldest: at(10) },
    { pc: "Desktop", tool: "codex", uploaded: at(12), reading: at(14), oldest: at(10) },
    { pc: "Notebook", tool: "codex", uploaded: null, reading: at(12), oldest: at(12) },
  ]);
  expect(await loadMachineTools({ ...own, accounts: [] })).toEqual([]);
  expect(await loadMachineTools({ ...own, mode: "account", accounts: [codex] })).toMatchObject([
    { pc: "Desktop", tool: "codex", uploaded: at(12), reading: at(16) },
    { pc: "Notebook", tool: "codex" },
  ]);
  const all = await loadMachineTools(null);
  expect(all).toHaveLength(4);
  expect(all[1]).toEqual({ pc: "Desktop", tool: "codex", uploaded: at(15), reading: at(16), oldest: at(10) });
});

it("honors the unknown-account scope for both unassigned messages and limit readings", async () => {
  await freshDb();
  await msg({ id: "one", sid: "s", ts: at(13), account: null });
  await query(`insert into limit_snapshots (pc, person, account, window_name, used_pct, captured_at, resets_at)
    values ('pc1', 'ann', 'unknown', 'five_hour', 5, $1, $2)`, [at(11), at(16)]);
  const own = { mode: "own" as const, id: "ann", unknown: {} };
  expect(await loadMachineTools({ ...own, accounts: ["unknown"] })).toMatchObject([
    { pc: "pc1", tool: "claude", oldest: at(11), reading: at(11) },
  ]);
  expect(await loadMachineTools({ ...own, accounts: [codex] })).toEqual([]);
});

it("only marks a reading old after one hour and keeps missing fields independent", () => {
  const row: MachineTool = { pc: "Notebook", tool: "codex", uploaded: null, reading: at(13), oldest: at(10) };
  const render = (now: number) => renderToStaticMarkup(createElement(ToolStatus, { rows: [row], now, tz: "UTC" }));
  const cutoff = Date.parse(at(14));
  expect(render(cutoff)).not.toContain(">Old<");
  const html = render(cutoff + 1);
  for (const text of ["Codex", ">Old<", "Unknown", "Nov 1, 2026"]) expect(html).toContain(text);
  expect(html).not.toContain("Claude");
});

it("labels the latest stored event for each device and never infers connectivity", () => {
  const rows = [
    { pc: "Desktop", tool: "codex", uploaded: at(11), reading: null, oldest: at(10) },
    { pc: "Desktop", tool: "claude", uploaded: at(12), reading: at(14), oldest: at(10) },
    { pc: "Laptop", tool: "claude", uploaded: at(15), reading: null, oldest: at(11) },
  ];
  const html = renderToStaticMarkup(createElement(DeviceList, { rows, account: null, tz: "UTC", viewOnly: true }));
  expect(html.match(/Desktop/g)).toHaveLength(1);
  expect(html).toContain("Codex · Claude Code");
  expect(html).toContain("2 devices");
  expect(html).toContain("View only");
  expect(html).toContain("/sources");
  expect(html).toContain(at(14));
  expect(html).toContain(at(15));
  expect(html).not.toContain(at(11));
  expect(html).not.toMatch(/\b(Online|Synced|Disconnect|Reconnect)\b/i);
});

it("orders devices by the newer of upload and reading, then by name, with undated devices last", () => {
  const item = (pc: string, uploaded: string | null, reading: string | null) =>
    ({ pc, tool: "codex", uploaded, reading, oldest: null });
  const rows = [item("Idle", null, null), item("Tower", at(11), at(14)), item("Dock", at(14), null),
    item("Workstation", at(13), at(15)), item("Portable", at(12), at(10))];
  const html = renderToStaticMarkup(createElement(DeviceList, { rows, account: null, tz: "UTC", viewOnly: false }));
  const positions = ["Workstation", "Dock", "Tower", "Portable", "Idle"].map((pc) => html.indexOf(">" + pc + "<"));
  expect(positions.every((p) => p >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(html).toContain("3:00\u00a0PM");
});

it("only lists detected tools with the types of records actually present", () => {
  const row = { pc: "Laptop", tool: "codex", uploaded: null, reading: at(14), oldest: at(13) };
  const render = (rows: MachineTool[]) => renderToStaticMarkup(createElement(ToolStatus, { rows, now: Date.parse(at(14)), tz: "UTC" }));
  const solo = render([row]);
  expect(solo).toContain(">Limit readings<");
  expect(solo).not.toMatch(/Claude|Gemini|Grok|>Usage records</);
  expect(solo).toContain("Chats are stored only when their owner uploads them");
  const mixed = render([row, { ...row, uploaded: at(15), pc: "Desktop" }, { ...row, tool: "claude", uploaded: at(13), reading: null }]);
  expect(mixed.match(/>Codex</g)).toHaveLength(1);
  expect(mixed).toContain(">Claude Code<");
  expect(mixed).toContain("Usage and limit readings");
  expect(mixed).toContain(">Usage records<");
  expect(mixed).toContain("2 devices");
});
