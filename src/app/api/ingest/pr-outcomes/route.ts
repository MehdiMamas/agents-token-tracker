import { query } from "@/lib/db";
import { json } from "@/lib/errors";
import { normalizeCoverage } from "@/lib/scan-coverage";
import { NO_STORE, bearerPerson, failed, readJson } from "@/lib/route";
import { saveOutcomes, saveScanCoverage } from "@/lib/writes";

export const maxDuration = 30;

export async function GET(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  try {
    // shortcut: repos = repos with CI runs or stored PRs, scanned = repos with a PR scanned for review comments, last_run = the coverage row; golden settles the exact shapes
    const [repos, scanned, last] = await Promise.all([
      query<{ repo: string }>("select repo from (select repo from ci_runs union select repo from pr_outcomes) r order by repo", [], "main"),
      query<{ repo: string }>("select distinct repo from pr_outcomes where review_comments is not null order by repo", [], "main"),
      query<{ finished: boolean; ok: string[]; failed: unknown[] }>("select finished, ok, failed from pr_scan_coverage where id = 1", [], "main"),
    ]);
    return json({ repos: repos.map((r) => r.repo), scanned: scanned.map((r) => r.repo), last_run: last[0] ?? null }, 200, NO_STORE);
  } catch (e) {
    return failed(e, "read failed");
  }
}

export async function POST(req: Request) {
  const who = await bearerPerson(req);
  if ("response" in who) return who.response;
  const b = await readJson(req);
  if ("response" in b) return b.response;
  try {
    const o = (b.body && typeof b.body === "object" && !Array.isArray(b.body) ? b.body : {}) as { coverage?: unknown; prs?: unknown };
    if (o.coverage !== undefined) normalizeCoverage(o.coverage); // refuse a bad coverage before anything is stored
    const saved = o.coverage !== undefined && o.prs === undefined ? 0 : await saveOutcomes(b.body);
    if (o.coverage !== undefined) await saveScanCoverage(o.coverage);
    return json({ ok: true, saved });
  } catch (e) {
    return failed(e, "save failed");
  }
}
