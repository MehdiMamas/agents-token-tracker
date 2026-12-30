// SpecMoney1-4, HB7 pricing rows. Frame worked examples, one case each.
import { describe, expect, it } from "vitest";
import { costUsd, modelTier, opusCostSql, priceFor, OPUS_EQUIVALENT_MODEL, CACHE_WRITE_5M_SQL } from "../../src/lib/pricing";
import { costSql } from "../../src/lib/recompute";

const M = 1_000_000;
describe("modelTier", () => {
  it.each([["claude-opus-5-5", "opus"], ["Claude-SONNET-4", "sonnet"], ["claude-haiku-4-5", "haiku"], ["claude-fable-5", "fable"], ["claude-mythos-5", "mythos"],
    ["opus-haiku", "opus"], ["gpt-4", "gpt"], ["gpt-6.2-sol", "sol"], ["gpt-6.3-astra", "astra"], ["gpt-5.4-mini", "gpt"], ["", "other"], [null, "other"], [undefined, "other"]])("%s -> %s", (m, t) => expect(modelTier(m as string)).toBe(t));
});
describe("priceFor", () => {
  it("exactly the listed model; a date or [1m] suffix is ignored", () => {
    expect(priceFor("claude-opus-5-5-20260101")).toMatchObject({ input: 4, output: 20, cacheRead: 0.2 });
    expect(priceFor("claude-opus-5-6[1m]")).toMatchObject({ input: 4, output: 20, cacheRead: 0.2 });
    expect(priceFor("claude-opus-4-1")).toMatchObject({ input: 15, output: 75, cacheRead: 1.5 });
    expect(priceFor("claude-sonnet-5-6")).toMatchObject({ input: 2, output: 10, cacheRead: 0.1 });
    expect(priceFor("gpt-6.2-sol-2026-11-01")).toEqual(priceFor("gpt-6.2-sol"));
    expect(priceFor("claude-haiku-4-5-20251001")).toMatchObject({ input: 1, output: 5 });
  });
  it("never prices a model as a similar one", () => {
    for (const m of ["claude-opus-5-7", "claude-fable-5-3", "claude-sonnet-9", "claude-3-opus", "FABLE-9", "gpt-6.2", "gpt-6.4-sol"]) expect(priceFor(m)).toBeNull();
  });
  it.each(["gpt-4", "<synthetic>", "", null, undefined])("%s is unpriced", (m) => expect(priceFor(m as string)).toBeNull());
});
describe("costUsd worked examples", () => {
  const c = (model: string | null, u: Parameters<typeof costUsd>[1]) => costUsd(model, u);
  it("haiku 5.5 long tier is strictly above 100000 of prompt", () => {
    expect(c("claude-haiku-5-5", { input_tokens: 100_000, output_tokens: M })).toBeCloseTo(0.51, 9);
    expect(c("claude-haiku-5-5", { input_tokens: 100_001, output_tokens: M })).toBeCloseTo(2.5500005, 9);
    expect(c("claude-haiku-5-5", { input_tokens: 100_000 })).toBeCloseTo(0.01, 9);
    expect(c("claude-haiku-5-5", { input_tokens: 100_001 })).toBeCloseTo(0.0500005, 9);
  });
  it("cache writes: 1h, unsplit and mixed", () => {
    expect(c("claude-haiku-5-5", { cache_write_tokens: M, cache_write_1h_tokens: M })).toBeCloseTo(1, 9);
    expect(c("claude-sonnet-5-5", { cache_write_tokens: M })).toBeCloseTo(2.5, 9);
    expect(c("claude-opus-5-5", { cache_write_tokens: 600_000, cache_write_5m_tokens: 200_000, cache_write_1h_tokens: 200_000 })).toBeCloseTo(3.6, 9);
    expect(c("claude-opus-5-5", { cache_write_tokens: M })).toBeCloseTo(5, 9);
    expect(c("claude-opus-5-5", { cache_write_5m_tokens: 400_000, cache_write_1h_tokens: 600_000 })).toBeCloseTo(6.8, 9);
    expect(c("claude-opus-5-5", { cache_write_tokens: M, cache_write_1h_tokens: 400_000 })).toBeCloseTo(6.2, 9);
  });
  it("opus 5.5 single dimensions and fast mode", () => {
    expect(c("claude-opus-5-5", { output_tokens: M, speed: "fast" })).toBeCloseTo(40, 9);
    expect(c("claude-opus-5-5", { input_tokens: M, speed: "fast" })).toBeCloseTo(8, 9);
    expect(c("claude-opus-5-5", { input_tokens: M, speed: "standard" })).toBeCloseTo(4, 9);
    expect(c("claude-opus-5-5", { output_tokens: M })).toBeCloseTo(20, 9);
    expect(c("claude-opus-5-5", { cache_read_tokens: M })).toBeCloseTo(0.2, 9);
  });
  it("unlisted, unknown and synthetic", () => {
    expect(c("claude-opus-4-1", { input_tokens: M })).toBeCloseTo(15, 9);
    expect(c("claude-opus-9", { output_tokens: M })).toBe(0);
    expect(c("<synthetic>", { input_tokens: M })).toBe(0);
    expect(c(null, { input_tokens: M })).toBe(0);
    expect(c("claude-opus-5-5", {})).toBe(0);
  });
});
describe("Codex prices", () => {
  const u = { input_tokens: 1e5, cache_read_tokens: 1e5, output_tokens: 1e4 };
  it("bills cached input apart and the whole request at the long rate above 272,000 input tokens", () => {
    expect(costUsd("gpt-6.2-sol", u)).toBeCloseTo(0.2 + 0.01 + 0.1, 9);
    expect(costUsd("gpt-6.2-sol", { ...u, cache_read_tokens: 172_000 })).toBeCloseTo(0.2 + 0.0172 + 0.1, 9);
    expect(costUsd("gpt-6.2-sol", { ...u, cache_read_tokens: 172_001 })).toBeCloseTo((0.2 + 0.0172001) * 2 + 0.15, 9);
    expect(costUsd("gpt-6.3-astra", u)).toBeCloseTo(0.8 + 0.04 + 0.4, 9);
    expect(costUsd("gpt-5.4-mini", { ...u, cache_read_tokens: 3e5 })).toBeCloseTo(0.075 + 0.0225 + 0.045, 9);
  });
});
describe("SQL twins", () => {
  it("costSql is 0 for an unpriced model and wraps the long tier for haiku 5.5", () => {
    expect(costSql("gpt-x")).toBe("0");
    expect(costSql("")).toBe("0");
    expect(costSql("claude-haiku-5-5")).toContain("100000");
    expect(costSql("claude-opus-5-5")).not.toContain("100000");
    expect(costSql("claude-opus-5-5")).toContain("speed = 'fast'");
  });
  it("opusCostSql reprices at claude-opus-5-5", () => {
    expect(OPUS_EQUIVALENT_MODEL).toBe("claude-opus-5-5");
    const s = opusCostSql();
    for (const x of ["m.input_tokens * 4", "* 5 ", "* 8 ", "m.cache_read_tokens * 0.2", "m.output_tokens * 20"]) expect(s).toContain(x);
    expect(CACHE_WRITE_5M_SQL).toBe("greatest(m.cache_write_5m_tokens, m.cache_write_tokens - m.cache_write_1h_tokens)");
  });
});
