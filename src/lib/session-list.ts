export const SESSION_PAGE_SIZE = 50;
export type TokenCounts = { input: number; cache_read: number; cache_write: number; output: number; thinking: number };
export type SessionWire = {
  session_id: string; pc: string; person: string; project: string; otherProjects: number;
  started: string | null; last_active: string | null; models: string[]; tokens: number; cost: number;
  counts: TokenCounts | null; own: boolean;
};
export type SessionPage = { total: number; tokens: number; cost: number; incomplete: boolean; rows: SessionWire[] };

export type SearchAnswer = { body: string; result?: SessionPage; failed?: true };

// A transient error may keep this exact request's rows. Never reuse them after access is denied.
export function failedSearch(previous: SearchAnswer | undefined, body: string, status?: number): SearchAnswer {
  const temporary = status === undefined || status === 429 || status >= 500;
  const result = temporary && previous?.body === body ? previous.result : undefined;
  return { body, result, failed: true };
}

type Row = { project: string; pc: string };

export function matchSessions<T extends Row>(rows: T[], query: string): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return rows;
  return rows.filter((row) => [row.project, row.pc].some((value) => value?.toLowerCase().includes(term)));
}
