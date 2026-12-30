export const SHAPES = ["bars", "line"] as const;
export type Shape = "bars" | "line";
export type Values = "bucket" | "cumulative";
export type Chart = { shape: Shape; values: Values };
export const DEFAULT_CHART: Chart = { shape: "bars", values: "bucket" };

export const parseShape = (v: unknown): Shape | null => ((SHAPES as readonly unknown[]).includes(v) ? (v as Shape) : null);
export const parseValues = (v: unknown): Values | null => (v === "bucket" || v === "cumulative" ? v : null);
export function parseLegacy(v: unknown): Chart | null {
  if (v === "day" || v === "bars") return { shape: "bars", values: "bucket" };
  if (v === "line") return { shape: "line", values: "bucket" };
  if (v === "cumulative") return { shape: "line", values: "cumulative" };
  return null;
}

export function chartFromParams(get: (k: string) => string | null, base: Chart = DEFAULT_CHART): Chart | null {
  const shape = parseShape(get("shape")), values = parseValues(get("values"));
  if (shape || values) return { shape: shape ?? base.shape, values: values ?? base.values };
  return parseLegacy(get("chart"));
}

export function parseStored(raw: string | null): Chart | null {
  if (!raw) return null;
  const legacy = parseLegacy(raw);
  if (legacy) return legacy;
  try {
    const o = JSON.parse(raw) as { shape?: unknown; values?: unknown } | null;
    if (!o || typeof o !== "object") return null;
    const shape = parseShape(o.shape), values = parseValues(o.values);
    return shape || values ? { shape: shape ?? DEFAULT_CHART.shape, values: values ?? DEFAULT_CHART.values } : null;
  } catch { return null; }
}

/** Running sums per key and for `total`, rows copied. */
export function cumulate<T extends { total: number }>(rows: T[], keys: readonly (keyof T & string)[]): T[] {
  const sum: Record<string, number> = {};
  return rows.map((r) => {
    const out = { ...r } as Record<string, unknown>;
    for (const k of [...keys, "total"]) out[k] = sum[k] = (sum[k] ?? 0) + (r as Record<string, number>)[k];
    return out as T;
  });
}

export function pctAxis(max: number) {
  const top = max > 100 ? Math.ceil(max / 25) * 25 : 100;
  const step = top <= 100 ? 25 : top <= 200 ? 50 : Math.ceil(top / 4 / 25) * 25;
  const ticks: number[] = [];
  for (let t = 0; t < top; t += step) ticks.push(t);
  ticks.push(top);
  return { top, ticks };
}
