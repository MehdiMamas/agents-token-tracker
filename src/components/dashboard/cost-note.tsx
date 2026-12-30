"use client";
import { useDash } from "@/components/dashboard/state";

/** The footer line that says what the dollars are, for the kind of account on show. */
export function CostNote() {
  const { otherTool, tool } = useDash();
  return (
    <p className="max-w-3xl">{otherTool
      ? `Costs are API-equivalent: what these tokens would cost at ${tool.maker}'s API list prices per model (cached input included, long prompts at their higher rate). It is not what the ${tool.plan} plan costs.`
      : "Costs are estimates at Claude API list prices per model (cache reads and writes included, fast mode at 2x); a Claude subscription is not billed this way."}</p>
  );
}
