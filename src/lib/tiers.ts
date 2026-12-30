// The model families every chart, legend and filter uses, in display order: Claude's first, then the Codex (OpenAI) ones. Safe for the browser.
export const TIERS = ["opus", "sonnet", "haiku", "fable", "astra", "sol", "terra", "luna", "gpt", "other"] as const;
export type Tier = (typeof TIERS)[number];
export const TIER_NAME: Record<Tier, string> = {
  opus: "Opus", sonnet: "Sonnet", haiku: "Haiku", fable: "Fable", astra: "Astra", sol: "Sol", terra: "Terra", luna: "Luna", gpt: "Other GPT", other: "Other",
};
export const asTier = (t: string | null | undefined): Tier => ((TIERS as readonly string[]).includes(t ?? "") ? (t as Tier) : "other");
