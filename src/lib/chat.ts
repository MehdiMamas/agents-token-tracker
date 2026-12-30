// Chat paging and id shape (v4 GenClamp). Pure.
export const CHAT_PAGE_DEFAULT = 20;
export const CHAT_PAGE_MAX = 50;
/** root session id, optionally followed by one agent segment. */
export const CHAT_ID = /^[A-Za-z0-9._-]{1,128}(\/[A-Za-z0-9._-]{1,128})?$/;

export function pageParams(after: string | null, limit: string | null): { after: number; limit: number } {
  const a = after === null || after === "" ? NaN : Number(after);
  const l = limit === null || limit === "" ? NaN : Number(limit);
  return {
    after: Number.isInteger(a) && a >= -1 ? a : -1,
    limit: Number.isInteger(l) ? Math.min(CHAT_PAGE_MAX, Math.max(1, l)) : CHAT_PAGE_DEFAULT,
  };
}
