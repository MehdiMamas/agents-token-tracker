import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ModelMix } from "@/components/dashboard/kpi-tiles";
import { modelColor, NO_MODEL } from "@/lib/model-names";

const count = (tokens: number) => ({ tokens, cost: 0 });

it("adds raw token increments by exact model, including unpriced and unnamed usage", () => {
  const html = renderToStaticMarkup(createElement(ModelMix, { series: [
    { models: { "gpt-6.3-astra": count(1_000_000), "gpt-6.2-astra": count(100_000) } },
    { models: { "gpt-6.3-astra": count(123), [NO_MODEL]: count(1) } },
  ] }));
  for (const text of ["GPT-6.3 Astra", "GPT-6.2 Astra", "1,000,123", "100,000", "Not named in the log", "&lt;1%", modelColor("gpt-6.3-astra")]) {
    expect(html).toContain(text);
  }
});

it("omits a mix with no tokens", () => {
  expect(renderToStaticMarkup(createElement(ModelMix, { series: [{}, { models: { a: count(0) } }] }))).toBe("");
});
