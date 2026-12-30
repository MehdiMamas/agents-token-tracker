-- Old (pre-rebuild) schema DDL, extracted from src/lib/db.ts at tag pre-rebuild. Statements are separated by a line with only "--;--".
create table if not exists messages (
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
    
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  cache_write_5m_tokens bigint not null default 0,
  cache_write_1h_tokens bigint not null default 0,
  thinking_tokens bigint not null default 0,
  web_search_requests integer not null default 0,
  web_fetch_requests integer not null default 0,
  speed text,
    cost_usd double precision not null default 0,
    updated_at timestamptz not null default now(),
    primary key (pc, message_id))
--;--
create index if not exists messages_ts on messages (ts)
--;--
create index if not exists messages_session on messages (pc, session_id)
--;--
create index if not exists messages_session_id on messages (session_id text_pattern_ops)
--;--
create table if not exists sessions (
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
    primary key (pc, session_id))
--;--
create index if not exists sessions_last_ts on sessions (last_ts desc)
--;--
create table if not exists turns (
    pc text not null,
    session_id text not null,
    turn integer not null,
    tools jsonb not null default '{}'::jsonb,
    category text,
    primary key (pc, session_id, turn))
--;--
alter table sessions add column if not exists first_prompt text
--;--
alter table sessions add column if not exists title text
--;--
alter table messages add column if not exists wake_source text
--;--
alter table messages add column if not exists subagent_type text
--;--
alter table sessions add column if not exists subagent_type text
--;--
alter table sessions add column if not exists corrections integer not null default 0
--;--
alter table sessions add column if not exists errors jsonb
--;--
alter table sessions add column if not exists interrupts integer
--;--
alter table sessions add column if not exists rejections integer
--;--
alter table sessions add column if not exists wait_user_s integer
--;--
alter table sessions add column if not exists wait_ci_s integer
--;--
alter table turns add column if not exists errors jsonb
--;--
alter table turns add column if not exists interrupts integer
--;--
alter table turns add column if not exists rejections integer
--;--
create table if not exists chat_turns (
    pc text not null,
    session_id text not null,
    turn integer not null,
    person text not null,
    ts timestamptz,
    items jsonb not null,
    chars integer not null,
    primary key (pc, session_id, turn))
--;--
create table if not exists pcs (
    pc text primary key,
    person text not null,
    client_version text,
    rules_version integer,
    last_upload_at timestamptz not null default now())
--;--
alter table messages add column if not exists account text
--;--
alter table messages add column if not exists detail text
--;--
alter table pcs add column if not exists account text
--;--
alter table pcs add column if not exists last_usage_at timestamptz
--;--
alter table pcs add column if not exists last_limits_at timestamptz
--;--
alter table pcs add column if not exists prev_account text
--;--
alter table pcs add column if not exists account_changed_at timestamptz
--;--
alter table pcs add column if not exists backfilled_at timestamptz
--;--
alter table pcs add column if not exists backfilled_rows integer not null default 0
--;--
create table if not exists accounts (
    account text primary key,
    email text,
    display_name text,
    organization text,
    first_seen timestamptz not null default now(),
    last_seen timestamptz not null default now())
--;--
alter table accounts add column if not exists plan text
--;--
create index if not exists messages_account_ts on messages (account, ts)
--;--
create index if not exists messages_no_account on messages (pc) where account is null
--;--
create table if not exists limit_snapshots (
    account text not null,
    person text not null,
    pc text not null,
    window_name text not null,
    used_pct double precision not null,
    resets_at timestamptz not null,
    captured_at timestamptz not null,
    primary key (account, pc, window_name, captured_at))
--;--
create index if not exists limit_snapshots_latest on limit_snapshots (account, window_name, captured_at desc)
--;--
create table if not exists limit_resets (
    account text not null,
    at timestamptz not null,
    source text not null check (source in ('scheduled', 'early', 'manual')),
    old_resets_at timestamptz,
    new_resets_at timestamptz,
    pc text,
    created_at timestamptz not null default now())
--;--
create index if not exists limit_resets_account_at on limit_resets (account, at)
--;--
alter table limit_resets add column if not exists marked boolean not null default false
--;--
alter table limit_resets add column if not exists dismissed boolean not null default false
--;--
alter table limit_resets add column if not exists took_bank boolean not null default false
--;--
alter table limit_resets add column if not exists upgraded_from_scheduled boolean not null default false
--;--
create table if not exists limit_banks (
    account text primary key,
    available integer not null default 0 check (available between 0 and 9),
    updated_at timestamptz not null default now(),
    updated_by text,
    backfilled_resets_at timestamptz)
--;--
create table if not exists limit_calibrations (
    account text not null,
    window_name text not null,
    resets_at timestamptz not null,
    cost_per_pct double precision not null,
    tokens_per_pct double precision not null,
    weight double precision not null,
    samples integer not null,
    peak_pct double precision not null,
    computed_at timestamptz not null default now(),
    primary key (account, window_name, resets_at))
--;--
create table if not exists ci_runs (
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
    primary key (repo, run_id, attempt, job))
