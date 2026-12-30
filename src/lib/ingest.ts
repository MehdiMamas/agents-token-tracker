// Upload ingest: validate and clamp the plugin's JSON (normalize), then store it idempotently (upsert).
import { backfillResets, detectResets, prevWeekly } from "./limits";
import { query, withTx } from "./db";
import { BadRequest } from "./errors";
import { isWindowName, type Snapshot } from "./limit-math";
import { assertPcOwner, isCiPc } from "./pc-owner";
import { costUsd, modelTier } from "./pricing";
import { counts, cut, int, list, optCounts, optInt, reqStr, str, ts, type Obj } from "./validate";

export { BadRequest };

const ACCOUNT = /^[0-9a-f]{16,64}$/;
const WAKE = new Set(["user", "task-notification", "idle", "teammate", "system"]);
const END_STATES = new Set(["done", "failed", "abandoned", "needs-user"]);
const ROLES = new Set(["user", "assistant", "tool", "note"]);
const KINDS = new Set(["turn", "worker", "agent", "escalation", "outcome"]);
const CHAT_TURN_CHARS = 65_536;
const MAX = { messages: 5000, sessions: 5000, turns: 20_000, chat_turns: 2000, limits: 100, limit_checks: 100, router_events: 1000 };

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const nums = (v: unknown, max: number, ok: (n: number) => boolean) =>
  Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && ok(x)).slice(0, max) : null;
export const wakeSource = (v: unknown) => (typeof v === "string" && WAKE.has(v) ? v : null);
export function issueRef(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, 200);
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+$/.test(s) ? s : null;
}
export function epoch(v: unknown, field: string): string {
  const n = v === null || v === "" ? NaN : Number(v);
  if (!Number.isFinite(n) || n < 1.5e9 || n > 4.2e9) throw new BadRequest(`bad ${field}`);
  return new Date(Math.round(n) * 1000).toISOString();
}
/** One SQL statement must not touch a row twice: the last row per key wins, in first-seen order. */
function dedupe<T>(rows: T[], key: (r: T) => string): T[] {
  const m = new Map<string, T>();
  for (const r of rows) m.set(key(r), r);
  return [...m.values()];
}

function chatTurn(c: Obj) {
  const items = c.items;
  if (!Array.isArray(items)) throw new BadRequest("chat items must be a list");
  if (items.length > 5000) throw new BadRequest("too many chat items");
  const out: { role: string; text: string; ts: string | null }[] = [];
  let chars = 0;
  for (const it of items) {
    if (!isObj(it)) throw new BadRequest("bad chat item");
    if (typeof it.role !== "string" || !ROLES.has(it.role)) throw new BadRequest("unknown chat role");
    if (typeof it.text !== "string") throw new BadRequest("chat item text must be a string");
    const text = cut(it.text, it.role === "tool" ? 200 : 20_000);
    if (!text) continue;
    if (chars + text.length > CHAT_TURN_CHARS) break;
    chars += text.length;
    out.push({ role: it.role, text, ts: ts(it.ts) });
  }
  const first = items.find(isObj);
  return { session_id: reqStr(c.session_id, "session_id"), turn: int(c.turn), ts: ts(c.ts) ?? ts(first?.ts), items: out, chars };
}

