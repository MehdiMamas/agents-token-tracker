"use client";
import { ArrowRight, ChartColumn, Database, Monitor } from "lucide-react";
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { useDash } from "@/components/dashboard/state";
import type { MachineTool } from "@/lib/machine-tools";
import { toolById, TOOLS } from "@/lib/tools";
import { useReport } from "@/lib/use-report";
import { sectionLink } from "./links";
import { ToolMark } from "./summary";
import i from "./inventory.module.css";
import s from "./usage.module.css";

type Page = "devices" | "sources";
type Report = { rows: MachineTool[]; tz: string };
const minuteClock = (notify: () => void) => {
  const timer = setInterval(notify, 60_000);
  return () => clearInterval(timer);
};

export function Inventory({ page }: { page: Page }) {
  const { data, tz, error, refetch } = useDash();
  if (!data) return error ? <Failed retry={refetch} /> : <Loading />;
  return <Reports page={page} tz={tz} />;
}

function Loading() {
  return <div aria-busy="true" className="h-72 animate-pulse rounded-xl bg-muted" />;
}

function Failed({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className={s.card + " " + s.pad}>
      Could not load device activity. <button type="button" className={s.link} onClick={retry}>Retry</button>
    </div>
  );
}

function Reports({ page, tz }: { page: Page; tz: string }) {
  const { account, viewOnly, lastAt } = useDash();
  // Same viewer-scoped inventory for both pages. No usage totals are combined here.
  const { data, failed, retry } = useReport<MachineTool[]>("/api/machine-tools", lastAt);
  const now = useSyncExternalStore(minuteClock, () => Math.floor(Date.now() / 60_000) * 60_000, () => 0);
  if (!data) return failed ? <Failed retry={retry} /> : <Loading />;
  const rows = data.filter((r) => toolById(r.tool));
  if (!rows.length) return failed ? <Failed retry={retry} /> : <p className={s.card + " " + s.pad}>No usage or limit readings yet.</p>;
  return (
    <>
      {failed && (
        <p role="status" className={i.note + " mb-4"}>
          Update failed. Showing last activity. <button type="button" className={s.link} onClick={retry}>Retry</button>
        </p>
      )}
      {page === "devices" ? <DeviceList rows={rows} tz={tz} account={account} viewOnly={viewOnly} /> :
        <ToolStatus rows={rows} tz={tz} now={now} />}
    </>
  );
}

function Moment({ at, tz, day = false }: { at: string | null; tz: string; day?: boolean }) {
  if (!at) return <>Unknown</>;
  const format = new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: day ? undefined : "short" });
  return <time dateTime={at} title={at}>{format.format(new Date(at)).replace(/\s([AP]M)$/, "\u00a0$1")}</time>;
}

// Input times are UTC ISO strings with millisecond precision. An upload receipt
// and a limit sample are different observations, even when from the same device.
function latest(rows: MachineTool[], key: "uploaded" | "reading") {
  return rows.reduce<string | null>((last, row) => {
    const at = row[key];
    return at && (!last || at > last) ? at : last;
  }, null);
}

