type Row = { project: string; pc: string; started: string | null; last_active: string | null; tokens: number };

export function matchSessions<T extends Row>(rows: T[], query: string): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return rows;
  return rows.filter((row) => [row.project, row.pc].some((value) => value?.toLowerCase().includes(term)));
}

// The wire format can also include prompts and personal labels. Only serialize
// normalized UTC timestamps and counts, never arbitrary strings from a row.
function utc(value: string | null) {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

export function sessionCsv(rows: Row[]) {
  const lines = rows.map((row) => [
    utc(row.started), utc(row.last_active), Number.isSafeInteger(row.tokens) && row.tokens >= 0 ? row.tokens : "",
  ].join(","));
  return ["started_utc,last_active_utc,tokens", ...lines, ""].join("\r\n");
}