// shortcut: the per-field text caps (20/40/60/100/200) are assigned by field kind, golden settles them
function routerEvent(e: Obj) {
  if (typeof e.kind !== "string" || !KINDS.has(e.kind)) throw new BadRequest("unknown router event kind");
  const at = ts(e.ts);
  if (!at) throw new BadRequest("bad router event ts");
  return {
    kind: e.kind, ts: at, session_id: reqStr(e.session_id, "session_id", 100), turn: int(e.turn),
    role: str(e.role, 20), tier: str(e.tier, 20), stated_tier: str(e.stated_tier, 20),
    model: str(e.model, 100), requested_model: str(e.requested_model, 100), classifier_model: str(e.classifier_model, 100),
    reason: str(e.reason, 80), skipped: e.skipped === true, skip_reason: str(e.skip_reason, 80),
    subagent_type: str(e.subagent_type, 60), template: str(e.template, 60), esc_rule: str(e.esc_rule, 60),
    esc_from: str(e.esc_from, 40), esc_to: str(e.esc_to, 40), esc_step: e.esc_step === null || e.esc_step === undefined ? null : int(e.esc_step),
    job_id: str(e.job_id, 100), child_agent_id: str(e.child_agent_id, 100), child_session: str(e.child_session, 200), parent_session: str(e.parent_session, 200),
    state: str(e.state, 40), end_state: str(e.end_state, 40), turn_reason: str(e.turn_reason, 100), pr_url: str(e.pr_url, 200),
    tool_calls: optInt(e.tool_calls), tool_errors: optInt(e.tool_errors), duration_ms: optInt(e.duration_ms),
    prs: nums(e.prs, 20, Number.isInteger),
  };
}

function message(m: Obj) {
  const usage = {
    input_tokens: int(m.input_tokens), output_tokens: int(m.output_tokens), cache_read_tokens: int(m.cache_read_tokens),
    cache_write_tokens: int(m.cache_write_tokens), cache_write_5m_tokens: int(m.cache_write_5m_tokens), cache_write_1h_tokens: int(m.cache_write_1h_tokens),
    thinking_tokens: int(m.thinking_tokens), web_search_requests: int(m.web_search_requests), web_fetch_requests: int(m.web_fetch_requests),
  };
  const model = str(m.model, 100), speed = str(m.speed, 20);
  return {
    message_id: reqStr(m.message_id, "message_id"), session_id: reqStr(m.session_id, "session_id"), ts: ts(m.ts),
    model, model_tier: modelTier(model), turn: int(m.turn), category: str(m.category, 100), detail: str(m.detail, 40),
    agent_kind: str(m.agent_kind, 20), subagent_type: str(m.subagent_type, 60), wake_source: wakeSource(m.wake_source), speed,
    project: str(m.project), branch: str(m.branch), is_subagent: m.is_subagent === true,
    ...usage, cost_usd: costUsd(model, { ...usage, speed }),
  };
}

function session(s: Obj, rules: number | null) {
  const ended = Number(s.sm_ended_at);
  return {
    session_id: reqStr(s.session_id, "session_id"), parent_session_id: str(s.parent_session_id), project: str(s.project), branch: str(s.branch),
    first_ts: ts(s.first_ts), last_ts: ts(s.last_ts), is_subagent: s.is_subagent === true, agent_kind: str(s.agent_kind, 20),
    subagent_type: str(s.subagent_type, 60), tools: counts(s.tools), category: str(s.category, 100), message_count: int(s.message_count),
    rules_version: rules, corrections: Math.min(int(s.corrections), 10_000), errors: optCounts(s.errors),
    interrupts: optInt(s.interrupts), rejections: optInt(s.rejections), wait_user_s: optInt(s.wait_user_s), wait_ci_s: optInt(s.wait_ci_s),
    first_prompt: str(s.first_prompt, 400), title: str(s.title), issue: issueRef(s.issue),
    sm_parent: str(s.sm_parent), sm_depth: s.sm_depth === null || s.sm_depth === undefined ? null : Math.min(int(s.sm_depth), 20),
    sm_name: str(s.sm_name), sm_model: str(s.sm_model, 100), sm_end_state: typeof s.sm_end_state === "string" && END_STATES.has(s.sm_end_state) ? s.sm_end_state : null,
    sm_end_reason: str(s.sm_end_reason), sm_tool_calls: optInt(s.sm_tool_calls), sm_prs: nums(s.sm_prs, 50, (n) => Number.isInteger(n) && n > 0),
    sm_ended_at: Number.isFinite(ended) && ended > 0 && ended <= 8.64e15 ? new Date(ended).toISOString() : null,
  };
}

