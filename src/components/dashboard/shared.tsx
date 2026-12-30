// Pieces the Home tiles and chart share: tier names, the tier bar and legend, metric formats (v4 GenUiC4 "shared.tsx").
import { modelColor, modelName, sortModels } from "@/lib/model-names";
import { TIER_NAME as NAMES } from "@/lib/tiers";
import { compact, int, usd } from "@/lib/format";
import { fmtPct } from "@/lib/percent";
import type { Metric, PctWindow, Tier } from "@/lib/dashboard-types";

const TIER_NAME: Record<Tier, string> = NAMES;
export { TIER_NAME };

export const PCT_WINDOW_LABEL: Record<PctWindow, string> = { five_hour: "% of 5h limit", seven_day: "% of weekly limit" };
export const fmtMetric = (m: Metric, v: number) => (m === "cost" ? usd(v) : m === "pct" ? fmtPct(v) : compact(v));
export const metricName = (m: Metric, w: PctWindow = "five_hour") => (m === "cost" ? "Cost" : m === "pct" ? PCT_WINDOW_LABEL[w] : "Tokens");

/** Keys are exact models (modelKey) or, where a card compares families, tiers. */
type By = Partial<Record<string, number>>;
const present = (by: By) => sortModels(Object.keys(by).filter((k) => (by[k] ?? 0) > 0)).map((key) => ({ key, value: by[key] as number }));
const share = (v: number, total: number) => v / total < 0.005 ? "<1%" : `${Math.round((v / total) * 100)}%`;

export function TierBar({ by, fmt, thick }: { by: By; fmt: (v: number) => string; thick?: boolean }) {
  const rows = present(by), total = rows.reduce((s, r) => s + r.value, 0);
  if (!(total > 0)) return <span aria-hidden className={`block ${thick ? "h-2.5" : "h-1.5"} rounded-full bg-muted`} />;
  const text = rows.map((r) => {
    const short = fmt(r.value), exact = int(r.value);
    return `${modelName(r.key)}: ${short} (${share(r.value, total)})${short === exact ? "" : ` · ${exact}`}`;
  });
  return (
    <span role="img" aria-label={text.join(", ")} data-testid="tier-bar" className={`flex ${thick ? "h-2.5" : "h-1.5"} gap-px overflow-hidden rounded-full bg-muted`}>
      {rows.map((r, i) => (
        <span key={r.key} data-testid="tier-segment" data-model={r.key} title={text[i]} className="block h-full" style={{ flexGrow: r.value, flexBasis: 0, minWidth: 2, background: modelColor(r.key) }} />
      ))}
    </span>
  );
}

export function TierLegend({ by, fmt }: { by: By; fmt: (v: number) => string }) {
  const rows = present(by), total = rows.reduce((s, r) => s + r.value, 0);
  if (!(total > 0)) return null;
  return (
    <ul data-testid="tier-legend" aria-label="By model" className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {rows.map((r) => (
        <li key={r.key} className="flex min-w-0 flex-wrap items-center gap-x-1">
          <span className="flex min-w-0 items-center gap-1 wrap-anywhere">
            <i aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: modelColor(r.key) }} />
            {modelName(r.key)}
          </span>
          <span className="ml-auto flex min-w-0 gap-1 tabular-nums">
            <span className="wrap-anywhere text-foreground" title={int(r.value)}>
              <span aria-hidden>{fmt(r.value)}</span>
              <span className="sr-only">{int(r.value)}</span>
            </span>
            <span className="w-7 shrink-0 text-right">{share(r.value, total)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
