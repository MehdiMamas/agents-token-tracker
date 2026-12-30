"use client";
import { Asterisk, Terminal } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { DashboardResponse, SeriesPoint, Totals } from "@/lib/dashboard-types";
import { compact, int, usd } from "@/lib/format";
import { modelColor, modelName } from "@/lib/model-names";
import { priceFor } from "@/lib/pricing";
import { CODEX, type Tool } from "@/lib/tools";
import s from "./usage.module.css";

type Sample = Pick<SeriesPoint, "models">;

/** Always fold the original increments, even when displaying a running total. */
export function totalsByModel(series: Sample[]) {
  const sums = new Map<string, number>();
  for (const point of series) {
    for (const [key, value] of Object.entries(point.models ?? {})) {
      if (value.tokens > 0) sums.set(key, (sums.get(key) ?? 0) + value.tokens);
    }
  }
  return [...sums].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
}

export function cachedInput(t: Totals) {
  const input = t.input + t.cache_read + t.cache_write;
  return input ? 100 * t.cache_read / input : null;
}

export const estimate = (cost: number, tokens: number, unknown: boolean) =>
  tokens && !cost && unknown ? "no price" : cost > 0 && cost < .01 ? "<$0.01" : usd(cost);

function Delta({ value, prior, label }: { value: number; prior: number; label: string }) {
  if (!prior) return "No comparison";
  const delta = 100 * (value / prior - 1);
  const pct = delta && Math.abs(delta) < .05 ? "<0.1" : Math.abs(delta).toFixed(1);
  return <><b>{delta > 0 ? "↑ " : delta < 0 ? "↓ " : ""}{pct}%</b> {label}</>;
}

function Metric({ title, value, exact, children }: { title: string; value: string; exact?: string; children: ReactNode }) {
  return (
    <div>
      <dt className={s.muted}>{title}</dt>
      <dd className={s.num} title={exact}>{value}</dd>
      <dd><small>{children}</small></dd>
    </div>
  );
}

export function OverviewTotals({ d, name }: { d: DashboardResponse; name: string }) {
  const { totals: t, prevTotals: p } = d;
  const unknown = totalsByModel(d.series).reduce((n, [k, v]) => n + (priceFor(k) ? 0 : v), 0);
  const label = d.prevFullTotals ? "vs. same point last window" : "vs. prior " + name.replace(/ days$/, "d");
  const cached = cachedInput(t);
  return (
    <dl className={s.card + " " + s.metrics} aria-label="Usage totals">
      <Metric title="Total tokens" value={compact(t.tokens)} exact={int(t.tokens)}>
        <Delta value={t.tokens} prior={p.tokens} label={label} />
      </Metric>
      <Metric title="API equivalent" value={estimate(t.cost, t.tokens, !!unknown)}>
        {unknown ? compact(unknown) + " tokens have no price" : "Estimated at API rates"}
      </Metric>
      <Metric title="Sessions" value={int(t.sessions)}>
        <Delta value={t.sessions} prior={p.sessions} label={label} />
      </Metric>
      <Metric title="Cached input" value={cached === null ? "—" : Number(cached.toFixed(1)) + "%"} exact={int(t.cache_read)}>
        {compact(t.cache_read)} tokens reused
      </Metric>
    </dl>
  );
}

export function ToolMark({ tool, color }: { tool: Tool; color?: string }) {
  const codex = tool.id === CODEX.id;
  const Icon = codex ? Terminal : Asterisk;
  return (
    <span aria-hidden className={s.chip} style={{ color: color ?? (codex ? "var(--brand)" : "var(--tier-opus)") }}>
      <Icon size={17} />
    </span>
  );
}

export function ModelMix({ series, tool }: { series: Sample[]; tool: Tool }) {
  const [exact, setExact] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const sums = totalsByModel(series);
  const extra = sums.length >= 7 ? sums.slice(4) : [];
  const extraTokens = extra.reduce((n, [, count]) => n + count, 0);
  const visible = extra.length && !expanded ? sums.slice(0, 4) : sums;
  const total = sums.reduce((n, [, count]) => n + count, 0);
  const share = (n: number) => (100 * n / total < 1 ? "<1%" : (100 * n / total).toFixed(0) + "%");
  return (
    <section className={s.card + " " + s.pad} aria-label="Model mix">
      <div className={s.between}>
        <h2>Model mix</h2>
        <button type="button" className={s.link} title="Switch between compact and exact token counts" aria-label="Exact token counts" aria-pressed={exact}
          onClick={() => setExact(!exact)}>{exact ? "Exact counts" : "By tokens"}</button>
      </div>
      {total ? <>
        <div className={s.band} aria-hidden>
          {sums.map(([key, count]) => (
            <i key={key} style={{ flex: count, background: modelColor(key) }}
              title={modelName(key) + ": " + compact(count) + " (" + share(count) + ") · " + int(count)} />
          ))}
        </div>
        <ul>
          {visible.map(([key, count]) => (
            <li className={s.model} key={key}>
              <span className={s.row}>
                <ToolMark tool={tool} color={modelColor(key)} />
                <span>{modelName(key)}{!priceFor(key) && <small>no price</small>}</span>
              </span>
              <span title={int(count)}><span aria-hidden>{exact ? int(count) : compact(count)}</span><span className="sr-only">{int(count)}</span></span>
              <span className={s.muted}>{share(count)}</span>
            </li>
          ))}
        </ul>
        {!!extra.length && (
          <button type="button" className={s.model + " " + s.more} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <span>{expanded ? "Show fewer ↑" : extra.length + " more models ↓"}</span>
            {!expanded && <>
              <span title={int(extraTokens)}>{exact ? int(extraTokens) : compact(extraTokens)}</span>
              <span className={s.muted}>{share(extraTokens)}</span>
            </>}
          </button>
        )}
      </> : <p className={s.muted}>No tokens in this range.</p>}
    </section>
  );
}
