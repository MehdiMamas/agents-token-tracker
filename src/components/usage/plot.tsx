import { type KeyboardEvent, type ReactNode, useState } from "react";
import { stamp } from "@/lib/spend-format";
import { zoneAbbr } from "@/lib/range-pick";
import c from "./plot.module.css";

export const when = (t: string, tz: string) => t.length === 10
  ? stamp(t + "T00:00Z", "UTC").slice(0, -6)
  : stamp(t, tz) + " " + zoneAbbr(tz, Date.parse(t));

/** Label both ends and space out the intervening days or hours. */
function tick(t: string, tz: string, i: number, n: number) {
  const days = t.length === 10;
  const last = n - 1, step = Math.ceil(n / (days && n <= 24 ? 8 : 5));
  if (i && i !== last && (i < step || (last - i) % step)) return null;
  if (days) return n <= 31 ? Number(t.slice(-2)) : (Number(t.slice(5, 7)) + "/" + Number(t.slice(-2)));
  const local = stamp(t, tz);
  return n <= 24 ? local.slice(-5) : local.slice(0, -6);
}

export type Cursor = { index: number | null; select: (index: number | null) => void };

type Props = Cursor & {
  times: string[];
  tz: string;
  axis: (fraction: number) => string;
  label: (index: number) => string;
  unavailable: (index: number) => boolean;
  activate: (index: number) => void;
  point: (index: number) => ReactNode;
  tip: (index: number) => ReactNode;
  lines?: ReactNode;
};

const ticks = [0, .25, .5, .75, 1];

/** Both plots use identical column centers, including empty intervals. */
export function Plot({ times, tz, axis, label, unavailable, activate, point, tip, lines, index, select }: Props) {
  const n = times.length;
  const [focus, setFocus] = useState(0);
  const end = times.findLastIndex((_, i) => !unavailable(i));
  const move = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key === "Escape") { select(null); return; }
    const next = e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowRight" ? i + 1 :
      e.key === "Home" ? 0 : e.key === "End" ? end : null;
    if (next === null) return;
    e.preventDefault();
    e.currentTarget.parentElement?.querySelectorAll("button")[Math.min(end, Math.max(0, next))]?.focus();
  };
  return (
    <div className={c.chart} data-slot="chart">
      <div className={c.axis} aria-hidden>
        {ticks.map((v) => <span key={v} style={{ bottom: (v * 100) + "%" }}>{axis(v)}</span>)}
      </div>
      <div className={c.plot + (n > 45 ? " " + c.dense : "")} onMouseLeave={() => select(null)}>
        {ticks.map((v) => <i key={v} className={c.rule} style={{ bottom: (v * 100) + "%" }} />)}
        {times.map((t, i) => (
          <button key={t} type="button" className={c.bar + (index === i ? " " + c.marked : "")}
            aria-label={label(i)} disabled={unavailable(i)}
            tabIndex={Math.min(focus, end) === i ? 0 : -1} onKeyDown={(e) => move(e, i)}
            onFocus={() => { setFocus(i); select(i); }} onBlur={() => select(null)}
            onMouseEnter={() => select(i)} onClick={() => activate(i)}>
            {point(i)}
            <span className={c.date} aria-hidden>{tick(t, tz, i, n)}</span>
          </button>
        ))}
        {lines && (
          <svg className={c.line} aria-hidden viewBox={"0 0 " + n + " 100"} preserveAspectRatio="none">
            {lines}
          </svg>
        )}
        {index !== null && index < n && (
          <div role="tooltip" className={c.tip} style={{ left: "clamp(0px, calc(" + (100 * (index + .5) / n) + "% - 111px), max(0px, 100% - 222px))" }}>
            <strong>{when(times[index], tz)}</strong>
            {tip(index)}
          </div>
        )}
      </div>
    </div>
  );
}
