// The dashboard's wire shape: key order and spellings the screens and the old API settled (golden), kept apart from the loaders.
import type { BreakdownRow, SessionRow } from "./dashboard-types";
import { windowInfo } from "./limit-math";
import type { AccountWindow, CapAccount, Combined, PersonShare } from "./limit-math";

const noMs = (s: string | null): string | null => (s === null ? null : s.replace(".000Z", "Z"));
const tierList = (by: BreakdownRow["byTier"]) => Object.entries(by).map(([tier, v]) => ({ tier, cost: v!.cost, tokens: v!.tokens, ...("pct" in v! ? { pct: v!.pct } : {}) }));

export function wireBreakdown(dim: string, r: BreakdownRow) {
  const { key, cost, tokens, messages, sessions, byTier, label: _label, ...rest } = r;
  void dim; void _label;
  return { key, cost, tokens, messages, sessions, byTier: tierList(byTier), ...rest };
}

export function wireSession(r: SessionRow & { subagents?: number; category?: string | null; byTier?: BreakdownRow["byTier"] }) {
  const { id, pc, person, project, otherProjects, started, last, cost, tokens, messages, subagents, kind, category, first_prompt, byTier, ...rest } = r;
  return {
    pc, session_id: id, person, started: noMs(started), last_active: noMs(last), kind, category: category ?? null, first_prompt, cost, tokens, messages, subagents,
    byTier: tierList(byTier ?? {}), tiers: Object.keys(byTier ?? {}), project, otherProjects, ...rest,
  };
}

export const wireFacets = (f: Record<string, { value: string; label: string; count: number; cost: number; tier?: string }[]>) =>
  Object.fromEntries(Object.entries(f).map(([k, rows]) => [k, rows.map((o) => ({ value: o.value, label: o.label, count: o.count, cost: o.cost, ...(o.tier === undefined ? {} : { tier: o.tier }) }))]));

// The combined capacity card: a label per window and, per account, its plan and how many past windows measured it.
export function wireCombined(c: Combined, extra: (account: string) => { plan: string | null; windows: number }) {
  const acc = (a: CapAccount) => ({ account: a.account, label: a.label, plan: extra(a.account).plan, pct: a.pct, spendUsd: a.spendUsd, capUsd: a.capUsd, basis: a.basis, windows: extra(a.account).windows });
  const ref = c.reference;
  return {
    name: c.name, label: windowInfo(c.name).label, spendUsd: c.spendUsd, accounts: c.accounts.map(acc), pct: c.pct, capUsd: c.capUsd,
    reference: ref ? { account: ref.account, label: ref.label, windows: extra(ref.account).windows, basis: ref.basis } : null, reason: c.reason,
  };
}

const person = (p: PersonShare) => ({ person: p.person, key: p.person, cost: p.cost, pct: p.pct, pcs: p.pcs, models: p.models });

export function wireWindow(w: AccountWindow) {
  const { label, short } = windowInfo(w.name);
  const ps = w.people.map(person);
  if (w.status === "ended") {
    return {
      name: w.name, label, short, status: w.status, pct: w.pct, capturedAt: w.capturedAt, fromPc: w.fromPc, fromPerson: w.fromPerson, resetsAt: noMs(w.resetsAt), start: noMs(w.start),
      elapsed: w.elapsed, atResetPct: w.atResetPct, runsOutAt: w.runsOutAt, ciPct: w.ciPct, ciCost: w.ciCost, alert: w.alert, totalCost: w.totalCost, people: ps,
    };
  }
  return {
    name: w.name, label, short, pct: w.pct, start: w.start, resetsAt: noMs(w.resetsAt), capturedAt: w.capturedAt, fromPc: w.fromPc, fromPerson: w.fromPerson,
    ...(w.checkedAt ? { checkedAt: w.checkedAt } : {}),
    elapsed: w.elapsed, atResetPct: w.atResetPct, runsOutAt: w.runsOutAt, ciPct: w.ciPct, ciCost: w.ciCost, alert: w.alert, totalCost: w.totalCost, people: ps, status: w.status,
  };
}

export const wireInstance = <T extends { start: string }>(i: T) => ({ ...i, start: noMs(i.start) });
