"use client";
import { useDash } from "@/components/dashboard/state";
import type { DashboardResponse } from "@/lib/dashboard-types";
import type { MachineTool } from "@/lib/machine-tools";
import { toolById } from "@/lib/tools";
import { useCard } from "@/lib/use-card";
import { Head, Loading, PanelError, SHELL } from "./machines-card";

export function ToolStatus({ rows, now, tz }: { rows: MachineTool[]; now: number; tz: string }) {
  const date = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "short", day: "numeric" });
  const stamp = new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
  const time = (at: string | null, fmt = stamp) => at
    ? <time dateTime={at} title={at}>{fmt.format(new Date(at))}</time>
    : <span className="text-muted-foreground">Unknown</span>;
  if (!rows.length) return <p className="text-sm text-muted-foreground">No usage or limit readings yet.</p>;
  return (
    <ul className="divide-y text-sm">
      {rows.map((r) => (
        <li key={JSON.stringify([r.pc, r.tool])} className="grid gap-2 py-2 md:grid-cols-4">
          <div className="min-w-0 wrap-anywhere"><p className="font-medium">{r.pc}</p>{toolById(r.tool)?.name}</div>
          <dl className="grid gap-1 md:contents">
            <div className="flex justify-between gap-2 md:block">
              <dt className="text-muted-foreground">Last usage upload</dt><dd>{time(r.uploaded)}</dd>
            </div>
            <div className="flex justify-between gap-2 md:block">
              <dt className="text-muted-foreground">Last limit reading</dt>
              <dd>{time(r.reading)}{r.reading && now - Date.parse(r.reading) > 3_600_000 &&
                <span className="ml-1 rounded bg-amber-100 px-1 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-300" title="More than an hour old">Old</span>}</dd>
            </div>
            <div className="flex justify-between gap-2 md:block">
              <dt className="text-muted-foreground">Oldest record</dt><dd>{time(r.oldest, date)}</dd>
            </div>
          </dl>
        </li>
      ))}
    </ul>
  );
}

export function MachineTools({ d, now }: { d: DashboardResponse; now: number }) {
  const { tz } = useDash();
  const c = useCard<MachineTool[]>("machine-tools", d, null, tz, false);
  return (
    <section aria-label="Tool activity" className={SHELL}>
      <Head title="Tool activity"><span className="text-xs text-muted-foreground">All visible accounts · All dates · {tz}</span></Head>
      {c.failed ? <PanelError what="tool activity" onRetry={c.reload} /> : !c.data ? <Loading rows={2} /> :
        <ToolStatus rows={c.data} now={now} tz={tz} />}
    </section>
  );
}
