import { priceFor } from "./pricing";

const div = (a: number, b: number) => (b > 0 ? a / b : null);
export const tokensPerActiveHour = (r: { tokens: number; active_minutes: number }) => div(r.tokens, r.active_minutes / 60);
export const costPerActiveHour = (r: { cost: number; active_minutes: number }) => div(r.cost, r.active_minutes / 60);
export const costPerMillionTokens = (r: { cost: number; tokens: number }) => div(r.cost, r.tokens / 1e6);
export function mtokPerActiveHour(r: { tokens: number; active_minutes: number }) {
  const t = tokensPerActiveHour(r);
  return t === null ? null : t / 1e6;
}
export const changeTone = (delta: number, lowerIsBetter: boolean): "same" | "better" | "worse" =>
  delta === 0 ? "same" : (delta < 0) === lowerIsBetter ? "better" : "worse";
export const costPerMessage = (r: { cost: number; messages: number }) => div(r.cost, r.messages);
export function savedByRouting(r: { cost: number; opus_cost: number }) {
  if (!(r.opus_cost > 0)) return null;
  const saved = r.opus_cost - r.cost;
  return { opus: r.opus_cost, saved, pct: (saved / r.opus_cost) * 100 };
}

export type TierTokens = { tier: string; input: number; output: number; cache_read: number; cache_write: number; cache_write_5m: number; cache_write_1h: number };
// Only for how one tier's known cost divides over the token kinds, never for an amount.
const TIER_SPLIT_MODEL: Record<string, string> = {
  opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-5-5", fable: "claude-fable-5-2", mythos: "claude-mythos-5-2",
  astra: "gpt-6.3-astra", sol: "gpt-6.2-sol", terra: "gpt-6.1-terra", luna: "gpt-6-luna", gpt: "gpt-5.5",
};
/** $/M tokens split by token kind, scaled so the four parts add up to the headline. */
export function costPerMillionSplit(t: { tokens: number; cost: number }, tiers: TierTokens[]) {
  if (!(t.tokens > 0) || !(t.cost > 0)) return null;
  const sum = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  for (const x of tiers) {
    const p = TIER_SPLIT_MODEL[x.tier] ? priceFor(TIER_SPLIT_MODEL[x.tier]) : null;
    if (!p) continue;
    const w5 = x.cache_write_5m + Math.max(0, x.cache_write - x.cache_write_5m - x.cache_write_1h);
    sum.input += (x.input * p.input) / 1e6;
    sum.output += (x.output * p.output) / 1e6;
    sum.cache_read += (x.cache_read * p.cacheRead) / 1e6;
    sum.cache_write += (w5 * p.input * 1.25 + x.cache_write_1h * p.input * 2) / 1e6;
  }
  const total = sum.input + sum.output + sum.cache_read + sum.cache_write;
  if (!(total > 0)) return null;
  const k = (t.cost / total / t.tokens) * 1e6;
  return { input: sum.input * k, output: sum.output * k, cache_read: sum.cache_read * k, cache_write: sum.cache_write * k };
}
