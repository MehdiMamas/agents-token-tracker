export const SESSION_PAGE_SIZE = 50;
export type SessionWire = { session_id: string; pc: string; person: string; project: string; otherProjects: number; started: string | null; last_active: string | null; tokens: number };
export type SessionPage = { total: number; rows: SessionWire[] };

type Row = { project: string; pc: string };

export function matchSessions<T extends Row>(rows: T[], query: string): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return rows;
  return rows.filter((row) => [row.project, row.pc].some((value) => value?.toLowerCase().includes(term)));
}