function limitRow(l: Obj) {
  if (typeof l.window !== "string" || !isWindowName(l.window)) throw new BadRequest("unknown limit window");
  const pct = l.used_pct === null || l.used_pct === "" ? NaN : Number(l.used_pct);
  if (!Number.isFinite(pct)) throw new BadRequest("missing used_pct");
  return { window_name: l.window, used_pct: Math.min(100, Math.max(0, pct)), resets_at: epoch(l.resets_at, "resets_at"), captured_at: epoch(l.captured_at, "captured_at") };
}

export function normalize(person: string, body: unknown, opts: { allowCi?: boolean } = {}) {
  void person;
  if (!isObj(body)) throw new BadRequest("body must be a JSON object");
  const pc = reqStr(body.pc, "pc", 100);
  if (isCiPc(pc) && !opts.allowCi) throw new BadRequest("pc names starting with ci: are reserved for CI uploads");
  const rules = int(body.rules_version) || null;
  const account = typeof body.account === "string" && ACCOUNT.test(body.account) ? body.account : null;
  const lists = (k: keyof typeof MAX) => list(body[k], k, MAX[k]);
  const checks = lists("limit_checks").map(limitRow);
  if (checks.length && !account) throw new BadRequest("limit checks require an account");
  return {
    pc, rules_version: rules, account, client_version: str(body.client_version, 40),
    email: account ? str(body.account_email) : null, name: account ? str(body.account_name) : null, organization: account ? str(body.account_org) : null, plan: account ? str(body.account_plan, 20) : null,
    messages: dedupe(lists("messages").map(message), (m) => m.message_id),
    sessions: dedupe(lists("sessions").map((s) => session(s, rules)), (s) => s.session_id),
    turns: dedupe(lists("turns").map((t) => ({ session_id: reqStr(t.session_id, "session_id"), turn: int(t.turn), tools: counts(t.tools), category: str(t.category, 100), errors: optCounts(t.errors), interrupts: optInt(t.interrupts), rejections: optInt(t.rejections) })), (t) => `${t.session_id}|${t.turn}`),
    chat_turns: dedupe(lists("chat_turns").map(chatTurn).filter((c) => c.items.length), (c) => `${c.session_id}|${c.turn}`),
    limits: dedupe(lists("limits").map(limitRow), (l) => `${l.window_name}|${l.captured_at}`),
    ...(checks.length ? { limit_checks: checks } : {}),
    router_events: dedupe(lists("router_events").map(routerEvent), (e) => `${e.session_id}|${e.ts}|${e.kind}`),
  };
}
export type Normalized = ReturnType<typeof normalize>;

const rs = (cols: string) => `jsonb_to_recordset($1::jsonb) as r(${cols})`;
const LIMIT_FIELDS = "window_name text, used_pct float8, resets_at timestamptz, captured_at timestamptz";
const USAGE = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cache_write_5m_tokens", "cache_write_1h_tokens", "thinking_tokens", "web_search_requests", "web_fetch_requests", "speed", "cost_usd"];
// output + input + cache-read decides which snapshot of a re-seen message wins; cache writes stay out so a compaction can shrink it
const BIGGER = `(excluded.output_tokens + excluded.input_tokens + excluded.cache_read_tokens > messages.output_tokens + messages.input_tokens + messages.cache_read_tokens
  or (excluded.output_tokens + excluded.input_tokens + excluded.cache_read_tokens = messages.output_tokens + messages.input_tokens + messages.cache_read_tokens and excluded.session_id = messages.session_id))`;
const SESSION_FIELDS = ["branch", "turn", "category", "is_subagent", "agent_kind", "detail"];
// A model-router row sent again after Claude Code removed the session's transcript says "unknown": the name stored before stays
const keepProject = (table: string) => `coalesce(nullif(excluded.project, 'unknown'), ${table}.project, excluded.project)`;
const takeIf = (cond: string, cols: string[]) => cols.map((c) => `${c} = case when ${cond} then excluded.${c} else messages.${c} end`).join(", ");

