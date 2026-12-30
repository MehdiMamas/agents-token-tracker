// Dollars to "% of the weekly limit" using calibrations (spend over the limit window / used percent).
export type Calibration = { start: number; end: number; usdPer100: number };
type TierCost = { tier: string; cost: number };

export function calibrate(start: number, end: number, spendUsd: number, usedPct: number): Calibration | null {
  return usedPct >= 3 && spendUsd > 0 ? { start, end, usdPer100: (spendUsd / usedPct) * 100 } : null;
}
export function pickRate(cals: Calibration[], t: number): number | null {
  let best: Calibration | null = null, bestD = Infinity;
  for (const c of cals) {
    const d = t < c.start ? c.start - t : t > c.end ? t - c.end : 0;
    if (d < bestD || (d === bestD && best && c.end > best.end)) { best = c; bestD = d; }
  }
  return best ? best.usdPer100 : null;
}
export const usdToPct = (usd: number, rate: number | null) => (rate !== null && rate > 0 ? (usd / rate) * 100 : null);
export const bucketMid = (t: string) => (t.length === 10 ? Date.parse(`${t}T12:00:00Z`) : Date.parse(t) + 1_800_000);

export function addSeriesPct<T extends { t: string; cost: Record<string, number> }>(series: T[], cals: Calibration[]) {
  return series.map((pt) => {
    const rate = pickRate(cals, bucketMid(pt.t));
    const pct: Record<string, number> = {};
    for (const [tier, usd] of Object.entries(pt.cost)) {
      const v = usdToPct(usd, rate);
      if (v !== null) pct[tier] = v;
    }
    return { ...pt, pct, totalPct: Object.values(pct).reduce((a, b) => a + b, 0) };
  });
}
export function effectiveRate(series: { totalPct?: number; totalCost: number }[]): number | null {
  let cost = 0, pct = 0;
  for (const p of series) {
    pct += p.totalPct ?? 0;
    if ((p.totalPct ?? 0) > 0) cost += p.totalCost;
  }
  return pct > 0 ? (cost / pct) * 100 : null;
}

function withPct<T extends { cost: number; byTier?: TierCost[] }>(row: T, rate: number | null) {
  const out = { ...row, pct: usdToPct(row.cost, rate) };
  return row.byTier ? { ...out, byTier: row.byTier.map((b) => ({ ...b, pct: usdToPct(b.cost, rate) })) } : out;
}
export const addBreakdownPct = <T extends { cost: number; byTier?: TierCost[] }>(rows: T[], rate: number | null) => rows.map((r) => withPct(r, rate));
export const addSessionPct = <T extends { last_active: string | null; cost: number; byTier?: TierCost[] }>(rows: T[], cals: Calibration[]) =>
  rows.map((r) => withPct(r, pickRate(cals, r.last_active ? Date.parse(r.last_active) : Date.now())));

export function fmtPct(v: number): string {
  if (!(v > 0)) return "0%";
  if (v >= 100) return `${Math.round(v).toLocaleString("en-US")}%`;
  return `${v.toFixed(v >= 10 ? 1 : 2)}%`;
}
