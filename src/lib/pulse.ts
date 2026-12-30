// The change marker the dashboard polls: the newest upload from the selected accounts' PCs (v4 HelperBranches6).
import { accountIds } from "./accounts-shared";
import { isClaudeAccount } from "./tools";
import { query } from "./db";
import { ownSql, type Viewer } from "./scope";

export async function pulseVersion(scope: Viewer | null, account: string | null | undefined): Promise<string | null> {
  const ids = accountIds(account), named = ids.filter((i) => i !== "unknown");
  // A PC names only its Claude account, so a Codex account's own last upload is its change marker.
  if (ids.length && !ids.some(isClaudeAccount)) {
    const mine = scope ? ids.filter((i) => scope.accounts.includes(i)) : ids;
    const [c] = await query<{ v: string | null }>(`select to_char(max(last_seen) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') v from accounts where account = any($1::text[])`, [mine]);
    return c?.v ?? null;
  }
  const args: unknown[] = named.length ? [named] : [];
  const parts = [named.length ? "(p.account = any($1::text[]) or p.prev_account = any($1::text[]))" : "", named.length < ids.length ? "p.account is null" : ""].filter(Boolean);
  const where = !account || account === "all" ? "true" : parts.length ? `(${parts.join(" or ")})` : "false";
  const [r] = await query<{ v: string | null }>(
    `select to_char(max(p.last_upload_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') v from pcs p where ${where}${ownSql(scope, "p")}`, args);
  return r?.v ?? null;
}
