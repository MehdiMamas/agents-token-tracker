// Pure grouping for the Mechanical card's breakdown lists (v4 GenUiD4): spend per key, stacked by pricier tier, biggest first.
export const MECH_TIERS = ["opus", "sonnet", "haiku"] as const;
export type MechTier = (typeof MECH_TIERS)[number];
export type MechBar = { key: string; label?: string; value: number; segments: { tier: MechTier; value: number }[] };

export const tierOfModel = (m: string): MechTier | undefined => MECH_TIERS.find((t) => m.toLowerCase().includes(t));

export function groupBy<R extends { model: string; cost_usd: number }>(rows: R[], keyOf: (r: R) => string): MechBar[] {
  const by = new Map<string, Record<MechTier, number>>();
  for (const r of rows) {
    const t = tierOfModel(r.model);
    if (!t) continue;
    const e = by.get(keyOf(r)) ?? { opus: 0, sonnet: 0, haiku: 0 };
    e[t] += r.cost_usd;
    by.set(keyOf(r), e);
  }
  return [...by].map(([key, e]) => ({ key, value: e.opus + e.sonnet + e.haiku, segments: MECH_TIERS.map((tier) => ({ tier, value: e[tier] })).filter((g) => g.value > 0) }))
    .sort((a, b) => b.value - a.value);
}

const ROLES = ["main", "worker", "subagent"] as const;
export const ROLE_NAME = { main: "Main", worker: "Worker", subagent: "Subagent" } as const;
type RoleRow = { role: (typeof ROLES)[number]; tier: MechTier; cost_usd: number; prev_cost_usd: number };

/** One bar per role in main, worker, subagent order; the label carries the change against the previous period when there was one. */
export function roleBars(roles: RoleRow[], live: boolean): MechBar[] {
  const by = new Map<string, Record<MechTier, number> & { prev: number }>();
  for (const r of roles) {
    const e = by.get(r.role) ?? { opus: 0, sonnet: 0, haiku: 0, prev: 0 };
    e[r.tier] += r.cost_usd; e.prev += r.prev_cost_usd;
    by.set(r.role, e);
  }
  return ROLES.filter((k) => by.has(k)).map((k) => {
    const e = by.get(k)!, value = e.opus + e.sonnet + e.haiku, c = e.prev > 0 ? Math.round(((value - e.prev) / e.prev) * 100) : null;
    return { key: k, label: ROLE_NAME[k] + (c === null ? "" : ` (${c > 0 ? "+" : ""}${c}% vs prev${live ? ", same point" : ""})`), value, segments: MECH_TIERS.map((tier) => ({ tier, value: e[tier] })).filter((g) => g.value > 0) };
  });
}