const MSG_TYPES = `message_id text, session_id text, ts timestamptz, model text, model_tier text, turn int, category text, detail text, agent_kind text, subagent_type text, wake_source text, speed text,
  project text, branch text, is_subagent boolean, input_tokens bigint, output_tokens bigint, cache_read_tokens bigint, cache_write_tokens bigint, cache_write_5m_tokens bigint, cache_write_1h_tokens bigint,
  thinking_tokens bigint, web_search_requests int, web_fetch_requests int, cost_usd float8`;
const MSG_COLS = ["message_id", "session_id", "ts", "model", "model_tier", "turn", "category", "detail", "agent_kind", "subagent_type", "wake_source", "project", "branch", "is_subagent", ...USAGE];

const SESS_TYPES = `session_id text, parent_session_id text, project text, branch text, first_ts timestamptz, last_ts timestamptz, is_subagent boolean, agent_kind text, subagent_type text, tools jsonb, category text,
  message_count int, rules_version int, corrections int, errors jsonb, interrupts int, rejections int, wait_user_s int, wait_ci_s int, first_prompt text, title text, issue text, sm_parent text, sm_depth int, sm_name text,
  sm_model text, sm_end_state text, sm_end_reason text, sm_tool_calls int, sm_prs jsonb, sm_ended_at timestamptz`;
const SESS_KEEP = ["parent_session_id", "subagent_type", "errors", "interrupts", "rejections", "wait_user_s", "wait_ci_s", "first_prompt", "title", "issue", "sm_parent", "sm_depth", "sm_name", "sm_model", "sm_end_state", "sm_end_reason", "sm_tool_calls", "sm_prs", "sm_ended_at"];
const SESS_TAKE = ["branch", "category", "message_count", "tools", "rules_version", "is_subagent", "agent_kind"];
const SESS_COLS = ["session_id", "project", ...SESS_KEEP, ...SESS_TAKE, "first_ts", "last_ts", "corrections"];

const RE_COLS = ["kind", "ts", "session_id", "turn", "role", "tier", "stated_tier", "model", "requested_model", "classifier_model", "reason", "skipped", "skip_reason", "subagent_type", "template", "esc_rule", "esc_from", "esc_to", "esc_step",
  "job_id", "child_agent_id", "child_session", "parent_session", "state", "end_state", "turn_reason", "pr_url", "tool_calls", "tool_errors", "duration_ms", "prs"];
const RE_TYPES = "kind text, ts timestamptz, session_id text, turn int, role text, tier text, stated_tier text, model text, requested_model text, classifier_model text, reason text, skipped boolean, skip_reason text, subagent_type text, template text, esc_rule text, esc_from text, esc_to text, esc_step int, job_id text, child_agent_id text, child_session text, parent_session text, state text, end_state text, turn_reason text, pr_url text, tool_calls int, tool_errors int, duration_ms bigint, prs jsonb";

/** The account named in the upload, else the one this PC last reported, else "unknown". Never borrowed from another PC. */
async function resolveAccount(n: Normalized): Promise<string> {
  if (n.account) return n.account;
  const [r] = await query<{ account: string | null }>("select account from pcs where pc = $1", [n.pc], "main");
  return r?.account ?? "unknown";
}

export async function refreshDepartments(): Promise<number> {
  const [r] = await query<{ n: number }>(
    `with c as (select pc, sm_parent as id, count(*)::int as n, coalesce(jsonb_agg(distinct sm_model) filter (where sm_model is not null), '[]'::jsonb) as models
                from sessions where sm_parent is not null group by pc, sm_parent),
          u as (update sessions s set worker_count = c.n, worker_models = c.models from c
                where s.pc = c.pc and s.session_id = c.id and (s.worker_count <> c.n or s.worker_models is distinct from c.models) returning 1)
     select count(*)::int as n from u`, [], "main",
  );
  return r.n;
}

