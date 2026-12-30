// Limit resets and the bank of claimable resets: the write side (the read side of limit windows lives next to it).
import { withTx, query } from "./db";
import {
  RESET_MERGE_MS, WINDOWS, codexWeeks, windowInfo, bankAfter, buildAccountWindow, buildPastWindow, finishWindow, foldReset, groupWindowInstances, walkConfirmedDrops, walkResets, windowBounds,
  type AccountWindow, type LimitWindowName, type ResetEvent, type ResetSource, type Snapshot, type SpendRow, type WalkedReset,
} from "./limit-math";
import { UNKNOWN_ACCOUNT } from "./accounts-shared";
import { isClaudeAccount } from "./tools";
import { modelKey } from "./model-names";
import { maskPc, maskPerson, ownSql, personFor, pcFor, type Viewer } from "./scope";

const HOUR_MS = 3_600_000;
const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

type Tx = <R = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>;
type Row = ResetEvent & { dismissed: boolean; upgraded: boolean; tookBank: boolean };
export type ResetInput = ResetEvent & Partial<Pick<WalkedReset, "old_resets_at" | "new_resets_at" | "pc">>;
export type RecordChange = "inserted" | "upgraded" | "merged" | "kept";

const lock = (q: Tx, account: string) => q("select pg_advisory_xact_lock(hashtext($1))", [`limit_resets:${account}`]);
const ensureBank = (q: Tx, account: string) => q("insert into limit_banks (account) values ($1) on conflict do nothing", [account]);
const giveBack = (q: Tx, account: string) => q("update limit_banks set available = least(9, available + 1), updated_at = now() where account = $1", [account]);

async function recordIn(q: Tx, account: string, ev: ResetInput, countBank: boolean): Promise<RecordChange> {
  await lock(q, account);
  await ensureBank(q, account);
  const t = new Date(ev.at).toISOString();
  const rows = (await q<{ at: string; source: ResetSource; marked: boolean; dismissed: boolean; upgraded: boolean; took: boolean }>(
    `select ${iso("at")} as at, source, marked, dismissed, upgraded_from_scheduled as upgraded, took_bank as took from limit_resets
     where account = $1 and at between $2::timestamptz - interval '1 hour' and $2::timestamptz + interval '1 hour'`,
    [account, t],
  )).map((r): Row => ({ at: r.at, source: r.source, marked: r.marked, dismissed: r.dismissed, upgraded: r.upgraded, tookBank: r.took }));
  const live = rows.filter((r) => !r.dismissed);
  const { events, change } = foldReset(live, { at: t, source: ev.source, marked: ev.marked });

  let result: RecordChange = change;
  // Only a reset that really took one from the bank (it had one left) gives one back when removed.
  const dis = change === "inserted" && ev.source !== "scheduled"
    ? rows.filter((r) => r.dismissed).sort((a, b) => Math.abs(Date.parse(a.at) - Date.parse(t)) - Math.abs(Date.parse(b.at) - Date.parse(t)))[0] : undefined;
  const counts = countBank && bankAfter(1, ev, change) === 0 && !(dis && ev.source !== "manual");
  const took = counts && (await q("update limit_banks set available = available - 1, updated_at = now() where account = $1 and available > 0 returning 1", [account])).length > 0;
  if (change === "merged" || change === "upgraded") {
    const i = events.findIndex((e, k) => e !== live[k]);
    const before = live[i], after = events[i];
    await q(
      `update limit_resets set source = $3, marked = $4, upgraded_from_scheduled = upgraded_from_scheduled or $5, took_bank = took_bank or $6
       where account = $1 and at = $2::timestamptz and not dismissed`,
      [account, before.at, after.source, !!after.marked, change === "upgraded", change === "upgraded" && took],
    );
  } else if (change === "inserted") {
    if (dis && ev.source !== "manual") result = "kept";
    else if (dis) {
      await q(`update limit_resets set dismissed = false, took_bank = $3, marked = $4 where account = $1 and at = $2::timestamptz and dismissed`, [account, dis.at, took, dis.source === "early"]);
    } else {
      await q(
        "insert into limit_resets (account, at, source, old_resets_at, new_resets_at, pc, took_bank) values ($1,$2,$3,$4,$5,$6,$7)",
        [account, t, ev.source, ev.old_resets_at ?? null, ev.new_resets_at ?? null, ev.pc ?? null, took],
      );
    }
  }
  return result;
}

