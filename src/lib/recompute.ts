// SQL twin of costUsd for repricing stored messages (v4 SpecMoney4). The update loop that runs it is the data slice's.
import { query } from "./db";
import { backfillResets } from "./limits";
import { priceFor } from "./pricing";

export function costSql(model: string): string {
  const p = priceFor(model);
  if (!p) return "0";
  const w5 = "greatest(cache_write_5m_tokens, cache_write_tokens - cache_write_1h_tokens)";
  const at = (i: number, o: number, r: number) =>
    `(input_tokens * ${i} + ${w5} * ${i * 1.25} + cache_write_1h_tokens * ${i * 2} + cache_read_tokens * ${r} + output_tokens * ${o}) / 1e6`;
  let usd = at(p.input, p.output, p.cacheRead);
  if (p.longThreshold !== undefined) {
    const prompt = `(input_tokens + cache_read_tokens + ${w5} + cache_write_1h_tokens)`;
    usd = `(case when ${prompt} > ${p.longThreshold} then ${at(p.longInput!, p.longOutput!, p.longCacheRead!)} else ${usd} end)`;
  }
  return `(case when speed = 'fast' then ${p.fast ?? 2} else 1 end) * ${usd}`;
}

/** Reprice stored messages from the current price table in one statement that touches only rows whose cost changes (no per-model loop, no rewrite of unchanged rows); the count is every message priced, as before. */
export async function recomputeCosts(): Promise<{ models: number; messages: number }> {
  const models = (await query<{ model: string | null }>("select distinct model from messages", [], "main")).map((r) => r.model);
  const named = models.filter((m): m is string => m !== null);
  if (!models.length) return { models: 0, messages: 0 };
  const priced = `(case when false then 0 ${named.map((_, i) => `when model = $${i + 1} then ${costSql(named[i])}`).join(" ")} else ${costSql("")} end)`;
  const done = await query<{ n: number }>(`with u as (update messages set cost_usd = ${priced} where cost_usd is distinct from ${priced} returning 1) select (select count(*) from messages)::int n from (select count(*) from u) x`, named, "main");
  return { models: models.length, messages: done[0]?.n ?? 0 };
}

export const RECOMPUTE_PAGE = 5;
// shortcut: costs are repriced on the first page only (no cursor) and the pages rebuild reset history, golden settles which calls repeat
export async function recomputePage(cursor: string | null, rebuild: boolean) {
  const costs = cursor ? null : await recomputeCosts();
  const accounts = await query<{ account: string }>("select account from accounts where ($1::text is null or account > $1) order by account limit $2", [cursor, RECOMPUTE_PAGE + 1], "main");
  const page = accounts.slice(0, RECOMPUTE_PAGE);
  let resets = 0;
  for (const a of page) resets += await backfillResets(a.account, rebuild);
  return { ok: true, costs, resets, next: accounts.length > RECOMPUTE_PAGE ? `/api/recompute?cursor=${encodeURIComponent(page[page.length - 1].account)}${rebuild ? "&rebuild=1" : ""}` : null };
}
