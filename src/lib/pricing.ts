// Published API list prices in USD per million tokens. A Claude or ChatGPT subscription is not billed this way: every cost is the
// API-equivalent value of the tokens. A model that is not listed here has no price: it is never priced as a similar model.
// `fast` is what fast mode multiplies every rate by (2 when absent).
export type Price = { input: number; output: number; cacheRead: number; longInput?: number; longOutput?: number; longCacheRead?: number; longThreshold?: number; fast?: number };

// Claude: https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-28). Cache writes cost 1.25x input for the 5-minute TTL, 2x for the 1-hour TTL.
const TABLE: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-mythos-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-mythos-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-mythos-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-1": { input: 15, output: 75, cacheRead: 1.5 },
  "claude-opus-4": { input: 15, output: 75, cacheRead: 1.5 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-sonnet-4": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-haiku-5-5": {
    input: 0.1, output: 0.5, cacheRead: 0.01,
    longInput: 0.5, longOutput: 2.5, longCacheRead: 0.05, longThreshold: 100_000,
  },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
  "claude-3-5-haiku": { input: 0.8, output: 4, cacheRead: 0.08 },
};

// OpenAI: https://developers.openai.com/api/docs/pricing (read 2026-12-28): input, cached input, output. Cache writes cost 1.25x input (30 minutes).
// Above 272,000 input tokens, cached ones included, the whole request costs 2x input and 1.5x output.
const gpt = (input: number, cacheRead: number, output: number, long = true, fast?: number): Price => ({
  input, output, cacheRead, ...(long ? { longInput: input * 2, longOutput: output * 1.5, longCacheRead: cacheRead * 2, longThreshold: 272_000 } : {}), ...(fast ? { fast } : {}),
});
const OPENAI: Record<string, Price> = {
  "gpt-6.3-astra": gpt(8, 0.4, 40), "gpt-6.2-astra": gpt(8, 0.4, 40), "gpt-6-astra": gpt(10, 1, 50),
  "gpt-6.2-sol": gpt(2, 0.1, 10), "gpt-6.1-sol": gpt(2, 0.1, 10), "gpt-6-sol": gpt(2, 0.2, 10),
  "gpt-6.1-terra": gpt(1, 0.05, 5), "gpt-6-luna": gpt(0.1, 0.01, 0.5),
  "gpt-5.6-sol": gpt(5, 0.5, 30), "gpt-5.6-terra": gpt(2, 0.2, 12), "gpt-5.6-luna": gpt(0.2, 0.02, 1.2),
  "gpt-5.5": gpt(5, 0.5, 30, true, 2.5), "gpt-5.4": gpt(2.5, 0.25, 15), "gpt-5.4-mini": gpt(0.75, 0.075, 4.5, false), "gpt-5.4-nano": gpt(0.2, 0.02, 1.25, false),
  "gpt-5.3-codex": gpt(1.75, 0.175, 14, false), "gpt-5.2": gpt(1.75, 0.175, 14, false), "gpt-5.1": gpt(1.25, 0.125, 10, false),
};

export const PRICED_MODELS = [...Object.keys(TABLE), ...Object.keys(OPENAI)];

export type Provider = "claude" | "codex";
const GPT_TIERS = ["astra", "sol", "terra", "luna"];
export function modelTier(model: string | null | undefined): string {
  const m = (model ?? "").toLowerCase();
  if (m.startsWith("gpt-")) return GPT_TIERS.find((t) => m.includes(`-${t}`)) ?? "gpt";
  for (const t of ["opus", "sonnet", "haiku", "fable", "mythos"]) if (m.includes(t)) return t;
  return "other";
}

/** The listed price of exactly this model; a release date (-20251001, -2026-11-01) or a [1m] suffix is ignored. null: no price is known. */
export function priceFor(model: string | null | undefined): Price | null {
  const m = (model ?? "").toLowerCase().replace(/\[1m\]$/, "").replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "");
  return Object.hasOwn(TABLE, m) ? TABLE[m] : Object.hasOwn(OPENAI, m) ? OPENAI[m] : null;
}

export type Usage = {
  input_tokens?: number; output_tokens?: number; cache_read_tokens?: number;
  cache_write_tokens?: number; cache_write_5m_tokens?: number; cache_write_1h_tokens?: number;
  speed?: string | null;
};

export function costUsd(model: string | null | undefined, u: Usage): number {
  const p = priceFor(model);
  if (!p) return 0;
  const input = u.input_tokens ?? 0;
  const read = u.cache_read_tokens ?? 0;
  let w5 = u.cache_write_5m_tokens ?? 0;
  const w1 = u.cache_write_1h_tokens ?? 0;
  const writes = u.cache_write_tokens ?? 0;
  if (w5 + w1 < writes) w5 += writes - w5 - w1; // unsplit writes bill at the 5-minute rate
  const prompt = input + read + w5 + w1;
  const long = p.longThreshold !== undefined && prompt > p.longThreshold;
  const inRate = long ? p.longInput! : p.input;
  const outRate = long ? p.longOutput! : p.output;
  const readRate = long ? p.longCacheRead! : p.cacheRead;
  const mult = u.speed === "fast" ? p.fast ?? 2 : 1;
  const usd = (input * inRate + w5 * inRate * 1.25 + w1 * inRate * 2 + read * readRate + (u.output_tokens ?? 0) * outRate) / 1e6;
  return usd * mult;
}

/** The model "saved by routing" reprices every message at: the current top Opus tier. */
export const OPUS_EQUIVALENT_MODEL = "claude-opus-5-5";

/** Cache writes split by TTL: unsplit writes count as 5-minute, as in costUsd. */
export const CACHE_WRITE_5M_SQL = `greatest(m.cache_write_5m_tokens, m.cache_write_tokens - m.cache_write_1h_tokens)`;

/** SQL for one message's cost repriced at Opus rates (no long-context tier on Opus; fast mode doubles). */
export function opusCostSql(): string {
  const p = priceFor(OPUS_EQUIVALENT_MODEL)!;
  return `sum((case when m.speed = 'fast' then 2 else 1 end) * (m.input_tokens * ${p.input} + ${CACHE_WRITE_5M_SQL} * ${p.input * 1.25}`
    + ` + m.cache_write_1h_tokens * ${p.input * 2} + m.cache_read_tokens * ${p.cacheRead} + m.output_tokens * ${p.output}) / 1e6)`;
}
