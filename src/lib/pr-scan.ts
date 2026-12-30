// Trust boundary for the PR scan upload (v4 HelperBranches11). saveOutcomes (SQL) is the data slice's.
import { BadRequest } from "./errors";
import { MAX_FILES, MAX_PRS, type PrOutcome } from "./pr-outcomes";

const REPO = /^[\w.-]+\/[\w.-]+$/;
export const iso = (v: unknown): string | null => {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
/** A PR number from loose input: whole and positive, else null. */
export const prNumber = (v: unknown): number | null => {
  const n = Number(v);
  return v !== null && v !== "" && Number.isInteger(n) && n > 0 ? n : null;
};
const cut = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

export function normalizeOutcomes(body: unknown): PrOutcome[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("body must be a JSON object");
  const prs = (body as { prs?: unknown }).prs;
  if (!Array.isArray(prs)) throw new BadRequest("prs must be a list");
  if (prs.length > MAX_PRS) throw new BadRequest(`too many prs (max ${MAX_PRS})`);
  return prs.map((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest(`prs[${i}] must be an object`);
    const p = raw as Record<string, unknown>;
    const repo = cut(p.repo, 140);
    if (!REPO.test(repo)) throw new BadRequest(`prs[${i}].repo must be owner/name`);
    const number = Math.floor(Number(p.number));
    if (!(number > 0)) throw new BadRequest(`prs[${i}].number must be a positive integer`);
    const rc = p.review_comments === null || p.review_comments === "" ? NaN : Number(p.review_comments);
    return {
      repo, number, title: cut(p.title, 300), branch: cut(p.branch, 200) || null,
      files: Array.isArray(p.files) ? p.files.slice(0, MAX_FILES).map((f) => cut(f, 300)) : [],
      first_ci_pass: typeof p.first_ci_pass === "boolean" ? p.first_ci_pass : null,
      reverted: p.reverted === true, follow_up_fix: p.follow_up_fix === true,
      fixed_by: prNumber(p.fixed_by), reverted_by: prNumber(p.reverted_by),
      review_comments: Number.isFinite(rc) && rc >= 0 ? Math.min(100_000, Math.floor(rc)) : null,
      closes: Array.isArray(p.closes) ? [...new Set(p.closes.map(prNumber).filter((n): n is number => n !== null))].slice(0, 20) : [],
      created_at: iso(p.created_at), merged_at: iso(p.merged_at), closed_at: iso(p.closed_at),
    };
  });
}