export const recordReset = (account: string, ev: ResetInput, countBank = true): Promise<RecordChange> =>
  withTx((q) => recordIn(q, account, ev, countBank));

export type RemoveResult = { status: "not_found" } | { status: "not_removable" | "reverted" | "removed"; source: string };
export function removeReset(account: string, atIso: string): Promise<RemoveResult> {
  return withTx(async (q) => {
    await lock(q, account);
    const [r] = await q<{ at: string; source: string; upgraded: boolean; took: boolean }>(
      `select ${iso("at")} as at, source, upgraded_from_scheduled as upgraded, took_bank as took from limit_resets
       where account = $1 and not dismissed and date_trunc('second', at) = date_trunc('second', $2::timestamptz) order by at limit 1`,
      [account, atIso],
    );
    if (!r) return { status: "not_found" };
    if (r.source !== "early" && r.source !== "manual") return { status: "not_removable", source: r.source };
    const where = "account = $1 and at = $2::timestamptz and not dismissed";
    if (r.upgraded) {
      await q(`update limit_resets set source = 'scheduled', upgraded_from_scheduled = false, took_bank = false, marked = false where ${where}`, [account, r.at]);
    } else {
      await q(`update limit_resets set dismissed = true, took_bank = false where ${where}`, [account, r.at]);
    }
    if (r.took) await giveBack(q, account);
    return { status: r.upgraded ? "reverted" : "removed", source: r.source };
  });
}

export async function recentResets(account: string, now: Date) {
  const rows = await query<{ at: string; source: ResetSource; marked: boolean; took: boolean }>(
    `select ${iso("at")} as at, source, marked, took_bank as took from limit_resets
     where account = $1 and not dismissed and at > $2::timestamptz - interval '7 days' and at <= $2::timestamptz order by at`,
    [account, now.toISOString()],
  );
  return rows.map((r) => ({ at: r.at, source: r.source, marked: r.marked, tookBank: r.took }));
}

const SNAP_COLS = `account, person, pc, window_name, used_pct, ${iso("resets_at")} as resets_at, ${iso("captured_at")} as captured_at`;

/** After a rebuild: a deleted reset that had taken from the bank keeps its took_bank if found again, else the bank is given back. */
function keepBank(account: string, took: number[]): Promise<void> {
  return withTx(async (q) => {
    await lock(q, account);
    const live = await q<{ at: string; took: boolean }>(`select ${iso("at")} as at, took_bank as took from limit_resets where account = $1 and not dismissed`, [account]);
    const free = live.filter((r) => !r.took).map((r) => ({ at: r.at, t: Date.parse(r.at) }));
    for (const t of took) {
      const i = free.findIndex((r) => Math.abs(r.t - t) <= RESET_MERGE_MS);
      if (i < 0) { await giveBack(q, account); continue; }
      await q("update limit_resets set took_bank = true where account = $1 and at = $2::timestamptz and not dismissed", [account, free[i].at]);
      free.splice(i, 1);
    }
  });
}

/** A Codex reset found after an unused window counts only when the logs show use in that window; else the reading was still "now + 7 days". */
async function realResets(account: string, events: WalkedReset[]): Promise<WalkedReset[]> {
  if (isClaudeAccount(account)) return events;
  const kept = await Promise.all(events.map(async (e) => {
    if (!e.idle) return true;
    const from = new Date(Date.parse(e.old_resets_at) - 7 * 24 * HOUR_MS - 5 * 60_000).toISOString();
    return (await query("select 1 from messages where account = $1 and ts >= $2::timestamptz and ts < $3::timestamptz limit 1", [account, from, new Date(Date.parse(e.at) - 60_000).toISOString()], "main")).length > 0;
  }));
  return events.filter((_, i) => kept[i]);
}