/** Moves what this PC reported before its account was known onto the account. Returns the messages moved. */
async function backfill(pc: string, account: string): Promise<number> {
  const unknown = "(account = 'unknown' or account like 'person:%')";
  const [r] = await query<{ msgs: number; snaps: number; resets: number }>(
    `with m as (update messages set account = $2 where pc = $1 and account is null returning 1),
          s as (update limit_snapshots s set account = $2 where s.pc = $1 and ${unknown.replaceAll("account", "s.account")}
                  and not exists (select 1 from limit_snapshots x where x.account = $2 and x.pc = s.pc and x.window_name = s.window_name and x.captured_at = s.captured_at) returning 1),
          l as (update limit_resets l set account = $2 where l.pc = $1 and ${unknown.replaceAll("account", "l.account")}
                  and not exists (select 1 from limit_resets x where x.account = $2 and x.at = l.at) returning 1)
     select (select count(*) from m)::int as msgs, (select count(*) from s)::int as snaps, (select count(*) from l)::int as resets`,
    [pc, account], "main",
  );
  if (r.snaps + r.resets > 0) await backfillResets(account, true);
  if (r.msgs > 0) await query("update pcs set backfilled_at = now(), backfilled_rows = backfilled_rows + $2 where pc = $1", [pc, r.msgs], "main");
  return r.msgs;
}

