export const CLAMP_CHARS = 1500;
export const OVERSCAN = 3;
export function shouldFetchNextPage(last: number, rows: number, hasNext: boolean, fetching: boolean, threshold = 5): boolean {
  if (!hasNext || fetching || rows === 0 || last < 0) return false;
  return last >= rows - 1 - threshold;
}
export function clampItem(text: string, expanded: boolean, max = CLAMP_CHARS) {
  return expanded || text.length <= max ? { text, clipped: false } : { text: text.slice(0, max), clipped: true };
}
export function mountedRows(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan = OVERSCAN) {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: -1, mounted: 0 };
  const first = Math.min(count - 1, Math.max(0, Math.floor(scrollTop / rowHeight)));
  const last = Math.min(count - 1, Math.ceil((scrollTop + viewport) / rowHeight) - 1);
  const start = Math.max(0, first - overscan), end = Math.min(count - 1, last + overscan);
  return { start, end, mounted: end - start + 1 };
}
export const promptTitle = (p: string) => p.slice(0, 400);