export async function backfillResets(account: string, rebuild = false): Promise<number> {
  let took: number[] = [];
  if (rebuild) {
    took = await withTx(async (q) => {
      await lock(q, account);
      return (await q<{ at: string; took: boolean }>(
        `delete from limit_resets where account = $1 and source in ('early', 'scheduled') and not marked and not dismissed returning ${iso("at")} as at, took_bank as took`,
        [account],
      )).filter((r) => r.took).map((r) => Date.parse(r.at));
    });
  }
  const snaps = await query<Snapshot>(
    `select ${SNAP_COLS} from (select distinct on (date_trunc('minute', captured_at), resets_at) * from limit_snapshots
       where account = $1 and window_name = 'seven_day' order by date_trunc('minute', captured_at), resets_at, captured_at) s order by captured_at`,
    [account], "main",
  );
  const events = await realResets(account, walkResets(null, snaps));
  for (const e of events) await recordReset(account, e, false);
  if (took.length) await keepBank(account, took);
  await query("insert into limit_banks (account, backfilled_resets_at) values ($1, now()) on conflict (account) do update set backfilled_resets_at = now()", [account], "main");
  return events.length;
}

async function storedPrev(account: string, beforeIso: string): Promise<Snapshot | null> {
  const [r] = await query<Snapshot>(
    `with s as (select * from limit_snapshots where account = $1 and window_name = 'seven_day' and captured_at < $2::timestamptz
         and captured_at > $2::timestamptz - interval '10 days' and resets_at <= captured_at + interval '8 days')
     select ${SNAP_COLS} from s where resets_at >= (select max(resets_at) from s) - interval '1 hour' order by captured_at desc limit 1`,
    [account, beforeIso],
  );
  return r ?? null;
}

type Reading = Pick<Snapshot, "window_name" | "captured_at">;
const weekly = <T extends Reading>(rows: T[]) => rows.filter((r) => r.window_name === "seven_day");

export async function prevWeekly(account: string, rows: Reading[]): Promise<Snapshot | null> {
  const w = weekly(rows);
  if (!w.length) return null;
  return storedPrev(account, new Date(Math.min(...w.map((r) => Date.parse(r.captured_at)))).toISOString());
}

export async function detectResets(account: string, prev: Snapshot | null, rows: Snapshot[]): Promise<number> {
  const w = weekly(rows);
  if (!w.length) return 0;
  const [bank] = await query<{ done: boolean }>("select backfilled_resets_at is not null as done from limit_banks where account = $1", [account], "main");
  if (!bank?.done) return backfillResets(account);
  const events = walkResets(prev, w);
  for (const e of events) await recordReset(account, e, true);
  const from = new Date(Math.min(...w.map((r) => Date.parse(r.captured_at))) - 36 * HOUR_MS).toISOString();
  const stored = await query<Snapshot>(
    `select ${SNAP_COLS} from (select distinct on (date_trunc('minute', captured_at), resets_at) * from limit_snapshots
       where account = $1 and window_name = 'seven_day' and captured_at >= $2::timestamptz order by date_trunc('minute', captured_at), resets_at, captured_at) s order by captured_at`,
    [account, from], "main",
  );
  const drops = walkConfirmedDrops(stored, prev);
  let fresh = 0;
  if (drops.length) {
    const since = new Date(Math.min(...drops.map((d) => Date.parse(d.at))) - HOUR_MS).toISOString();
    const known = (await query<{ at: string }>(`select ${iso("at")} as at from limit_resets where account = $1 and at >= $2::timestamptz`, [account, since], "main")).map((r) => Date.parse(r.at));
    for (const d of drops) {
      if (known.some((k) => Math.abs(k - Date.parse(d.at)) <= RESET_MERGE_MS)) continue;
      await recordReset(account, d, true);
      fresh++;
    }
  }
  return events.length + fresh;
}

