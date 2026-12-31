"use client";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { CODEX_NOT_RECORDED } from "@/lib/accounts-shared";
import { accountDates, rangeIso } from "@/lib/buckets";
import type { DashboardResponse, FilterState } from "@/lib/dashboard-types";
import { hasFilters } from "@/lib/filters";
import { compact, int } from "@/lib/format";
import { modelName } from "@/lib/model-names";
import { CODEX, toolOf } from "@/lib/tools";
import c from "./account-days.module.css";
import s from "./usage.module.css";

type Report = NonNullable<DashboardResponse["accountDays"]>;
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const dayLabel = (day: string) => date.format(new Date(day + "T00:00:00Z"));
const PAGE = 7;
const outside = ({ tokens, logged }: Report["days"][number]) => Math.max(0, tokens - logged);

const rounded = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 2 });
function approximate(usd: number) {
  if (!(usd > 0)) return "No known price";
  if (usd < .01) return "under 1¢";
  const cents = Math.round(usd * 100);
  if (cents < 100) return "about " + cents + "¢";
  return "about $" + rounded.format(Math.round(usd));
}

function RangeEstimate({ days, count }: { days: Report["days"]; count: number }) {
  const gaps = days.filter((r) => outside(r) > 0);
  if (!gaps.length) return null;
  const usd = gaps.reduce((sum, r) => sum + (r.estimate?.usd ?? 0), 0);
  const partial = usd > 0 && (days.length < count || gaps.some((r) => !r.estimate));
  const weak = gaps.some((r) => r.estimate?.weak);
  return (
    <div className={c.range}>
      <div>
        <strong>Cloud or other devices</strong>
        <small>{usd > 0
          ? "Estimates use this account’s average API cost per logged token within 7 days of each date" +
            (weak ? ", or the nearest priced activity." : ".")
          : "This account has no logged activity with a known API price."}</small>
      </div>
      <div>
        <small>Range estimate{partial && " · partial"}</small>
        <strong>{approximate(usd)}</strong>
        {weak && <small>Includes less certain estimates</small>}
      </div>
    </div>
  );
}

function DayEstimate({ row }: { row: Report["days"][number] }) {
  if (!outside(row)) return null;
  const e = row.estimate;
  return (
    <div className={c.guess}>
      <div><span>API estimate</span>{" "}{approximate(e?.usd ?? 0)}</div>
      {e && <small>{e.likelyModel ? "Likely " + modelName(e.likelyModel) : "No clear model"}</small>}
      {e?.weak && <small>Less certain · nearest priced activity</small>}
    </div>
  );
}

export function AccountDays({ d, account, filters }: { d: DashboardResponse; account: string | null; filters: FilterState }) {
  const report = d.accountDays;
  if (!report?.since || toolOf(account) !== CODEX || account === CODEX_NOT_RECORDED) return null;
  if (d.account?.account !== account || d.multi || hasFilters(filters)) return null;
  const { from, to, tz } = d.range;
  const dates = accountDates(...rangeIso(from, to, tz), Date.parse(d.generatedAt)).reverse();
  if (!dates.length) return null;
  const extra = report.days.reduce((n, row) => n + outside(row), 0);
  return (
    <section className={s.card + " " + c.panel} aria-label="Codex daily tokens">
      <details>
        <summary>
          <h2 className={s.between + " " + s.head}>
            <span>
              {CODEX.maker} daily tokens
              <small>{report.days.length} of {dates.length} UTC {dates.length === 1 ? "day" : "days"} reported{extra > 0 && <> · {compact(extra)} outside local logs</>}</small>
            </span>
            <span className={s.row}><span className={c.action}>Compare days</span><ChevronDown size={18} aria-hidden /></span>
          </h2>
        </summary>
        <div className={c.body}>
          <p className={s.muted}>{CODEX.maker} counts whole UTC days. Only local logs count toward dashboard totals and CSV exports.</p>
          <RangeEstimate days={report.days} count={dates.length} />
          <DailyRows key={from + "/" + to + "/" + tz} dates={dates} report={report} today={d.generatedAt.slice(0, 10)} />
        </div>
      </details>
    </section>
  );
}

function DailyRows({ dates, report, today }: { dates: string[]; report: Report; today: string }) {
  const [page, setPage] = useState(0);
  const start = page * PAGE;
  const rows = new Map(report.days.map((r) => [r.day, r]));
  const guesses = report.days.some((r) => outside(r) > 0);
  const layout = c.row + (guesses ? " " + c.withEstimate : "");
  const peak = Math.max(1, ...report.days.map((r) => Math.max(r.tokens, r.logged)));
  return (
    <>
      <div aria-hidden className={layout + " " + c.header}>
        <span>Day (UTC)</span><span>{CODEX.maker} total</span><span />
        <span><i className={c.local} />Local logs</span><span><i className={c.extra} />Cloud or other devices</span>
        {guesses && <span>API estimate</span>}
      </div>
      <ul>
        {dates.slice(start, start + PAGE).map((day) => {
          const r = rows.get(day);
          return (
            <li key={day} className={layout}>
              <div className={c.date}>
                <time dateTime={day}>{dayLabel(day)}</time>
                {day === today && <small>Today · partial</small>}
              </div>
              {r ? (
                <>
                  <div className={c.total}><span>{CODEX.maker} total</span><strong>{int(r.tokens)}</strong></div>
                  <div className={c.bar} aria-hidden>
                    <i className={c.local} style={{ width: r.logged * 100 / peak + "%" }} />
                    <i className={c.extra} style={{ width: outside(r) * 100 / peak + "%" }} />
                  </div>
                  <div className={c.logged}>
                    <span><i className={c.local} />Local logs</span>{int(r.logged)}
                    {r.logged > r.tokens && <small>Above total</small>}
                  </div>
                  <div className={c.other}><span><i className={c.extra} />Cloud or other devices</span>{int(outside(r))}</div>
                  <DayEstimate row={r} />
                </>
              ) : (
                <small className={c.missing}>{report.since && day < report.since
                  ? "Before first total on " + dayLabel(report.since) : "Total not reported"}</small>
              )}
            </li>
          );
        })}
      </ul>
      {dates.length > PAGE && (
        <nav aria-label="Daily token pages" className={s.row + " " + c.pages}>
          <button type="button" className={s.link} disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft size={16} />Newer</button>
          <small role="status">{start + 1}–{Math.min(start + PAGE, dates.length)} of {dates.length} days</small>
          <button type="button" className={s.link} disabled={start + PAGE >= dates.length} onClick={() => setPage(page + 1)}>Older<ChevronRight size={16} /></button>
        </nav>
      )}
    </>
  );
}
