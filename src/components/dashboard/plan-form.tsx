"use client";
// The plan and what it costs per month, as its owner enters it.
import { useState } from "react";
import { type Plan, PLAN_LABEL, PLAN_SUGGESTED_USD, isPlan, planDefaults, valueSentence } from "@/lib/account-plan";
import { CLAUDE, toolOf } from "@/lib/tools";

export type StoredPlan = { plan: Plan; monthly_usd: number } | null;
export type PlanValue = { paid_usd: number; used_usd: number; ratio: number | null } | null;
export type PlanInfo = { account: string; plan: string | null; organization: string | null };

export function PlanForm({ account, info, stored, value, reload }: { account: string; info?: PlanInfo; stored: StoredPlan; value: PlanValue; reload: () => void }) {
  const tool = toolOf(account), ownPrice = tool !== CLAUDE; // other tools' prices differ by country, so the owner types theirs
  const def = planDefaults(info?.plan, info?.organization, tool);
  const [plan, setPlan] = useState<Plan>(stored?.plan ?? def.plan);
  const [price, setPrice] = useState(stored ? String(stored.monthly_usd) : def.monthly_usd);
  const [state, setState] = useState<"idle" | "saving" | "saved" | { error: string }>("idle");
  const pick = (v: string) => { if (!isPlan(v)) return; setPlan(v); const s = PLAN_SUGGESTED_USD[v]; if (s !== null && !ownPrice) setPrice(String(s)); };
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setState("saving");
    try {
      const r = await fetch(`/api/account-plan?account=${encodeURIComponent(account)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ plan, monthly_usd: Number(price) }) });
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${r.status}`);
      setState("saved"); reload();
    } catch (x) { setState({ error: x instanceof Error ? x.message : "error" }); }
  }
  const sentence = value ? valueSentence({ used: value.used_usd, paid: value.paid_usd, ratio: value.ratio }) ?? `$${value.used_usd.toFixed(0)} used this month, no price set.` : null;
  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Plan
          <select value={plan} onChange={(e) => pick(e.target.value)} className="h-10 rounded-md border bg-background px-2 text-sm text-foreground">{tool.plans.map((p) => <option key={p} value={p}>{PLAN_LABEL[p]}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Price per month, $
          <input type="number" min={0} step={0.01} value={price} onChange={(e) => setPrice(e.target.value)} placeholder={ownPrice ? "what you pay" : undefined} className="h-10 w-32 rounded-md border bg-background px-2 text-sm text-foreground" />
        </label>
        <button type="submit" disabled={state === "saving" || price.trim() === ""} className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">{state === "saving" ? "Saving" : "Save"}</button>
      </div>
      {typeof state === "object" ? <p role="alert" className="text-sm text-crit">Could not save: {state.error}.</p> : state === "saved" ? <p role="status" className="text-sm text-muted-foreground">Saved.</p> : null}
      {sentence ? <p className="text-sm text-muted-foreground">{sentence}</p> : null}
    </form>
  );
}