export async function getBank(account: string): Promise<number> {
  const [r] = await query<{ available: number }>("select available from limit_banks where account = $1", [account], "main");
  return r?.available ?? 0;
}
export async function setBank(account: string, available: number, by: string): Promise<number> {
  const [r] = await query<{ available: number }>(
    `insert into limit_banks (account, available, updated_by, updated_at) values ($1,$2,$3,now())
     on conflict (account) do update set available = excluded.available, updated_by = excluded.updated_by, updated_at = now() returning available`,
    [account, available, by], "main",
  );
  return r.available;
}

// ---- read side: limit windows per account, the resets list and the bank
const DAY_MS = 86_400_000;
const SNAP = `account, person, pc, window_name, used_pct::float8 used_pct, ${iso("resets_at")} resets_at, ${iso("captured_at")} captured_at`;
const WITH_CHECK = `${SNAP}, ${iso("checked_at")} checked_at`;
type Snap = Snapshot & { checked_at?: string | null };

/** Start of the weekly window: resets_at - 7 days, clipped by an early reset after it, never past resets_at. */
export async function weeklyStart(account: string, resetsAt: string, atIso: string): Promise<string> {
  const [r] = await query<{ at: string | null }>(
    `select ${iso("max(at)")} at from limit_resets where account = $1 and not dismissed and at <= $2::timestamptz`, [account, atIso]);
  const base = Date.parse(resetsAt) - 7 * DAY_MS;
  return new Date(Math.min(Date.parse(resetsAt), Math.max(base, r?.at ? Date.parse(r.at) : -Infinity))).toISOString();
}

/** The weekly reading to trust: drops a stale PC, prefers readings taken since the latest reset, then the newest. */
export async function freshWeekly(account: string, now: Date, withChecks = false): Promise<Snap | null> {
  const [r] = await query<Snap>(
    `with w as (select * from limit_snapshots where account = $1 and window_name = 'seven_day'
                  and resets_at > $2::timestamptz - interval '8 days' and resets_at <= captured_at + interval '8 days'),
          m as (select max(resets_at) mx from w), l as (select max(at) at from limit_resets where account = $1 and not dismissed and at <= $2::timestamptz)
     select ${withChecks ? WITH_CHECK : SNAP} from w, m, l where w.resets_at >= m.mx - interval '1 hour'
     order by (l.at is null or w.captured_at >= l.at) desc, ${withChecks ? "greatest(w.captured_at, w.checked_at) desc," : ""} w.captured_at desc limit 1`, [account, now.toISOString()]);
  return r ?? null;
}

const maskSnap = (v: Viewer | null, s: Snap): Snap => (v?.mode === "own" ? { ...s, person: personFor(v, s.person) ?? "unknown", pc: pcFor(v, s.pc, s.person) } : s);

/** Spend per person, PC and exact model (the row's `tier` holds the model key). */
async function spendRows(account: string, startIso: string, endIso: string, v: Viewer | null): Promise<SpendRow[]> {
  const acct = account === UNKNOWN_ACCOUNT ? "m.account is null" : "m.account = $1";
  const rows = await query<SpendRow>(
    `select ${maskPerson(v)} person, ${maskPc(v)} pc, m.model tier, sum(m.cost_usd)::float8 cost, m.pc like 'ci:%' ci
     from messages m where ${acct} and m.ts between $2::timestamptz and $3::timestamptz${ownSql(v)} group by 1,2,3,5`,
    account === UNKNOWN_ACCOUNT ? [null, startIso, endIso] : [account, startIso, endIso]);
  return rows.map((r) => ({ ...r, tier: modelKey(r.tier) }));
}