/** `otherTool`: the rows belong to an account of a tool other than Claude Code, so the PC's own Claude account and its older rows without an account stay as they are. */
export async function upsert(person: string, n: Normalized, opts: { otherTool?: boolean } = {}) {
  await assertPcOwner(n.pc, person, n.client_version);
  const known = await resolveAccount(n);
  const account = known === "unknown" ? null : known;
  const onlyChecks = n.limit_checks && !n.limits.length && !n.messages.length && !n.sessions.length && !n.turns.length && !n.chat_turns.length && !n.router_events.length;
  const weekly: Snapshot[] = n.limits.map((l) => ({ ...l, account: known, person, pc: n.pc }));
  let prev: Snapshot | null = null;
  if (!opts.otherTool) try { prev = await prevWeekly(known, weekly); } catch (e) { console.error("prevWeekly failed", e instanceof Error ? e.message : e); prev = null; }

  await withTx(async (q) => {
    const put = (sql: string, rows: unknown[], ...extra: unknown[]) => (rows.length ? q(sql, [JSON.stringify(rows), ...extra]) : Promise.resolve([]));
    await put(
      `insert into messages (pc, person, account, ${MSG_COLS.join(", ")}) select $2::text, $3::text, $4::text, ${MSG_COLS.map((c) => `r.${c}`).join(", ")} from ${rs(MSG_TYPES)}
       on conflict (pc, message_id) do update set person = excluded.person, model = excluded.model, model_tier = excluded.model_tier,
         account = coalesce(messages.account, excluded.account), ts = coalesce(messages.ts, excluded.ts),
         wake_source = coalesce(excluded.wake_source, messages.wake_source), subagent_type = coalesce(excluded.subagent_type, messages.subagent_type),
         project = case when messages.session_id = excluded.session_id then ${keepProject("messages")} else messages.project end,
         ${takeIf("messages.session_id = excluded.session_id", SESSION_FIELDS)}, ${takeIf(BIGGER, USAGE)}, updated_at = now()`,
      n.messages, n.pc, person, account,
    );
    await put(
      `insert into sessions (pc, person, ${SESS_COLS.join(", ")}) select $2::text, $3::text, ${SESS_COLS.map((c) => `r.${c}`).join(", ")} from ${rs(SESS_TYPES)}
       on conflict (pc, session_id) do update set first_ts = least(sessions.first_ts, excluded.first_ts), last_ts = greatest(sessions.last_ts, excluded.last_ts),
         corrections = greatest(sessions.corrections, excluded.corrections), project = ${keepProject("sessions")},
         ${SESS_KEEP.map((c) => `${c} = coalesce(excluded.${c}, sessions.${c})`).join(", ")}, ${SESS_TAKE.map((c) => `${c} = excluded.${c}`).join(", ")}, updated_at = now()`,
      n.sessions, n.pc, person,
    );
    await put(
      `insert into turns (pc, session_id, turn, tools, category, errors, interrupts, rejections)
       select $2::text, r.session_id, r.turn, r.tools, r.category, r.errors, r.interrupts, r.rejections from ${rs("session_id text, turn int, tools jsonb, category text, errors jsonb, interrupts int, rejections int")}
       on conflict (pc, session_id, turn) do update set tools = excluded.tools, category = excluded.category, errors = coalesce(excluded.errors, turns.errors),
         interrupts = coalesce(excluded.interrupts, turns.interrupts), rejections = coalesce(excluded.rejections, turns.rejections)`,
      n.turns, n.pc,
    );
    await put(
      `insert into chat_turns (pc, session_id, turn, person, ts, items, chars) select $2::text, r.session_id, r.turn, $3::text, r.ts, r.items, r.chars from ${rs("session_id text, turn int, ts timestamptz, items jsonb, chars int")}
       on conflict (pc, session_id, turn) do update set person = excluded.person, ts = excluded.ts, items = excluded.items, chars = excluded.chars`,
      n.chat_turns, n.pc, person,
    );
    await put(
      `insert into limit_snapshots (account, person, pc, window_name, used_pct, resets_at, captured_at) select $4::text, $3::text, $2::text, r.window_name, r.used_pct, r.resets_at, r.captured_at
       from ${rs(LIMIT_FIELDS)}
       on conflict (account, pc, window_name, captured_at) do update set used_pct = excluded.used_pct, resets_at = excluded.resets_at,
         checked_at = case when limit_snapshots.used_pct = excluded.used_pct and limit_snapshots.resets_at = excluded.resets_at then limit_snapshots.checked_at end`,
      n.limits, n.pc, person, known,
    );
    // Match the last sample at the time of the check. Never insert, relabel, or advance a different reading.
    const updated = await put(
      `with checks as (
         select window_name, used_pct, resets_at, max(captured_at) as at from ${rs(LIMIT_FIELDS)}
         where captured_at < resets_at and captured_at <= now() group by window_name, used_pct, resets_at)
       update limit_snapshots s set checked_at = c.at from checks c
       where s.account = $4 and s.pc = $2 and s.person = $3 and s.window_name = c.window_name
         and s.used_pct = c.used_pct and s.resets_at = c.resets_at and c.at > greatest(s.captured_at, s.checked_at)
         and s.captured_at = (select max(x.captured_at) from limit_snapshots x where x.account = s.account
           and x.pc = s.pc and x.window_name = s.window_name and x.captured_at <= c.at) returning 1`,
      n.limit_checks ?? [], n.pc, person, n.account,
    );
    if (onlyChecks) {
      // Wake conditional dashboard reads without switching the PC's account or touching its usage.
      if (updated.length) {
        if (opts.otherTool) await q("update accounts set last_seen = now() where account = $1", [n.account]);
        else await q("update pcs set last_upload_at = now() where pc = $1 and person = $2 and account = $3", [n.pc, person, n.account]);
      }
      return;
    }
    await put(
      `insert into router_events (pc, person, account, ${RE_COLS.join(", ")}) select $2::text, $3::text, $4::text, ${RE_COLS.map((c) => `r.${c}`).join(", ")} from ${rs(RE_TYPES)}
       on conflict (pc, session_id, ts, kind) do nothing`,
      n.router_events, n.pc, person, account,
    );
    if (n.account) {
      await q(
        `insert into accounts (account, email, display_name, organization, plan) values ($1,$2,$3,$4,$5)
         on conflict (account) do update set email = coalesce(excluded.email, accounts.email), display_name = coalesce(excluded.display_name, accounts.display_name),
           organization = coalesce(excluded.organization, accounts.organization), plan = coalesce(excluded.plan, accounts.plan), last_seen = now()`,
        [n.account, n.email, n.name, n.organization, n.plan],
      );
    }
    const usage = n.messages.length + n.sessions.length + n.turns.length + n.router_events.length > 0;
    await q(
      `insert into pcs (pc, person, client_version, rules_version, account, last_usage_at, last_limits_at)
       values ($1,$2,$3,$4,$5::text, case when $6::boolean then now() end, case when $7::boolean then now() end)
       on conflict (pc) do update set person = case when pcs.pc like 'ci:%' then excluded.person else pcs.person end,
         client_version = coalesce(excluded.client_version, pcs.client_version), rules_version = coalesce(excluded.rules_version, pcs.rules_version), last_upload_at = now(),
         prev_account = case when excluded.account is not null and pcs.account is not null and excluded.account <> pcs.account then pcs.account else pcs.prev_account end,
         account_changed_at = case when excluded.account is not null and pcs.account is not null and excluded.account <> pcs.account then now() else pcs.account_changed_at end,
         account = coalesce(excluded.account, pcs.account),
         last_usage_at = coalesce(excluded.last_usage_at, pcs.last_usage_at), last_limits_at = coalesce(excluded.last_limits_at, pcs.last_limits_at)`,
      [n.pc, person, n.client_version, n.rules_version, opts.otherTool ? null : n.account, usage && !opts.otherTool, n.limits.length > 0 && !opts.otherTool],
    );
  });

  if (n.sessions.some((s) => s.sm_parent)) await refreshDepartments();
  if (weekly.length) {
    // Codex readings come out of logs read in any order, so their reset history is worked out again from all of them.
    try { await (opts.otherTool ? (weekly.some((w) => w.window_name === "seven_day") ? backfillResets(known, true) : 0) : detectResets(known, prev, weekly)); } catch (e) { console.error("detectResets failed", e instanceof Error ? e.message : e); }
  }
  const backfilled = n.account && !opts.otherTool && !onlyChecks ? await backfill(n.pc, n.account) : 0;
  return { messages: n.messages.length, sessions: n.sessions.length, turns: n.turns.length, limits: n.limits.length, router_events: n.router_events.length, backfilled };
}

