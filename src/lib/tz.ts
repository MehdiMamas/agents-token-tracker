const DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatter(tz: string): Intl.DateTimeFormat | null {
  if (!formatters.has(tz)) {
    try { formatters.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })); }
    catch { formatters.set(tz, null); }
  }
  return formatters.get(tz)!;
}

/** A zone name that is safe to put in SQL and that Intl knows; anything else is UTC. */
export function normalizeTz(x: unknown): string {
  if (typeof x !== "string" || !x || x.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(x)) return "UTC";
  return formatter(x) ? x : "UTC";
}

export function tzOffset(t: number, tz: string): number {
  if (tz === "UTC") return 0;
  const f = formatter(tz);
  if (!f) return 0;
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(t)) if (part.type !== "literal") p[part.type] = Number(part.value);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return wall - Math.floor(t / 1000) * 1000;
}

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number) => new Date(dayMs(day) + n * DAY).toISOString().slice(0, 10);
export const daysDiff = (a: string, b: string) => Math.round((dayMs(b) - dayMs(a)) / DAY);

export function zonedMidnight(day: string, tz: string): number {
  const base = dayMs(day);
  return base - tzOffset(base - tzOffset(base, tz), tz);
}
export const localDay = (t: number, tz: string) => new Date(t + tzOffset(t, tz)).toISOString().slice(0, 10);
export const sqlTz = (tz: string) => `'${normalizeTz(tz)}'`;