/** One AccountWindow per window name; ended windows show no spend. Ignores range and dashboard filters. */
export async function limitsData(account: string, now: Date, v: Viewer | null = null): Promise<AccountWindow[]> {
  const out: AccountWindow[] = [];
  // Claude always has the two windows; a Codex account has the ones its own logs name, which can be other lengths.
  const seen = !isClaudeAccount(account) ? (await query<{ name: string }>("select distinct window_name as name from limit_snapshots where account = $1", [account])).map((r) => windowInfo(r.name)).sort((a, b) => a.seconds - b.seconds) : [];
  for (const w of seen.length ? seen : Object.values(WINDOWS)) {
    let snap: Snap | null;
    if (w.name === "seven_day") snap = await freshWeekly(account, now, true);
    else {
      const rows = await query<Snap>(
        `select ${WITH_CHECK} from limit_snapshots where account = $1 and window_name = $2 and resets_at > $3::timestamptz - interval '8 days'
         order by greatest(captured_at, checked_at) desc, captured_at desc limit 1`, [account, w.name, now.toISOString()]);
      snap = rows[0] ?? null;
    }
    const start = snap ? (w.name === "seven_day" ? await weeklyStart(account, snap.resets_at, snap.captured_at) : undefined) : undefined;
    const live = snap !== null && Date.parse(snap.resets_at) > now.getTime();
    const startIso = start ?? (snap ? new Date(Date.parse(snap.resets_at) - w.seconds * 1000).toISOString() : "");
    const rows = live && snap ? await spendRows(account, startIso, snap.captured_at, v) : [];
    // The last check is for display only. Spend and history still end at the actual sample.
    const window = buildAccountWindow(w.name, snap ? maskSnap(v, snap) : null, rows, now, start);
    if (live && snap?.checked_at) window.checkedAt = snap.checked_at;
    out.push(window);
  }
  return out;
}

/** The newest reported reset time of a window, or null when none is recent enough. */
export async function windowReset(account: string, name: LimitWindowName, now = new Date()): Promise<string | null> {
  const recent = name === "seven_day" ? "8 days" : "1 day";
  const [r] = await query<{ at: string }>(
    `select ${iso("resets_at")} at from limit_snapshots where account = $1 and window_name = $2 and resets_at <= captured_at + interval '8 days'
       and resets_at > $3::timestamptz - interval '${recent}' order by captured_at desc limit 1`, [account, name, now.toISOString()]);
  return r?.at ?? null;
}
export const weekReset = (account: string, now = new Date()) => windowReset(account, "seven_day", now);

/** The reset list (live rows, oldest first, last 200 days). */
export async function listResets(account: string, now: Date) {
  return query<{ at: string; source: ResetSource; marked: boolean; took_bank: boolean; upgraded_from_scheduled: boolean }>(
    `select ${iso("at")} at, source, marked, took_bank, upgraded_from_scheduled from limit_resets
     where account = $1 and not dismissed and at > $2::timestamptz - interval '200 days' order by at`, [account, now.toISOString()]);
}

