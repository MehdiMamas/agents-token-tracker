// Small-sample honesty: intervals, "too few" flags, settling notes, scan coverage.
export type Ci = { lo: number; hi: number };
export type Sample = { k: number; n: number; ci: Ci | null; tooFew: boolean; text: string };

export function wilson(k: number, n: number, z = 1.96): Ci | null {
  if (!(n > 0)) return null;
  const p = Math.min(1, Math.max(0, k / n));
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}
export const MIN_N = 30;
export const tooFew = (n: number) => !(n >= MIN_N);

const pc = (x: number) => `${Math.round(x * 100)}%`;
export function sampleOf(k: number, n: number, unit = ""): Sample {
  const ci = wilson(k, n), few = tooFew(n);
  const text = `${k} of ${n}${unit ? ` ${unit}` : ""}${ci ? ` · 95% ${pc(ci.lo)}–${pc(ci.hi)}` : ""}${few ? " · too few to tell" : ""}`;
  return { k, n, ci, tooFew: few, text };
}
export function clearlyDifferent(a: Sample, b: Sample): boolean {
  if (!a.ci || !b.ci || tooFew(a.n) || tooFew(b.n)) return false;
  return a.ci.hi < b.ci.lo || b.ci.hi < a.ci.lo;
}
export const settlingNote = (settling: number, total: number, what = "PRs", needs = "the 7-day window") =>
  settling > 0 ? `${settling} of ${total} ${what} still settling (${needs}): the number can still move` : null;
export const settledGood = (w: { good: number; rework_pending: number }) => Math.max(0, w.good - w.rework_pending);
export const isSettling = (w: { merged: number; rework_pending: number }) => w.merged > 0 && w.rework_pending / w.merged > 0.5;

export type CoverageRow = { run_id: string; planned: string[]; ok: string[]; failed: { repo: string; reason?: string }[]; finished: boolean; updated_at: string };
export function coverageOf(row: CoverageRow) {
  const done = new Set([...row.ok, ...row.failed.map((f) => f.repo)]);
  const cut = row.planned.filter((r) => !done.has(r));
  return {
    run_id: row.run_id, planned: row.planned.length, ok: row.ok.length, failed: row.failed, cut,
    finished: row.finished, updated_at: row.updated_at,
    partial: row.failed.length > 0 || cut.length > 0 || !row.finished,
  };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
// shortcut: the frame names no generator, only "seeded and deterministic"; mulberry32 reproduces its 1..10 -> {3, 8}. Golden settles it.
function mulberry32(seed: number) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function bootstrapMedianCi(xs: number[], iters = 2000, seed = 1): Ci | null {
  if (xs.length < 2) return null;
  if (xs.every((x) => x === xs[0])) return { lo: xs[0], hi: xs[0] };
  const rnd = mulberry32(seed);
  const meds = Array.from({ length: iters }, () => median(xs.map(() => xs[Math.floor(rnd() * xs.length)]))!).sort((a, b) => a - b);
  return { lo: meds[Math.floor(iters * 0.025)], hi: meds[Math.min(iters - 1, Math.floor(iters * 0.975))] };
}
