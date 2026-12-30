// Plain-language suggestions from the quality numbers (v4 SpecAlg4). Each needs 30 merged PRs before it speaks.
import { MIN_N, coverageOf, sampleOf, tooFew } from "./honest";

export const MAX_SUGGESTIONS = 5;
type Cur = { merged: number; rework_rate: number | null; reworked: number; reverted: number; ci_known: number; first_try_ci: number | null; rework_pending: number };
type Q = { cur?: Cur | null; coverage?: ReturnType<typeof coverageOf> | null } | null | undefined;
export type Step = { id: string; tone: "warn" | "info"; text: string };
const p = (v: number) => Math.round(v * 100);

export function nextSteps(q: Q): Step[] {
  const c = q?.cur;
  if (!c) return [];
  const out: Step[] = [];
  if (!tooFew(c.merged)) {
    if (c.rework_rate !== null && c.rework_rate >= 0.2)
      out.push({ id: "rework", tone: "warn", text: `Rework ${p(c.rework_rate)}% (${sampleOf(c.reworked + c.reverted, c.merged, "merged").text}): add tests or review before merging.` });
    if (c.ci_known >= MIN_N && c.first_try_ci !== null && c.first_try_ci < 0.8)
      out.push({ id: "ci", tone: "warn", text: `First-try CI passes ${p(c.first_try_ci)}% (${sampleOf(Math.round(c.first_try_ci * c.ci_known), c.ci_known, "PRs").text}): run lint and tests locally before pushing.` });
    if (c.rework_pending > 0)
      out.push({ id: "settling", tone: "info", text: `${c.rework_pending} of ${c.merged} merged PRs are still in the 7-day rework window: re-read the rework number in a week.` });
    const cov = q?.coverage;
    if (cov?.partial)
      out.push({ id: "coverage", tone: "warn", text: `The last PR scan was partial (${cov.ok} of ${cov.planned} repos${cov.failed.length + cov.cut.length ? `, ${cov.failed.length + cov.cut.length} missing` : ""}): totals may be low.` });
  }
  return out.slice(0, MAX_SUGGESTIONS);
}
