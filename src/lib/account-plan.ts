// Plan and price per account, and what the usage is worth against it (v4 SpecMoney). Pure; storage is the data slice's.
import { parsePlan } from "./limit-math";
import { CLAUDE, type Tool } from "./tools";

export const PLANS = ["pro", "max5", "max20", "plus", "gptpro", "api", "other"] as const;
export type Plan = (typeof PLANS)[number];
export const PLAN_LABEL: Record<Plan, string> = { pro: "Pro", max5: "Max 5x", max20: "Ultra", plus: "ChatGPT Plus", gptpro: "ChatGPT Pro", api: "API (pay as you go)", other: "Other" };
export const PLAN_SUGGESTED_USD: Record<Plan, number | null> = { pro: 20, max5: 100, max20: 200, plus: 20, gptpro: 100, api: null, other: null };
export const MAX_MONTHLY_USD = 100_000;
const ACCOUNT = /^[A-Za-z0-9._:@+-]{1,200}$/;

export const isPlan = (v: unknown): v is Plan => typeof v === "string" && (PLANS as readonly string[]).includes(v);

// shortcut: reads the plan from the plan text, then the org text; golden settles the signature.
export function knownPlan(plan: string | null | undefined, org?: string | null): Plan | null {
  const l = parsePlan(plan)?.label ?? parsePlan(org)?.label;
  return l === "Ultra" ? "max20" : l === "Max 5x" ? "max5" : l === "Pro" ? "pro" : null;
}
export function planDefaults(plan: string | null | undefined, org?: string | null, tool: Tool = CLAUDE) {
  const k: Plan = tool !== CLAUDE ? tool.planOf(plan ?? "") : knownPlan(plan, org) ?? "pro";
  // the prices of other tools' plans (ChatGPT) differ by country and tax, so the owner types what they pay.
  return { plan: k, monthly_usd: tool !== CLAUDE ? "" : String(PLAN_SUGGESTED_USD[k] ?? 20) };
}

export function normalizePlanInput(body: unknown): { ok: true; value: { plan: Plan; monthly_usd: number } } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "body must be an object" };
  const b = body as Record<string, unknown>;
  if (!isPlan(b.plan)) return { ok: false, error: `plan must be one of ${PLANS.join(", ")}` };
  const raw = b.monthly_usd;
  const x = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(x) || x < 0 || x > MAX_MONTHLY_USD) return { ok: false, error: `monthly_usd must be a number from 0 to ${MAX_MONTHLY_USD}` };
  return { ok: true, value: { plan: b.plan, monthly_usd: Math.round(x * 100) / 100 } };
}

export const canManagePlan = (viewer: { accounts: string[] } | null, admin: boolean, account: string) => admin || (!!viewer && viewer.accounts.includes(account));

/** The one account a request names, or null for none, "all" or several. */
export function singleAccount(v: string | null | undefined): string | null {
  if (!v || v === "all" || v.includes(",")) return null;
  return ACCOUNT.test(v) ? v : null;
}

export function monthBounds(now: number | Date) {
  const d = new Date(+now);
  return { start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) };
}

export function valueVsPaid(used: number, monthly: number | null | undefined, now: number | Date) {
  const { start, end } = monthBounds(now);
  const elapsed = Math.min(1, Math.max(1e-6, (+now - start) / (end - start)));
  const paid = monthly && monthly > 0 ? monthly : 0;
  const projected = elapsed >= 0.1 ? used / elapsed : null;
  return { used, paid, ratio: paid > 0 ? used / paid : null, month_elapsed: elapsed, projected, projected_ratio: projected !== null && paid > 0 ? projected / paid : null };
}

export function valueSentence(v: { used: number; paid: number; ratio: number | null }): string | null {
  if (v.ratio === null) return null;
  const head = `$${v.used.toFixed(0)} of API-equivalent use against $${v.paid.toFixed(0)} paid: `;
  return head + (v.ratio >= 1 ? `${v.ratio.toFixed(1)}x the price.` : `${Math.round(v.ratio * 100)}% of the price.`);
}
