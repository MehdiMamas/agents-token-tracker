export const SESSION_PAGE_SIZE = 50;
export type TokenCounts = { input: number; cache_read: number; cache_write: number; output: number; thinking: number };
export type SessionWire = {
  session_id: string; pc: string; person: string; project: string; otherProjects: number;
  started: string | null; last_active: string | null; models: string[]; tokens: number; cost: number;
  counts: TokenCounts | null; own: boolean;
};
export type SessionPage = { total: number; tokens: number; cost: number; incomplete: boolean; rows: (SessionWire & { incomplete: boolean })[] };

/** Compare the visible totals before saving an export. Round off database summation noise. */
export const historyTotals = ({ total, tokens, cost, incomplete }: SessionPage) =>
  JSON.stringify([total, tokens, cost.toFixed(6), incomplete]);

type Row = { project: string; pc: string };

export function matchSessions<T extends Row>(rows: T[], query: string): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return rows;
  return rows.filter((row) => [row.project, row.pc].some((value) => value?.toLowerCase().includes(term)));
}
