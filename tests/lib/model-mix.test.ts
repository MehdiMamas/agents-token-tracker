import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ModelMix } from "@/components/usage/summary";
import { CODEX } from "@/lib/tools";
import { modelColor, NO_MODEL } from "@/lib/model-names";

const count = (tokens: number) => ({ tokens, cost: 0 });

it("adds raw token increments by exact model, including unpriced and unnamed usage", () => {
  const html = renderToStaticMarkup(createElement(ModelMix, { tool: CODEX, series: [
    { models: { "gpt-6.3-astra": count(1_000_000), "gpt-6.2-astra": count(100_000) } },
    { models: { "gpt-6.3-astra": count(123), [NO_MODEL]: count(1) } },
  ] }));
  for (const text of ["GPT-6.3 Astra", "GPT-6.2 Astra", "1,000,123", "100,000", "Not named in the log", "&lt;1%", modelColor("gpt-6.3-astra")]) {
    expect(html).toContain(text);
  }
});

it("keeps billions compact with the exact count on hover and for screen readers", () => {
  const html = renderToStaticMarkup(createElement(ModelMix, { tool: CODEX, series: [
    { models: { "claude-opus-5-5": count(1_234_567_890), "claude-haiku-4-5": count(1000) } },
  ] }));
  expect(html).toContain("Model mix");
  expect(html).toContain('aria-label="Exact token counts" aria-pressed="false"');
  expect(html).toContain('title="1,234,567,890"');
  expect(html).toContain('aria-hidden="true">1.23B</span>');
  expect(html).toContain('class="sr-only">1,234,567,890</span>');
  expect(html).toContain('title="Opus 5.5: 1.23B (100%) · 1,234,567,890"');
  expect(html).toContain(">&lt;1%</span>");
});

it("shows an empty state with no tokens", () => {
  expect(renderToStaticMarkup(createElement(ModelMix, { tool: CODEX, series: [{}, { models: { a: count(0) } }] }))).toContain("No tokens in this range.");
});
