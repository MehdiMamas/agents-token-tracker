// Keeps recently read cards fresh in the background (one run at a time, claimed in card_cache).
import { WARM_KEY } from "./card-cache";
import { query } from "./db";

export { WARM_KEY };
export type WarmCard = { key: string; route: string; person: string; input: string };
/** Recomputes one card; false when it should be skipped (unknown route or person, claimed elsewhere, still fresh). */
export type Refresher = (card: WarmCard) => Promise<boolean>;

// Each card scans messages; warming every card read in 48 h ran the free-plan database out of memory (Aiven alert 2026-11-26).
export const WARM_MAX_CARDS = 8;

let defaultRefresher: Refresher = async () => false;
/** The card registry installs the real refresher here. */
export const setWarmRefresher = (r: Refresher) => { defaultRefresher = r; };

export async function warmHotCards(refresh: Refresher = defaultRefresher, startedAt = Date.now(), budgetMs = 240_000): Promise<number> {
  const got = await query(
    `insert into card_cache (key, route, person, input, body, computed_at, read_at, refreshing_until)
     values ($1,$1,'','','',now(),now(), now() + interval '10 minutes')
     on conflict (key) do update set refreshing_until = now() + interval '10 minutes' where card_cache.refreshing_until is null or card_cache.refreshing_until < now()
     returning key`,
    [WARM_KEY],
  );
  if (!got.length) return 0;
  const cards = await query<WarmCard>(
    "select key, route, person, input from card_cache where route <> $1 and body <> '' and read_at > now() - interval '2 hours' order by read_at desc limit 50",
    [WARM_KEY],
  );
  let done = 0;
  for (const c of cards) {
    if (Date.now() - startedAt >= budgetMs || done >= WARM_MAX_CARDS) break;
    try { if (await refresh(c)) done++; } catch (e) { console.error("warm failed", c.route, e instanceof Error ? e.message : e); }
  }
  await query("delete from card_cache where route <> $1 and read_at < now() - interval '3 days'", [WARM_KEY]);
  return done;
}