--;--
create index if not exists ci_runs_started on ci_runs (started_at desc)
--;--
create table if not exists ci_coverage (
    id integer primary key default 1,
    snapshot jsonb not null,
    scanned_at timestamptz not null default now(),
    check (id = 1))
--;--
create table if not exists open_codes (
    code_hash text primary key,
    sealed text not null,
    expires_at timestamptz not null)
--;--
create index if not exists messages_agent_kind_null on messages (pc) where agent_kind is null
--;--
create index if not exists sessions_agent_kind_null on sessions (pc) where agent_kind is null
--;--
update messages set agent_kind = 'subagent' where agent_kind is null and (is_subagent or session_id like '%/%')
--;--
update messages m set agent_kind = s.agent_kind from sessions s
    where m.agent_kind is null and s.agent_kind is not null and s.pc = m.pc and s.session_id = m.session_id
--;--
update sessions set agent_kind = 'subagent' where agent_kind is null and (is_subagent or session_id like '%/%')
--;--
update messages set agent_kind = 'main' where agent_kind is null
--;--
update sessions set agent_kind = 'main' where agent_kind is null
--;--
create table if not exists baselines (
    id bigserial primary key,
    account text,
    name text not null,
    from_day date not null,
    to_day date not null,
    snapshot jsonb not null,
    created_at timestamptz not null default now())
--;--
create index if not exists baselines_account_created on baselines (account, created_at desc)
--;--
create table if not exists people (
    id text primary key,
    name text not null,
    key_hash text not null unique,
    role text not null default 'member',
    scope text not null default 'all',
    created_at timestamptz not null default now(),
    revoked_at timestamptz)
--;--
create table if not exists person_accounts (
    person text not null,
    account text not null,
    mode text not null,
    primary key (person, account))
--;--
create index if not exists messages_person_account on messages (person, account)
--;--
create table if not exists pr_outcomes (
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
    primary key (repo, number))
--;--
create index if not exists pr_outcomes_merged on pr_outcomes (merged_at desc)
--;--
alter table pr_outcomes add column if not exists fixed_by integer
--;--
alter table pr_outcomes add column if not exists reverted_by integer
--;--
alter table pr_outcomes add column if not exists closes jsonb not null default '[]'::jsonb
--;--
alter table pr_outcomes add column if not exists review_comments integer
--;--
alter table sessions add column if not exists issue text
--;--
alter table sessions add column if not exists sm_parent text
--;--
alter table sessions add column if not exists sm_depth integer
--;--
alter table sessions add column if not exists sm_name text
--;--
alter table sessions add column if not exists sm_model text
--;--
alter table sessions add column if not exists sm_end_state text
--;--
alter table sessions add column if not exists sm_end_reason text
--;--
alter table sessions add column if not exists sm_tool_calls integer
--;--
alter table sessions add column if not exists sm_prs jsonb
--;--
alter table sessions add column if not exists sm_ended_at timestamptz
--;--
alter table sessions add column if not exists worker_count integer not null default 0
--;--
alter table sessions add column if not exists worker_models jsonb not null default '[]'::jsonb
--;--
create index if not exists sessions_sm_parent on sessions (sm_parent) where sm_parent is not null
--;--
create table if not exists pr_scan_coverage (
    id integer primary key default 1 check (id = 1),
    run_id text not null default '',
    started_at timestamptz,
    scanned_at timestamptz not null default now(),
    finished boolean not null default false,
    planned jsonb not null default '[]'::jsonb,
    ok jsonb not null default '[]'::jsonb,
    failed jsonb not null default '[]'::jsonb)
--;--
create table if not exists router_events (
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
    primary key (pc, session_id, ts, kind))
--;--
alter table router_events add column if not exists job_id text
--;--
alter table router_events add column if not exists child_agent_id text
--;--
alter table router_events add column if not exists child_session text
--;--
alter table router_events add column if not exists parent_session text
--;--
alter table router_events add column if not exists state text
--;--
alter table router_events add column if not exists end_state text
--;--
alter table router_events add column if not exists tool_calls integer
--;--
alter table router_events add column if not exists tool_errors integer
--;--
alter table router_events add column if not exists pr_url text
--;--
create index if not exists router_events_pr_url on router_events (pr_url) where pr_url is not null
--;--
alter table router_events add column if not exists prs jsonb
--;--
alter table router_events add column if not exists duration_ms bigint
--;--
alter table router_events add column if not exists turn_reason text
--;--
create table if not exists account_plans (
    account text primary key,
    plan text not null,
    monthly_usd double precision not null default 0,
    updated_at timestamptz not null default now())
--;--
create table if not exists power_buckets (
    pc text not null,
    bucket_start timestamptz not null,
    process text not null,
    department text not null default '',
    watts_avg double precision not null,
    wh double precision not null,
    source text not null,
    updated_at timestamptz not null default now(),
    primary key (pc, bucket_start, process, department, source))
--;--
create index if not exists power_buckets_start on power_buckets (bucket_start desc)
--;--
create table if not exists card_cache (
    key text primary key,
    route text not null,
    person text not null,
    input text not null,
    body text not null,
    computed_at timestamptz not null,
    read_at timestamptz not null,
    refreshing_until timestamptz)