/** Reset-to-reset weekly windows (newest first) with spend per tier, peak and last %, merged PRs; one query per part, not per window. */
export async function limitWindows(account: string, now: Date, v: Viewer | null = null, n = 8) {
  const [events, fresh, [first], banked] = await Promise.all([
    listResets(account, now), freshWeekly(account, now),
    query<{ at: string | null }>(`select ${iso("min(captured_at)")} at from limit_snapshots where account = $1 and window_name = 'seven_day'`, [account]),
    getBank(account),
  ]);
  const bounds = windowBounds(events, fresh?.resets_at ?? null, first?.at ?? null, now, n, !isClaudeAccount(account));
  if (!bounds.length) return { account, banked, windows: [] as ReturnType<typeof finishWindow>[], current: null, resets: events };
  const lo = bounds[bounds.length - 1].start, hi = bounds[0].end;
  const acct = account === UNKNOWN_ACCOUNT ? "m.account is null" : "m.account = $1";
  const args = (account === UNKNOWN_ACCOUNT ? [null] : [account]) as unknown[];
  // A scoped viewer's merged PRs are those whose url ends a pr_url on one of their router_events within a day of the range; the match runs in SQL.
  const mine = v ? ` and exists (select 1 from router_events e where e.person = $3 and e.pr_url is not null and e.ts >= $1::timestamptz - interval '1 day' and e.ts < $2::timestamptz + interval '1 day'
       and lower(right(e.pr_url, length(o.repo) + length(o.number::text) + 7)) = lower('/' || o.repo || '/pull/' || o.number))` : "";
  const [spend, snaps, prs] = await Promise.all([
    query<{ ts: string; tier: string; cost: number }>(
      `select ${iso("m.ts")} ts, coalesce(m.model_tier, 'other') tier, m.cost_usd::float8 cost from messages m
       where ${acct} and m.ts >= $2::timestamptz and m.ts < $3::timestamptz${ownSql(v)}`, [...args, lo, hi]),
    query<{ used_pct: number; resets_at: string; captured_at: string }>(
      `select used_pct::float8, ${iso("resets_at")} resets_at, ${iso("captured_at")} captured_at from limit_snapshots
       where account = $1 and window_name = 'seven_day' and captured_at >= $2::timestamptz and captured_at <= $3::timestamptz order by captured_at`, [account, lo, hi]),
    query<{ at: string }>(
      `select ${iso("o.merged_at")} at from pr_outcomes o where o.merged_at >= $1::timestamptz and o.merged_at < $2::timestamptz${mine}`,
      v ? [lo, hi, v.id] : [lo, hi]),
  ]);
  const windows = bounds.map((b) => {
    const s = Date.parse(b.start), e = Date.parse(b.end);
    const byTier: Record<string, number> = {};
    for (const r of spend) { const t = Date.parse(r.ts); if (t >= s && t < e) byTier[r.tier] = (byTier[r.tier] ?? 0) + r.cost; }
    const inside = snaps.filter((x) => Date.parse(x.captured_at) >= s && Date.parse(x.captured_at) < e);
    const newest = Math.max(0, ...inside.map((x) => Date.parse(x.resets_at)));
    const kept = inside.filter((x) => Date.parse(x.resets_at) >= newest - HOUR_MS);
    const merged = prs.filter((p) => { const t = Date.parse(p.at); return t >= s && t < e; }).length;
    return finishWindow(b, { byTier, peak: kept.length ? Math.max(...kept.map((x) => x.used_pct)) : null, last: kept.length ? kept[kept.length - 1].used_pct : null, merged });
  });
  const head = windows[0], cur = head?.live && fresh ? { pct: fresh.used_pct, start: head.start, resetsAt: fresh.resets_at.replace(".000Z", "Z"), capturedAt: fresh.captured_at } : null;
  return { account, banked, windows, current: cur, resets: events };
}

// ---- past windows: raw reports grouped into windows, one past window in detail, and the reset times inside a range
const LEN_S = { five_hour: 5 * 3600, seven_day: 7 * 86400 } as const;
// A snapshot's window start: resets_at - length, clipped by the latest live weekly reset at or before the capture (a correlated lookup on the small limit_resets table).
const WSTART = (name: LimitWindowName) => name === "seven_day"
  ? `greatest(s.resets_at - interval '${LEN_S.seven_day} seconds', coalesce((select max(r.at) from limit_resets r where r.account = s.account and not r.dismissed and r.at <= s.captured_at), '-infinity'::timestamptz))`
  : `(s.resets_at - interval '${LEN_S.five_hour} seconds')`;

