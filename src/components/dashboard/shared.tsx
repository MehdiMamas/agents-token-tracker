// Pieces the Home tiles and chart share: tier names, the tier bar and legend, metric formats (v4 GenUiC4 "shared.tsx").
import { modelColor, modelName, sortModels } from "@/lib/model-names";
import { TIER_NAME as NAMES } from "@/lib/tiers";
import { compact, usd } from "@/lib/format";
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
const share = (v: number, total: number) => `${Math.round((v / total) * 100)}%`;

export function TierBar({ by, fmt, thick }: { by: By; fmt: (v: number) => string; thick?: boolean }) {
  const rows = present(by), total = rows.reduce((s, r) => s + r.value, 0);
  if (!(total > 0)) return <span aria-hidden className={`block ${thick ? "h-2.5" : "h-1.5"} rounded-full bg-muted`} />;
  const text = rows.map((r) => `${modelName(r.key)}: ${fmt(r.value)} (${share(r.value, total)})`);
  return (
    <span role="img" aria-label={text.join(", ")} data-testid="tier-bar" className={`flex ${thick ? "h-2.5" : "h-1.5"} gap-px overflow-hidden rounded-full bg-muted`}>
      {rows.map((r, i) => (
        <span key={r.key} data-testid="tier-segment" data-model={r.key} title={text[i]} className="block h-full" style={{ flexGrow: r.value, flexBasis: 0, minWidth: 2, background: modelColor(r.key) }} />
      ))}
    </span>
  );
}

export function TierLegend({ by, fmt, detailed = false }: { by: By; fmt: (v: number) => string; detailed?: boolean }) {
  const rows = present(by), total = rows.reduce((s, r) => s + r.value, 0);
  if (!(total > 0)) return null;
  return (
    <ul data-testid="tier-legend" aria-label="By model" className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {rows.map((r) => (
        <li key={r.key} className={detailed ? "flex min-w-0 flex-wrap items-center gap-x-1 py-0.5" : "flex min-w-0 items-center gap-1.5"}>
          <i aria-hidden className="inline-block shrink-0 rounded-full size-2" style={{ background: modelColor(r.key) }} />
          <span className={detailed ? "min-w-0 flex-auto wrap-anywhere text-foreground" : "min-w-0 flex-1 break-words"}>{modelName(r.key)}</span>
          <span className={detailed ? "ml-auto flex min-w-0 items-center gap-1 tabular-nums" : "contents tabular-nums"}>
            <span className="wrap-anywhere text-foreground">{fmt(r.value)}</span>
            <span className={detailed ? "min-w-7 text-right" : "w-8 text-right"}>{detailed && r.value / total < 0.005 ? "<1%" : share(r.value, total)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
