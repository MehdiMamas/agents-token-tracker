// Uploads of the tools other than Claude Code. A log is stored in the same tables as a Claude transcript, under its own account: every page
// shows one account at a time, so two tools' figures never meet. The account ids carry the tool's prefix, the answers "<tool id>:<answer id>".
import { monthBounds } from "./account-plan";
import { query } from "./db";
import { BadRequest } from "./errors";
import { normalize, upsert, type Normalized } from "./ingest";
import { windowNameOf } from "./limit-math";
import { accountOf, toolById, type Tool } from "./tools";
import { int, type Obj } from "./validate";

export function normalizeLogs(person: string, body: unknown, tool: Tool): Normalized {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("body must be a JSON object");
  const b = body as Obj;
  if (typeof b.account !== "string" || !/^[0-9a-f]{64}$/.test(b.account)) throw new BadRequest("bad account");
  const limits = Array.isArray(b.limits) ? b.limits.map((l: Obj) => {
    const window = windowNameOf(int(l?.window_minutes));
    if (!window) throw new BadRequest("bad window_minutes");
    return { ...l, window };
  }) : b.limits;
  const n = normalize(person, { ...b, limits, account: accountOf(tool, b.account), router_events: [] });
  if (n.messages.some((m) => !m.message_id.startsWith(`${tool.id}:`))) throw new BadRequest("bad message_id");
  return n;
}

/** An answer found in the logs of two devices stays with the device that sent it first; a session left with no answer of its own is dropped. */
async function dropKnownElsewhere(n: Normalized, tool: Tool): Promise<Normalized> {
  if (!n.messages.length) return n;
  const rows = await query<{ id: string }>(
    `select message_id as id from messages where message_id like '${tool.id}:%' and message_id = any($1::text[]) and pc <> $2`, [n.messages.map((m) => m.message_id), n.pc], "main");
  if (!rows.length) return n;
  const known = new Set(rows.map((r) => r.id));
  const messages = n.messages.filter((m) => !known.has(m.message_id));
  const had = new Set(n.messages.map((m) => m.session_id)), has = new Set(messages.map((m) => m.session_id));
  const keep = (r: { session_id: string }) => has.has(r.session_id) || !had.has(r.session_id);
  return { ...n, messages, sessions: n.sessions.filter(keep), turns: n.turns.filter(keep), chat_turns: n.chat_turns.filter(keep) };
}

export type AccountDay = { day: string; tokens: number };
/** The account's tokens per UTC day as the tool's maker counts them: all devices and cloud tasks, without model or cost. */
export function normalizeDays(body: unknown): AccountDay[] {
  const list = (body as Obj | null)?.account_days;
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > 2000) throw new BadRequest("bad account_days");
  const days = new Map<string, number>();
  for (const d of list as Obj[]) {
    const ms = typeof d?.day === "string" && /^\d{4}-\d\d-\d\d$/.test(d.day) ? Date.parse(`${d.day}T00:00:00Z`) : NaN;
    if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== d.day || !Number.isSafeInteger(d.tokens) || (d.tokens as number) < 0) throw new BadRequest("bad account_days");
    days.set(d.day as string, d.tokens as number);
  }
  return [...days].map(([day, tokens]) => ({ day, tokens }));
}

/** `tool` is what the body names, unless the route itself is one tool's. */
export async function ingestLogs(person: string, body: unknown, tool = toolById((body as Obj | null)?.tool)) {
  if (!tool?.prefix) throw new BadRequest("unknown tool");
  const n = normalizeLogs(person, body, tool), days = normalizeDays(body);
  const done = await upsert(person, await dropKnownElsewhere(n, tool), { otherTool: true });
  if (days.length) {
    await query(`insert into codex_days (account, day, tokens) select $1, r.day, r.tokens from jsonb_to_recordset($2::text::jsonb) as r(day date, tokens bigint)
      on conflict (account, day) do update set tokens = excluded.tokens, updated_at = now()`, [n.account, JSON.stringify(days)], "main");
  }
  return done;
}

const DAY = 86_400_000;
/** This UTC month's tokens that are in the maker's total but in no log: without a model they have no price. */
export async function monthUnpricedTokens(account: string, now: Date): Promise<number> {
  const { days } = await loadAccountDays(account, new Date(monthBounds(now).start).toISOString(), now.toISOString(), now);
  return days.reduce((s, d) => s + Math.max(0, d.tokens - d.logged), 0);
}
export type AccountDays = { days: (AccountDay & { logged: number })[]; since: string | null };
/** The maker's totals of the days a range covers, each next to what the logs hold for that day. It counts whole UTC days, so a day
 *  belongs to the range when at least half of its past hours do; today also belongs to every range that runs up to now. `since` is null while no computer has sent any total. */
export async function loadAccountDays(account: string, from: string, to: string, now: Date): Promise<AccountDays> {
  const rows = await query<{ day: string; tokens: number }>("select to_char(day, 'YYYY-MM-DD') as day, tokens::float8 as tokens from codex_days where account = $1 order by day", [account]);
  const a = Date.parse(from), b = Math.min(Date.parse(to), now.getTime());
  const days = rows.filter((r) => {
    const s = Date.parse(`${r.day}T00:00:00Z`), e = Math.min(s + DAY, now.getTime());
    const today = s + DAY > now.getTime() && b === now.getTime();
    return e > s && b > a && (today || Math.min(e, b) - Math.max(s, a) >= (e - s) / 2);
  });
  if (!days.length) return { days: [], since: rows[0]?.day ?? null };
  const logged = new Map((await query<{ day: string; n: number }>(
    `select to_char(ts at time zone 'UTC', 'YYYY-MM-DD') as day, sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens)::float8 as n from messages
      where account = $1 and ts >= $2::timestamptz and ts < $3::timestamptz group by 1`,
    [account, `${days[0].day}T00:00:00Z`, new Date(Date.parse(`${days[days.length - 1].day}T00:00:00Z`) + DAY).toISOString()])).map((r) => [r.day, r.n]));
  return { days: days.map((d) => ({ ...d, logged: logged.get(d.day) ?? 0 })), since: rows[0].day };
}