/** Ended windows whose reset falls in [since, until] (until never past now), one per window instance with its peak; newest first. */
export async function limitHistory(account: string, name: LimitWindowName, sinceIso: string, untilIso: string, now: Date, v: Viewer | null = null): Promise<ReturnType<typeof groupWindowInstances>> {
  const until = Date.parse(untilIso) < now.getTime() ? untilIso : now.toISOString();
  if (name === "seven_day" && !isClaudeAccount(account)) {
    const [seen, resets] = await Promise.all([
      query<{ resets_at: string; captured_at: string; used_pct: number; pc: string; person: string; peak: number }>(
        `select distinct on (date_trunc('minute', s.resets_at + interval '30 seconds')) ${iso("s.resets_at")} resets_at, ${iso("s.captured_at")} captured_at, s.used_pct::float8 used_pct, s.pc, s.person,
           (max(s.used_pct) over (partition by date_trunc('minute', s.resets_at + interval '30 seconds')))::float8 peak
         from limit_snapshots s where s.account = $1 and s.window_name = 'seven_day' and s.captured_at >= $2::timestamptz - interval '8 days' and s.captured_at <= $3::timestamptz
           and s.resets_at <= s.captured_at + interval '8 days'
         order by date_trunc('minute', s.resets_at + interval '30 seconds'), s.captured_at desc`, [account, sinceIso, until]),
      listResets(account, now),
    ]);
    return codexWeeks(seen.map((r) => ({ ...r, pc: pcFor(v, r.pc, r.person) })), resets.map((r) => r.at), sinceIso, new Date(until));
  }
  const rows = await query<{ resets_at: string; captured_at: string; used_pct: number; pc: string; person: string; peak: number; start: string }>(
    `select * from (
       select distinct on (date_trunc('minute', s.resets_at + interval '30 seconds'), ${WSTART(name)}, s.pc)
         ${iso("s.resets_at")} resets_at, ${iso("s.captured_at")} captured_at, s.used_pct::float8 used_pct, s.pc, s.person,
         (max(s.used_pct) over (partition by date_trunc('minute', s.resets_at + interval '30 seconds'), ${WSTART(name)}, s.pc))::float8 peak,
         ${iso(WSTART(name))} start, s.resets_at rts, max(s.resets_at) over (partition by ${WSTART(name)}) newest
       from limit_snapshots s
       where s.account = $1 and s.window_name = $2 and s.resets_at >= $3::timestamptz and s.resets_at <= $4::timestamptz
         and s.resets_at <= s.captured_at + interval '8 days' and s.captured_at >= $3::timestamptz - interval '8 days'
       order by date_trunc('minute', s.resets_at + interval '30 seconds'), ${WSTART(name)}, s.pc, s.captured_at desc) t
     where rts >= newest - interval '1 hour' order by resets_at desc limit 5000`, [account, name, sinceIso, until]);
  const masked = rows.map((r) => ({ ...r, pc: pcFor(v, r.pc, r.person) }));
  return groupWindowInstances(masked, name, now);
}

/** One ended window in detail: the newest report whose reset is within an hour of endIso (and, with startIso, whose start is too), with its spend. */
export async function pastWindowDetail(account: string, name: LimitWindowName, endIso: string, v: Viewer | null, now: Date, startIso?: string, part = false) {
  const [snap] = await query<Snap & { start: string }>(
    `select s.account, s.person, s.pc, s.window_name, s.used_pct::float8 used_pct, ${iso("s.resets_at")} resets_at, ${iso("s.captured_at")} captured_at,
       ${iso(WSTART(name))} start
     from limit_snapshots s where s.account = $1 and s.window_name = $2
       and ${part ? `s.captured_at between $4::timestamptz - interval '1 hour' and $3::timestamptz and ${WSTART(name)} between $4::timestamptz - interval '1 hour' and $3::timestamptz`
        : `s.resets_at between $3::timestamptz - interval '1 hour' and $3::timestamptz + interval '1 hour'`}
       and ${part ? "true" : startIso ? `${WSTART(name)} between $4::timestamptz - interval '1 hour' and $4::timestamptz + interval '1 hour'` : "s.resets_at <= $4::timestamptz"}
     order by s.captured_at desc limit 1`,
    [account, name, endIso, startIso ?? now.toISOString()]);
  if (!snap) return null;
  const rows = await spendRows(account, snap.start, snap.captured_at, v);
  const { start, ...plain } = snap;
  return buildPastWindow(name, maskSnap(v, plain), rows, start);
}

/** ISO times of the early and manual resets in [from - 1h, to + 1h], oldest first. A Codex window starts at its first use, so its planned resets fall inside a past week too; near the week's edges they are the edge. */
export async function weekResets(account: string, fromIso: string, toIso: string): Promise<string[]> {
  const rows = await query<{ at: string }>(
    `select ${iso("at")} at from limit_resets where account = $1 and not dismissed and (source in ('early','manual') or ($4 and at between $2::timestamptz + interval '2 hours' and $3::timestamptz - interval '2 hours'))
       and at > $2::timestamptz - interval '1 hour' and at < $3::timestamptz + interval '1 hour' order by at`, [account, fromIso, toIso, !isClaudeAccount(account)]);
  return rows.map((r) => r.at);
}
