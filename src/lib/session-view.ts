import { modelTier } from "./pricing";
import { asTier, TIERS } from "./tiers";

export const shortId = (id: string) => id.slice(0, 8);

export function duration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const [d, h, m] = [Math.floor(sec / 86400), Math.floor(sec / 3600) % 24, Math.floor(sec / 60) % 60];
  if (d || Number.isNaN(sec)) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  return m ? `${m}m` : `${sec}s`;
}
export const level = (pct: number): "ok" | "warn" | "crit" => (pct >= 95 ? "crit" : pct >= 80 ? "warn" : "ok");
export function agoShort(now: number, then: number): string {
  const sec = Math.max(0, Math.round((now - then) / 1000));
  if (sec < 5) return "just now";
  const [n, unit] = sec < 60 ? [sec, "s"] : sec < 3600 ? [Math.floor(sec / 60), "m"] : [Math.floor(sec / 3600), "h"];
  return `${n}${unit} ago`;
}
export function cumulative(points: { t: string; cost: number }[]) {
  let total = 0;
  return points.map((p) => ({ t: p.t, total: (total += p.cost) }));
}

export { TIERS };
export function tokensByTier(rows: { key: string; tokens: number }[]) {
  const by = new Map<string, number>();
  for (const r of rows) {
    const k = asTier(modelTier(r.key));
    by.set(k, (by.get(k) ?? 0) + r.tokens);
  }
  return TIERS.filter((t) => (by.get(t) ?? 0) > 0).map((tier) => ({ tier, value: by.get(tier)! }));
}
export function wallMinutes(start: string | null, last: string | null): number | null {
  if (!start || !last) return null;
  const m = (Date.parse(last) - Date.parse(start)) / 60_000;
  return Number.isFinite(m) && m > 0 ? m : null;
}
export function idleShare(active: number | null | undefined, wall: number | null): number | null {
  if (active == null || wall == null || wall < 2) return null;
  return Math.min(1, Math.max(0, 1 - active / wall));
}
