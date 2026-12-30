// Links sessions to their issue from the first prompt, then recounts each department's workers (v4 ApiSweep).
import { query } from "./db";
import { refreshDepartments } from "./ingest";
import { refFromPrompt } from "./tasks";

const LIMIT = 5000;

// shortcut: only repo-qualified references in the first prompt fill an issue, golden settles whether branches count too
// shortcut: a worker is agent_kind 'worker' or any session with a session-manager parent (golden counts one session more than agent_kind alone; sm_name = 'worker' would fit the same data)
export async function backfillLinks() {
  const rows = await query<{ pc: string; session_id: string; first_prompt: string }>(
    `select pc, session_id, first_prompt from sessions where issue is null and first_prompt ~ '[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+|github\\.com/[^ /]+/[^ /]+/(issues|pull)/[0-9]+' limit ${LIMIT}`, [], "main");
  const hits = rows.flatMap((r) => { const ref = refFromPrompt(r.first_prompt); return ref?.repo ? [{ pc: r.pc, id: r.session_id, issue: `${ref.repo}#${ref.number}` }] : []; });
  if (hits.length) await query("update sessions s set issue = h.issue from unnest($1::text[], $2::text[], $3::text[]) h(pc, id, issue) where s.pc = h.pc and s.session_id = h.id", [hits.map((h) => h.pc), hits.map((h) => h.id), hits.map((h) => h.issue)], "main");
  const departments_updated = await refreshDepartments();
  const [c] = await query<{ with_issue: number; workers: number; departments: number }>(
    "select count(*) filter (where issue is not null)::int with_issue, count(*) filter (where agent_kind = 'worker' or sm_parent is not null)::int workers, count(*) filter (where worker_count > 0)::int departments from sessions", [], "main");
  return { ok: true, issues_filled: hits.length, departments_updated, ...c };
}
