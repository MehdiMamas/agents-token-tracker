// Wording and small numbers the Quality tab shows; pure so tests can pin them (v4 ScreenQuality).
import { sampleOf } from "./honest";

type Week = { first_try_ci: number | null; rework_rate: number | null; escalation_rate: number | null; cost_per_good: number | null };
export type Metric = "cost_per_good" | "first_try_ci" | "rework" | "escalation";
const WEEK_KEY: Record<Metric, keyof Week> = { cost_per_good: "cost_per_good", first_try_ci: "first_try_ci", rework: "rework_rate", escalation: "escalation_rate" };

/** Trend line over the weeks that have a value, x by week slot, y 28 (low) to 4 (high), flat at 28. Null below two points. */
export function sparkPoints(weeks: Week[], m: Metric): string | null {
  const pts = weeks.map((w, i) => ({ i, v: w[WEEK_KEY[m]] })).filter((p): p is { i: number; v: number } => p.v !== null);
  if (pts.length < 2) return null;
  const lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v));
  return pts.map((p) => `${(p.i / Math.max(1, weeks.length - 1)) * 100},${hi === lo ? 28 : 28 - ((p.v - lo) / (hi - lo)) * 24}`).join(" ");
}

type Cur = { merged: number; good: number; reworked: number; reverted: number; ci_known: number; ci_pass: number; tasks: number; escalations: number; rework_pending: number };
/** The "k of n ... · 95% a%-b% · too few to tell" line under each PR quality number. */
export const sampleLines = (c: Cur) => ({
  cost_per_good: sampleOf(c.good, c.merged, "merged PRs good").text,
  first_try_ci: sampleOf(c.ci_pass, c.ci_known, "PRs with CI passing first try").text,
  rework: sampleOf(c.reworked + c.reverted, c.merged, "merged so far").text,
  escalation: sampleOf(c.escalations, c.tasks, "tasks escalated").text,
});

/** "Yes"/"No" for a settled merged PR, "-" for one that is not merged. */
export const reworkCell = (p: { status: string }) => (p.status === "good" ? "No" : p.status === "reworked" || p.status === "reverted" ? "Yes" : "-");
export const ciCell = (v: boolean | null) => (v === null ? "-" : v ? "Yes" : "No");

/** The scan banner's tail: how many repos are missing when the last scan was partial. */
export function partialText(c: { planned: number; ok: string[]; partial: boolean }): string {
  const missing = Math.max(0, c.planned - c.ok.length);
  return c.partial ? ` Partial data: ${missing || 1} repo${missing > 1 ? "s" : ""} missing.` : "";
}