/** An answer found in the logs of two devices, or sent again after a computer was renamed, stays with the device that sent it first;
 *  a session left with no answer of its own is dropped. `person`: only that person's devices count. */
export async function dropKnownElsewhere(n: Normalized, person?: string): Promise<Normalized> {
  if (!n.messages.length) return n;
  const rows = await query<{ id: string }>(
    "select message_id as id from messages where message_id = any($1::text[]) and pc <> $2 and ($3::text is null or person = $3)", [n.messages.map((m) => m.message_id), n.pc, person ?? null], "main");
  if (!rows.length) return n;
  const known = new Set(rows.map((r) => r.id));
  const messages = n.messages.filter((m) => !known.has(m.message_id));
  const had = new Set(n.messages.map((m) => m.session_id)), has = new Set(messages.map((m) => m.session_id));
  const keep = (r: { session_id: string }) => has.has(r.session_id) || !had.has(r.session_id);
  return { ...n, messages, sessions: n.sessions.filter(keep), turns: n.turns.filter(keep), chat_turns: n.chat_turns.filter(keep) };
}

/** The route's one call: validate, then store. */
export async function ingestUpload(person: string, body: unknown, opts: { allowCi?: boolean } = {}) {
  return upsert(person, await dropKnownElsewhere(normalize(person, body, opts), person));
}
