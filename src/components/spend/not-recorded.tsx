"use client";
import { useDash } from "@/components/dashboard/state";

// The Spend cards another tool than Claude Code cannot fill, and why. Shown in their place so a missing card never looks like zero;
// not at all to someone without Claude Code, for whom nothing is missing.
const MISSING = [
  ["Mechanical work, helper jobs by model", "These judge Claude Code's model router. The logs shown here have no such router."],
  ["CI runs", "Only Claude in GitHub Actions reports here."],
  ["Workers", "Only main sessions and subagents are recorded here."],
] as const;

export function NotRecorded() {
  const { tool, hasClaude } = useDash();
  if (!hasClaude) return null;
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label={`Not recorded by ${tool.name}`} data-testid="not-recorded">
      <h2 className="mb-2 font-semibold text-base">Not recorded by {tool.name}</h2>
      <ul className="divide-y text-sm">
        {MISSING.map(([what, why]) => <li key={what} className="py-2"><p className="font-medium">{what}</p><p className="text-xs text-muted-foreground">{why}</p></li>)}
      </ul>
    </section>
  );
}
