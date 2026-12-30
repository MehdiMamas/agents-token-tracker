export const MAX_RESETS = 9;
type Hours = { from: string; to: string };
const HOUR = 3600_000;
const hourStr = (ms: number) => new Date(ms).toISOString().slice(0, 13);
const parseHour = (h: string) => Date.parse(`${h}:00:00Z`);

/** Cut one limit week into periods at the reset times (rounded to the nearest hour, earliest 9). */
export function splitWeek(week: Hours, resetIsos: string[]): Hours[] {
  const start = parseHour(week.from), end = parseHour(week.to);
  const cuts = [...new Set(resetIsos.map((s) => Math.round(Date.parse(s) / HOUR) * HOUR).filter((t) => Number.isFinite(t) && t > start && t < end))]
    .sort((a, b) => a - b).slice(0, MAX_RESETS);
  if (!cuts.length) return [];
  const edges = [start, ...cuts, end].map(hourStr);
  return edges.slice(1).map((to, i) => ({ from: edges[i], to }));
}
