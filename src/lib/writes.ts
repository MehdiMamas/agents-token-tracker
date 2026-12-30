// Upsert SQL for the power, PR-outcome and PR-scan-coverage uploads. Validation lives in power.ts, pr-scan.ts and scan-coverage.ts.
import { query } from "./db";
import { assertPcOwner } from "./pc-owner";
import { normalizePower } from "./power";
import type { PrOutcome } from "./pr-outcomes";
import { normalizeOutcomes } from "./pr-scan";
import { normalizeCoverage } from "./scan-coverage";

export async function savePower(person: string, body: unknown) {
  const { pc, rows } = normalizePower(body);
  if (!rows.length) return 0; // an empty upload claims nothing
  await assertPcOwner(pc, person, "power");
  await query(
    `insert into power_buckets (pc, bucket_start, process, department, watts_avg, wh, source)
     select $2::text, r.bucket_start, r.process, r.department, r.watts_avg, r.wh, r.source
     from jsonb_to_recordset($1::jsonb) as r(bucket_start timestamptz, process text, department text, watts_avg float8, wh float8, source text)
     on conflict (pc, bucket_start, process, department, source) do update set watts_avg = excluded.watts_avg, wh = excluded.wh, updated_at = now()`,
    [JSON.stringify(rows), pc], "main",
  );
  return rows.length;
}

const dedupePrs = (prs: PrOutcome[]) => [...new Map(prs.map((p) => [`${p.repo}#${p.number}`, p])).values()];

export async function saveOutcomes(body: unknown): Promise<number> {
  const prs = dedupePrs(normalizeOutcomes(body));
  if (!prs.length) return 0;
  await query(
    `insert into pr_outcomes (repo, number, title, branch, created_at, merged_at, closed_at, files, first_ci_pass, reverted, follow_up_fix, fixed_by, reverted_by, closes, review_comments)
     select r.repo, r.number, r.title, r.branch, r.created_at, r.merged_at, r.closed_at, r.files, r.first_ci_pass, r.reverted, r.follow_up_fix, r.fixed_by, r.reverted_by, r.closes, r.review_comments
     from jsonb_to_recordset($1::jsonb) as r(repo text, number int, title text, branch text, created_at timestamptz, merged_at timestamptz, closed_at timestamptz, files jsonb, first_ci_pass boolean,
       reverted boolean, follow_up_fix boolean, fixed_by int, reverted_by int, closes jsonb, review_comments int)
     on conflict (repo, number) do update set title = excluded.title, branch = excluded.branch, created_at = excluded.created_at, merged_at = excluded.merged_at, closed_at = excluded.closed_at,
       files = excluded.files, first_ci_pass = excluded.first_ci_pass, reverted = excluded.reverted, follow_up_fix = excluded.follow_up_fix, fixed_by = excluded.fixed_by,
       reverted_by = excluded.reverted_by, review_comments = coalesce(excluded.review_comments, pr_outcomes.review_comments),
       closes = case when jsonb_array_length(excluded.closes) > 0 then excluded.closes else pr_outcomes.closes end, updated_at = now()`,
    [JSON.stringify(prs)], "main",
  );
  return prs.length;
}

export async function saveScanCoverage(body: unknown) {
  const c = normalizeCoverage(body);
  await query(
    `insert into pr_scan_coverage (id, run_id, started_at, scanned_at, finished, planned, ok, failed) values (1, $1, now(), now(), $2, $3::jsonb, $4::jsonb, $5::jsonb)
     on conflict (id) do update set run_id = excluded.run_id,
       started_at = case when pr_scan_coverage.run_id = excluded.run_id then pr_scan_coverage.started_at else now() end,
       scanned_at = now(), finished = excluded.finished, planned = excluded.planned, ok = excluded.ok, failed = excluded.failed`,
    [c.run_id, c.finished, JSON.stringify(c.planned), JSON.stringify(c.ok), JSON.stringify(c.failed)], "main",
  );
  return c;
}
