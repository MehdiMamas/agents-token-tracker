import { modelName } from "./model-names";
import type { SessionPage } from "./session-list";

// Quoting protects cell boundaries. Spreadsheets can still evaluate a quoted formula.
function textCell(value: string | null) {
  if (value === null) return "";
  const safe = /^\s*[=+@\-\t\r\n]/u.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function sessionCsv(rows: SessionPage["rows"], agent: string) {
  const lines = ["session_id,started_utc,last_active_utc,device,project,agent,models,fresh_input,cache_read,cache_write,output,total,estimated_usd,pricing"];
  for (const row of rows) {
    const c = row.counts;
    const pricing = row.incomplete ? (row.cost ? "partial" : "unknown") : "estimated";
    // Explicit columns only. Reasoning is already part of output.
    lines.push([
      ...[row.session_id, row.started, row.last_active, row.pc, row.project, agent, row.models.map(modelName).join(" | ")].map(textCell),
      c?.input, c?.cache_read, c?.cache_write, c?.output, row.tokens, pricing === "unknown" ? "" : row.cost, pricing,
    ].join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
