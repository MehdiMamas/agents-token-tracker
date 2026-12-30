import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TokenKinds } from "@/components/usage/session-details";
import { query } from "@/lib/db";
import { loadSessionDetail } from "@/lib/stats";
import { freshDb, msg } from "./helpers-seed";

it("counts the four normalized parts once and keeps reasoning inside output", async () => {
  await freshDb();
  // Of 800 input tokens, 300 were cached. The reader already separates them.
  await msg({ id: "answer", sid: "sample", ts: "2026-11-01T12:00Z", input: 500, read: 300, output: 200 });
  await query("update messages set thinking_tokens = 50 where message_id = 'answer'");
  const s = await loadSessionDetail("sample", {});
  expect(s).toMatchObject({ tokens: 1000, input: 500, cache_read: 300, cache_write: 0, output: 200, thinking: 50 });
  const html = renderToStaticMarkup(createElement(TokenKinds, { counts: s! }));
  expect(html.match(/<li>/g)).toHaveLength(4);
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  expect(text).toBe("Fresh input 500 50% Cache reads 300 30% Cache writes 0 0% Output 200 20% of which reasoning 50");
});

it("distinguishes missing values from zero and omits a known zero reasoning count", () => {
  const counts = { tokens: 0, input: 0, cache_read: null, output: 0, thinking: 0 };
  const html = renderToStaticMarkup(createElement(TokenKinds, { counts }));
  expect(html.match(/unknown/g)).toHaveLength(2);
  expect(html).not.toContain("reasoning");
  expect(html).not.toContain("%");
});

it("keeps nonzero cache writes and missing reasoning distinct even without a total", () => {
  const html = renderToStaticMarkup(createElement(TokenKinds, { counts: {
    input: 10, cache_read: 20, cache_write: 30, output: 40,
  } }));
  expect(html).toContain(">30<");
  expect(html).toContain("of which reasoning");
  expect(html).toContain("unknown");
  expect(html).not.toContain("%");
});
