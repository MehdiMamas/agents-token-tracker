type Row = { project: string; pc: string };

export function matchSessions<T extends Row>(rows: T[], query: string): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return rows;
  return rows.filter((row) => [row.project, row.pc].some((value) => value?.toLowerCase().includes(term)));
}
