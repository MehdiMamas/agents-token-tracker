// Database schema from blueprint v4 (ErSchema correction table, SpecDb1-9). Column names match the production DB,
// whose data stays. Every statement is idempotent. Order matters: a table, then its alters and indexes, then the backfills.
// Tables created before a column existed get it from the "add column if not exists" lines, so an old DB upgrades in place.

const USAGE_COLUMNS = `
    input_tokens bigint not null default 0,
    output_tokens bigint not null default 0,
    cache_read_tokens bigint not null default 0,
    cache_write_tokens bigint not null default 0,
    cache_write_5m_tokens bigint not null default 0,
    cache_write_1h_tokens bigint not null default 0,
    thinking_tokens bigint not null default 0,
    web_search_requests integer not null default 0,
    web_fetch_requests integer not null default 0,
    speed text`;

const add = (table: string, columns: Record<string, string>) =>
  Object.entries(columns).map(([name, type]) => `alter table ${table} add column if not exists ${name} ${type}`);

export const SCHEMA: string[] = [
  // 1 messages: one row per assistant message per PC
  `create table if not exists messages (
    pc text not null,
    message_id text not null,
    person text not null,
    session_id text not null,
    ts timestamptz,
    model text,
    model_tier text,
    project text,
    branch text,
    turn integer,
    category text,
    is_subagent boolean not null default false,
    agent_kind text,
    ${USAGE_COLUMNS},
    cost_usd double precision not null default 0,
    updated_at timestamptz not null default now(),
    primary key (pc, message_id))`,
  ...add("messages", { wake_source: "text", subagent_type: "text", account: "text", detail: "text" }),
  `create index if not exists messages_ts on messages (ts)`,
  `create index if not exists messages_session on messages (pc, session_id)`,
  `create index if not exists messages_session_id on messages (session_id text_pattern_ops)`,
  `create index if not exists messages_account_ts on messages (account, ts)`,
  `create index if not exists messages_no_account on messages (pc) where account is null`,
  `create index if not exists messages_person_account on messages (person, account)`,
  `create index if not exists messages_project on messages (project) where project is not null`, // select distinct project (junk project names) reads the index only
  `create index if not exists messages_id on messages (message_id)`, // an answer is stored once, whichever device sends it
  `drop index if exists messages_codex_id`, // the same for one tool, until 1.25.2
  `create index if not exists messages_agent_kind_null on messages (pc) where agent_kind is null`,

  // 2 sessions
  `create table if not exists sessions (
    pc text not null,
    session_id text not null,
    person text not null,
    parent_session_id text,
    project text,
    branch text,
    first_ts timestamptz,
    last_ts timestamptz,
    is_subagent boolean not null default false,
    agent_kind text,
    tools jsonb not null default '{}'::jsonb,
    category text,
    message_count integer,
    rules_version integer,
    updated_at timestamptz not null default now(),
    primary key (pc, session_id))`,
  ...add("sessions", {
    first_prompt: "text",
    title: "text",
    subagent_type: "text",
    corrections: "integer not null default 0",
    errors: "jsonb",
    interrupts: "integer",
    rejections: "integer",
    wait_user_s: "integer",
    wait_ci_s: "integer",
    issue: "text",
    sm_parent: "text",
    sm_depth: "integer",
    sm_name: "text",
    sm_model: "text",
    sm_end_state: "text",
    sm_end_reason: "text",
    sm_tool_calls: "integer",
    sm_prs: "jsonb",
    sm_ended_at: "timestamptz",
    worker_count: "integer not null default 0",
    worker_models: "jsonb not null default '[]'::jsonb",
  }),
  `create index if not exists sessions_last_ts on sessions (last_ts desc)`,
  `create index if not exists sessions_agent_kind_null on sessions (pc) where agent_kind is null`,
  `create index if not exists sessions_sm_parent on sessions (sm_parent) where sm_parent is not null`,

  // 3 turns
  `create table if not exists turns (
    pc text not null,
    session_id text not null,
    turn integer not null,
    tools jsonb not null default '{}'::jsonb,
    category text,
    primary key (pc, session_id, turn))`,
  ...add("turns", { errors: "jsonb", interrupts: "integer", rejections: "integer" }),

  // 4 chat_turns (only when the owner opted into share_chats)
  `create table if not exists chat_turns (
    pc text not null,
    session_id text not null,
    turn integer not null,
    person text not null,
    ts timestamptz,
    items jsonb not null,
    chars integer not null,
    primary key (pc, session_id, turn))`,

  // 5 pcs
  `create table if not exists pcs (
    pc text primary key,
    person text not null,
    client_version text,
    rules_version integer,
    last_upload_at timestamptz not null default now())`,
  ...add("pcs", {
    account: "text",
    last_usage_at: "timestamptz",
    last_limits_at: "timestamptz",
    prev_account: "text",
    account_changed_at: "timestamptz",
    backfilled_at: "timestamptz",
    backfilled_rows: "integer not null default 0",
  }),

  // 6 accounts (Claude and Codex accounts, not logins; see accounts-shared.ts for telling them apart)
  `create table if not exists accounts (
    account text primary key,
    email text,
    display_name text,
    organization text,
    first_seen timestamptz not null default now(),
    last_seen timestamptz not null default now())`,
  ...add("accounts", { plan: "text" }),

  // 7 limit_snapshots
  `create table if not exists limit_snapshots (
    account text not null,
    person text not null,
    pc text not null,
    window_name text not null,
    used_pct double precision not null,
    resets_at timestamptz not null,
    captured_at timestamptz not null,
    primary key (account, pc, window_name, captured_at))`,
  ...add("limit_snapshots", { checked_at: "timestamptz" }), // a later check of the same reading, never a new graph point
  `create index if not exists limit_snapshots_latest on limit_snapshots (account, window_name, captured_at desc)`,

  // 8 limit_resets (not unique on purpose: events within 10 minutes are merged in code)
  `create table if not exists limit_resets (
    account text not null,
    at timestamptz not null,
    source text not null check (source in ('scheduled', 'early', 'manual')),
    old_resets_at timestamptz,
    new_resets_at timestamptz,
    pc text,
    created_at timestamptz not null default now())`,
  ...add("limit_resets", {
    marked: "boolean not null default false",
    dismissed: "boolean not null default false",
    took_bank: "boolean not null default false",
    upgraded_from_scheduled: "boolean not null default false",
  }),
  `create index if not exists limit_resets_account_at on limit_resets (account, at)`,

  // 9 limit_banks
  `create table if not exists limit_banks (
    account text primary key,
    available integer not null default 0 check (available between 0 and 9),
    updated_at timestamptz not null default now(),
    updated_by text,
    backfilled_resets_at timestamptz)`,

  // 10 limit_calibrations
  `create table if not exists limit_calibrations (
    account text not null,
    window_name text not null,
    resets_at timestamptz not null,
    cost_per_pct double precision not null,
    tokens_per_pct double precision not null,
    weight double precision not null,
    samples integer not null,
    peak_pct double precision not null,
    computed_at timestamptz not null default now(),
    primary key (account, window_name, resets_at))`,

  // 11 ci_runs
  `create table if not exists ci_runs (
    repo text not null,
    run_id text not null,
    attempt integer not null,
    job text not null,
    workflow text not null,
    pc text not null,
    credential text not null default '',
    person text not null,
    run_url text,
    actor text,
    runner_os text,
    event text,
    started_at timestamptz,
    finished_at timestamptz,
    duration_ms bigint not null default 0,
    num_turns integer not null default 0,
    total_cost_usd double precision not null default 0,
    usage_known boolean not null default true,
    conclusion text,
    models jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now(),
    primary key (repo, run_id, attempt, job))`,
  `create index if not exists ci_runs_started on ci_runs (started_at desc)`,

  // 12 ci_coverage (one row)
  `create table if not exists ci_coverage (
    id integer primary key default 1,
    snapshot jsonb not null,
    scanned_at timestamptz not null default now(),
    check (id = 1))`,

  // 13 open_codes (one-time sign-in links for the tray)
  `create table if not exists open_codes (
    code_hash text primary key,
    sealed text not null,
    expires_at timestamptz not null)`,

  // 14 baselines
  `create table if not exists baselines (
    id bigserial primary key,
    account text,
    name text not null,
    from_day date not null,
    to_day date not null,
    snapshot jsonb not null,
    created_at timestamptz not null default now())`,
  `create index if not exists baselines_account_created on baselines (account, created_at desc)`,

  // 15 people (who may sign in; only the key's SHA-256 is kept)
  `create table if not exists people (
    id text primary key,
    name text not null,
    key_hash text not null unique,
    role text not null default 'member',
    scope text not null default 'all',
    created_at timestamptz not null default now(),
    revoked_at timestamptz)`,

  // View access follows the owner. Removing it also invalidates every browser session.
  `create table if not exists view_keys (
    owner text primary key references people(id) on delete cascade,
    key_hash text not null unique)`,
  `create table if not exists view_sessions (
    session_hash text primary key,
    key_hash text not null references view_keys(key_hash) on delete cascade,
    expires_at timestamptz not null)`,

  // 16 person_accounts (admin override of a scoped person's accounts; mode add | remove)
  `create table if not exists person_accounts (
    person text not null,
    account text not null,
    mode text not null,
    primary key (person, account))`,

  // 17 pr_outcomes
  `create table if not exists pr_outcomes (
    repo text not null,
    number integer not null,
    title text not null default '',
    branch text,
    created_at timestamptz,
    merged_at timestamptz,
    closed_at timestamptz,
    files jsonb not null default '[]'::jsonb,
    first_ci_pass boolean,
    reverted boolean not null default false,
    follow_up_fix boolean not null default false,
    updated_at timestamptz not null default now(),
    primary key (repo, number))`,
  ...add("pr_outcomes", {
    fixed_by: "integer",
    reverted_by: "integer",
    closes: "jsonb not null default '[]'::jsonb",
    review_comments: "integer",
  }),
  `create index if not exists pr_outcomes_merged on pr_outcomes (merged_at desc)`,

  // 18 pr_scan_coverage (one row)
  `create table if not exists pr_scan_coverage (
    id integer primary key default 1 check (id = 1),
    run_id text not null default '',
    started_at timestamptz,
    scanned_at timestamptz not null default now(),
    finished boolean not null default false,
    planned jsonb not null default '[]'::jsonb,
    ok jsonb not null default '[]'::jsonb,
    failed jsonb not null default '[]'::jsonb)`,

  // 19 router_events (written by ingest only)
  `create table if not exists router_events (
    pc text not null,
    session_id text not null,
    ts timestamptz not null,
    kind text not null,
    person text not null,
    account text,
    turn integer not null default 0,
    role text,
    tier text,
    model text,
    requested_model text,
    stated_tier text,
    classifier_model text,
    reason text,
    skipped boolean not null default false,
    skip_reason text,
    subagent_type text,
    template text,
    esc_rule text,
    esc_from text,
    esc_to text,
    esc_step integer,
    created_at timestamptz not null default now(),
    primary key (pc, session_id, ts, kind))`,
  ...add("router_events", {
    job_id: "text",
    child_agent_id: "text",
    child_session: "text",
    parent_session: "text",
    state: "text",
    end_state: "text",
    tool_calls: "integer",
    tool_errors: "integer",
    pr_url: "text",
    prs: "jsonb",
    duration_ms: "bigint",
    turn_reason: "text",
  }),
  `create index if not exists router_events_pr_url on router_events (pr_url) where pr_url is not null`,

  // 20 account_plans
  `create table if not exists account_plans (
    account text primary key,
    plan text not null,
    monthly_usd double precision not null default 0,
    updated_at timestamptz not null default now())`,

  // 21 power_buckets
  `create table if not exists power_buckets (
    pc text not null,
    bucket_start timestamptz not null,
    process text not null,
    department text not null default '',
    watts_avg double precision not null,
    wh double precision not null,
    source text not null,
    updated_at timestamptz not null default now(),
    primary key (pc, bucket_start, process, department, source))`,
  `create index if not exists power_buckets_start on power_buckets (bucket_start desc)`,

  // 22 card_cache (stored dashboard cards; "__warm__" is the warmer's claim row)
  `create table if not exists card_cache (
    key text primary key,
    route text not null,
    person text not null,
    input text not null,
    body text not null,
    computed_at timestamptz not null,
    read_at timestamptz not null,
    refreshing_until timestamptz)`,

  // 24 codex_days (a ChatGPT account's tokens per UTC day as OpenAI counts them, cloud tasks included)
  `create table if not exists codex_days (
    account text not null,
    day date not null,
    tokens bigint not null,
    updated_at timestamptz not null default now(),
    primary key (account, day))`,

  // agent_kind backfill on older rows. Each statement filters on "agent_kind is null", so a rerun matches nothing.
  // Order: subagents first, then the kind the parent sessions row knows, then the rest count as main.
  `update messages set agent_kind = 'subagent' where agent_kind is null and (is_subagent or session_id like '%/%')`,
  `update messages m set agent_kind = s.agent_kind from sessions s
    where m.agent_kind is null and s.agent_kind is not null and s.pc = m.pc and s.session_id = m.session_id`,
  `update sessions set agent_kind = 'subagent' where agent_kind is null and (is_subagent or session_id like '%/%')`,
  `update messages set agent_kind = 'main' where agent_kind is null`,
  `update sessions set agent_kind = 'main' where agent_kind is null`,
];

// 23 schema_version is created after all of SCHEMA (one row, id = 1).
export const SCHEMA_VERSION_DDL = "create table if not exists schema_version (id integer primary key, hash text not null)";

/** Change detector for SCHEMA (cyrb53-style, two 32-bit halves plus length), not a security hash. */
export function schemaHash(): string {
  const text = SCHEMA.join("\n;\n");
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}-${text.length}`;
}