export function DeviceList({ rows, tz, account, viewOnly }: Report & { account: string | null; viewOnly: boolean }) {
  const devices = new Map<string, MachineTool[]>();
  for (const row of rows) {
    const group = devices.get(row.pc) ?? [];
    group.push(row);
    devices.set(row.pc, group);
  }
  const ordered = [...devices].map(([pc, entries]) => {
    const upload = latest(entries, "uploaded"), reading = latest(entries, "reading");
    const sample = reading && (!upload || reading > upload);
    return { pc, entries, sample, at: sample ? reading : upload };
  }).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || a.pc.localeCompare(b.pc));
  const count = devices.size === 1 ? "1 device" : devices.size + " devices";
  return (
    <div className={devices.size > 3 ? i.stack + " " + i.many : i.stack}>
      <div className={i.flow}>
        <div><Monitor size={36} /><b>{count}</b><small>Local records</small></div>
        <ArrowRight size={26} aria-hidden />
        <div><Database size={36} /><b>Tracker</b><small>Stored history</small></div>
        <ArrowRight size={26} aria-hidden />
        <div><ChartColumn size={36} /><b>Dashboard</b><small>{viewOnly ? "View only" : "Usage reports"}</small></div>
      </div>
      <div className={i.duo}>
        <section className={s.card + " " + s.pad} aria-label="Reporting devices">
          <h2>Reporting devices</h2>
          <ul>
            {ordered.map(({ pc, entries, sample, at }) => (
              <li key={pc} className={s.computer + " " + s.between}>
                <div className={s.row}>
                  <Monitor size={23} className="shrink-0" />
                  <div><h3>{pc}</h3><small>{entries.map((r) => toolById(r.tool)?.name).join(" · ")}</small></div>
                </div>
                <div className={i.when}>
                  <small>{sample ? "Last limit reading" : "Last usage upload"}</small>
                  <Moment at={at} tz={tz} />
                </div>
              </li>
            ))}
          </ul>
          <p className={s.muted + " mt-2"}>Latest activity on record · {tz}</p>
        </section>
        <section className={s.card + " " + s.pad} aria-label="Latest activity">
          <h2>Latest activity</h2>
          <p className={s.muted + " mt-1"}>Upload times show when the tracker received usage. Reading times come from the tool.</p>
          <dl className={i.note}>
            <div className={s.between}><dt>Usage upload</dt><dd><Moment at={latest(rows, "uploaded")} tz={tz} /></dd></div>
            <div className={s.between}><dt>Limit reading</dt><dd><Moment at={latest(rows, "reading")} tz={tz} /></dd></div>
          </dl>
          <Link href={sectionLink("/sources", account)} className={i.action}>View sources →</Link>
        </section>
      </div>
      <section className={s.card + " " + s.pad}>
        <h2>Private access</h2>
        <p className={s.muted + " mt-1"}>You can see the records available to your sign-in. A view-only key can read usage and limits but cannot open chats or change settings.</p>
        <p className={s.muted + " mt-1"}>These timestamps show the last recorded activity. The tracker can’t confirm whether a device is connected right now.</p>
      </section>
    </div>
  );
}

export function ToolStatus({ rows, now, tz }: Report & { now: number }) {
  return (
    <>
      <section className={s.card} aria-label="Detected tools">
        <div className={s.head}>
          <h2>Detected tools</h2>
          <p className={s.muted + " mt-1"}>Tools appear automatically when a device reports usage or limits. Open a device list for timestamps.</p>
        </div>
        {TOOLS.map((tool) => {
          const entries = rows.filter((row) => row.tool === tool.id);
          if (!entries.length) return null;
          const usage = entries.some((r) => r.uploaded), limits = entries.some((r) => r.reading);
          const oldest = entries.flatMap((r) => r.oldest ? [r.oldest] : []).sort()[0] ?? null;
          return (
            <section key={tool.id} className={i.source} aria-label={tool.name}>
              <h3 className={s.row}><ToolMark tool={tool} />{tool.name}</h3>
              <div>
                <b>{usage && limits ? "Usage and limit readings" : usage ? "Usage records" : "Limit readings"}</b>
                <p className={s.muted + " mt-1"}>Oldest record · <Moment at={oldest} tz={tz} day /></p>
              </div>
              <details>
                <summary>{entries.length} {entries.length === 1 ? "device" : "devices"}</summary>
                <ul>
                  {entries.map((r) => (
                    <li key={r.pc}>
                      <b>{r.pc}</b>
                      <dl>
                        <dt>Last usage upload</dt><dd><Moment at={r.uploaded} tz={tz} /></dd>
                        <dt>Last limit reading</dt>
                        <dd>
                          <Moment at={r.reading} tz={tz} />
                          {r.reading && now - Date.parse(r.reading) > 3_600_000 && <span className={i.aged} title="More than an hour old">Old</span>}
                        </dd>
                        <dt>Oldest record</dt><dd><Moment at={r.oldest} tz={tz} day /></dd>
                      </dl>
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          );
        })}
      </section>
      <p className={i.note}>
        Usage can include token counts, model names, project labels and session details such as titles or first prompts.
        Limit readings include percentages and reset times.
        Chats are stored only when their owner uploads them. View-only access cannot open chats.
      </p>
    </>
  );
}
