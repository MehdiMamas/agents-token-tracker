import { accountIds } from "./accounts-shared";
import { loadSeries } from "./dashboard-data";
import type { DashboardResponse, SeriesPoint } from "./dashboard-types";
import type { StatsScope } from "./stats";
import { toolOf } from "./tools";
import { viewerForAccount } from "./viewer";

/** One explicitly selected, visible account per tool. Never substitute an account
 * if the selection has become invalid since the picker opened. */
export async function compareAgents(
  selection: string, available: { account: string }[], f: StatsScope,
  range: DashboardResponse["range"], primary: SeriesPoint[],
) {
  const ids = accountIds(selection);
  if (!f.account || !ids.includes(f.account) || ids.length < 2 || new Set(ids.map(toolOf)).size !== ids.length) return;
  if (ids.some((id) => !available.some((a) => a.account === id) || (f.viewer && !f.viewer.accounts.includes(id)))) return;

  return Promise.all(ids.map(async (account) => {
    const rows = account === f.account ? primary : await loadSeries(
      { ...f, account, viewer: await viewerForAccount(f.viewer ?? null, account) }, range.by, range.tz, range,
    );
    // loadSeries fills exactly the same buckets for every account, even when empty.
    return { id: toolOf(account).id, values: rows.map((r) => ({ tokens: r.totalTokens, cost: r.totalCost })) };
  }));
}
