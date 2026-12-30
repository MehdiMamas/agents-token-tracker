// Power uploads: validation and the electricity price (v4 HelperBranches10). The upsert and read SQL belong to the data slice.
import { query } from "./db";
import { BadRequest } from "./errors";
import { type Viewer } from "./scope";
import { sqlTz } from "./tz";

export const RATE_USD_PER_KWH = 0.125;
export const kwhCost = (wh: number, rate = RATE_USD_PER_KWH) => (wh / 1000) * rate;

const BUCKET_MS = 15 * 60_000;
const MAX_ROWS = 500;
const SOURCES = ["estimate", "gpu", "plug"];
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const small = "watts_avg and wh must be small non-negative numbers";
const okNum = (w: number, wh: number) => Number.isFinite(w) && Number.isFinite(wh) && w >= 0 && wh >= 0 && w <= 10_000 && wh <= 2500;

export type PowerRow = { bucket_start: string; process: string; department: string; source: string; watts_avg: number; wh: number };

export function normalizePower(body: unknown): { pc: string; rows: PowerRow[] } {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("body must be a JSON object");
  const b = body as Record<string, unknown>;
  const pc = text(b.pc, 100).trim();
  if (!pc) throw new BadRequest("missing pc");
  if (pc.startsWith("ci:")) throw new BadRequest("pc names starting with ci: are reserved for CI uploads");
  if (!Array.isArray(b.buckets)) throw new BadRequest("buckets must be a list");
  if (b.buckets.length > MAX_ROWS) throw new BadRequest(`at most ${MAX_ROWS} rows per upload`);
  const merged = new Map<string, PowerRow>();
  for (const r of b.buckets as unknown[]) {
    if (!r || typeof r !== "object") throw new BadRequest("bad bucket row");
    const o = r as Record<string, unknown>;
    const t = typeof o.bucket_start === "string" ? Date.parse(o.bucket_start) : NaN;
    if (Number.isNaN(t)) throw new BadRequest("bad bucket_start");
    const process = text(o.process, 100).trim();
    if (!process) throw new BadRequest("missing process");
    const watts_avg = Number(o.watts_avg ?? 0), wh = Number(o.wh ?? 0);
    if (!okNum(watts_avg, wh)) throw new BadRequest(small);
    if (typeof o.source !== "string" || !SOURCES.includes(o.source)) throw new BadRequest("bad source");
    const row: PowerRow = { bucket_start: new Date(Math.floor(t / BUCKET_MS) * BUCKET_MS).toISOString(), process, department: text(o.department, 100).trim(), source: o.source, watts_avg, wh };
    const key = JSON.stringify([row.bucket_start, process, row.department, row.source]);
    const prev = merged.get(key);
    if (!prev) { merged.set(key, row); continue; }
    prev.wh += wh; prev.watts_avg += watts_avg;
    if (!okNum(prev.watts_avg, prev.wh)) throw new BadRequest(small);
  }
  return { pc, rows: [...merged.values()] };
}

const TOP = 10;
/** Today's and the month's Wh per PC, top apps and departments for the month, watts now (v4 SpecSweep3). One query; the viewer sees only PCs they own. */
export async function loadPower(viewer: Viewer | null, person: string, tz: string) {
  const z = sqlTz(tz);
  const own = viewer ? `and p.pc in (select pc from pcs where person = $1)` : "and $1::text is not null";
  const rows = await query<{ pc: string; process: string; department: string; source: string; bucket_start: string; wh: number; watts_avg: number; today: boolean; updated: string }>(
    `select p.pc, p.process, p.department, p.source, p.bucket_start::text as bucket_start, p.wh, p.watts_avg, to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated,
            (p.bucket_start >= date_trunc('day', now() at time zone ${z}) at time zone ${z}) as today
       from power_buckets p
      where p.bucket_start >= date_trunc('month', now() at time zone ${z}) at time zone ${z} ${own}
      order by p.bucket_start, p.pc, p.process`, [person]); // oldest first: equal-Wh apps keep that order (the old app's tie order, seen in golden:ui)
  const pcs = new Map<string, { pc: string; today_wh: number; month_wh: number; last: string; plug: number; other: number; as_of: string }>();
  const apps = new Map<string, number>(), deps = new Map<string, number>();
  for (const r of rows) {
    const p = pcs.get(r.pc) ?? pcs.set(r.pc, { pc: r.pc, today_wh: 0, month_wh: 0, last: "", plug: 0, other: 0, as_of: "" }).get(r.pc)!;
    p.month_wh += r.wh; if (r.today) p.today_wh += r.wh;
    if (r.updated > p.as_of) p.as_of = r.updated;
    const t = Date.parse(r.bucket_start);
    if (t > (p.last ? Date.parse(p.last) : 0)) { p.last = r.bucket_start; p.plug = 0; p.other = 0; }
    if (r.bucket_start === p.last) { if (r.source === "plug") p.plug += r.watts_avg; else p.other += r.watts_avg; }
    if (r.process !== "(idle)" && r.process !== "(other)") apps.set(r.process, (apps.get(r.process) ?? 0) + r.wh);
    if (r.department) deps.set(r.department, (deps.get(r.department) ?? 0) + r.wh);
  }
  const top = (m: Map<string, number>) => [...m].map(([name, wh]) => ({ name, wh })).sort((a, b) => b.wh - a.wh).slice(0, TOP);
  const list = [...pcs.values()].map((p) => ({
    pc: p.pc, watts_now: p.plug > 0 ? p.plug : p.other, as_of: p.as_of, measured: p.plug > 0, today_wh: p.today_wh, month_wh: p.month_wh,
  })).sort((a, b) => (a.pc < b.pc ? -1 : a.pc > b.pc ? 1 : 0));
  return { rate_usd_per_kwh: RATE_USD_PER_KWH, rate_label: "placeholder", pcs: list, apps: top(apps), departments: top(deps) };
}
