"use client";
import Link from "next/link";
import { Monitor } from "lucide-react";
import { useDash } from "@/components/dashboard/state";
import type { DashboardResponse } from "@/lib/dashboard-types";
import { compact, int } from "@/lib/format";
import { modelName } from "@/lib/model-names";
import { priceFor } from "@/lib/pricing";
import { isUnknownId } from "@/lib/scope";
import type { SessionWire } from "@/lib/session-list";
import { stamp } from "@/lib/spend-format";
import { tabHref } from "@/lib/tabs";
import { SessionDetails } from "./session-details";
import { estimate, ToolMark } from "./summary";
import s from "./usage.module.css";

export function sectionLink(path: string, account: string | null, bucket?: string) {
  const q = new URLSearchParams();
  if (account) q.set("accounts", account);
  if (bucket) q.set("bucket", bucket);
  return tabHref(path, q.toString());
}

export function SessionRows({ rows }: { rows: SessionWire[] }) {
  const { tool, tz } = useDash();
  return (
    <>
      {rows.map((row) => {
        const models = row.models?.map(modelName).join(", ");
        const at = row.last_active && stamp(row.last_active, tz);
        const unknown = !row.models?.length || row.models.some((key) => !priceFor(key));
        const api = estimate(row.cost, row.tokens, unknown);
        return (
          <SessionDetails key={JSON.stringify([row.pc, row.session_id])} row={row}>
            <button type="button" className={s.wide}>
              <span className={s.row}>
                <ToolMark tool={tool} />
                <span title={row.project}>{row.project}{!!row.otherProjects && " +" + row.otherProjects}<small>{tool.name}</small></span>
              </span>
              <span className={s.detail} title={models}>{models || "—"}<small title={row.pc}>{row.pc}</small></span>
              <span title={int(row.tokens) + " tokens"}>
                {compact(row.tokens)}<span className="sr-only"> tokens</span>
                <small>{api}{api === "no price" ? "" : unknown ? " partial est." : " est."}</small>
              </span>
              <span>{at ? <time dateTime={row.last_active!}>{at.slice(-5)}<small>{at.slice(0, -6)}</small></time> : "—"}</span>
            </button>
          </SessionDetails>
        );
      })}
      {!rows.length && <p className={s.pad}>No matching sessions. Try another range or device.</p>}
    </>
  );
}

export function RecentSessions({ d }: { d: DashboardResponse }) {
  const { account } = useDash();
  return (
    <section className={s.card} aria-label="Recent sessions">
      <div className={s.head + " " + s.between}>
        <h2>Recent sessions</h2>
        <Link className={s.link} href={sectionLink("/history", account)}>All sessions →</Link>
      </div>
      <SessionRows rows={d.sessions.latest.filter((row) => !isUnknownId(row.person)).slice(0, 4)} />
    </section>
  );
}

/** Only devices in the filtered usage. Upload times apply across tools. */
export function DeviceSync({ d }: { d: DashboardResponse }) {
  const { account, tz } = useDash();
  const latest = new Map(d.pcs.map((p) => [p.pc, p.last_upload_at]));
  const devices = d.pcUsage ?? [];
  return (
    <section className={s.card + " " + s.pad} aria-label="Device sync">
      <div className={s.between}>
        <h2>Device sync</h2>
        <Link className={s.link} href={sectionLink("/machines", account)}>Details →</Link>
      </div>
      <ul>
        {devices.slice(0, 4).map(({ pc, tokens }) => {
          const at = latest.get(pc);
          return (
            <li key={pc} className={s.between + " " + s.computer}>
              <div className={s.row}>
                <Monitor className="shrink-0" size={23} />
                <div><h3>{pc}</h3><small>{compact(tokens)} tokens in range</small></div>
              </div>
              {at ? <time className={s.muted} dateTime={at} title={at}>{stamp(at, tz)}</time> : <small>Unknown</small>}
            </li>
          );
        })}
      </ul>
      <p className={s.muted + " mt-2"}>{devices.length ? "Last device upload across tools · " + tz : "No devices in this range."}</p>
    </section>
  );
}
