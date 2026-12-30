// Stored plan and price per account, and what the account used this month (v4 HelperBranches13, account-plan-db).
import { monthBounds, type Plan } from "./account-plan";
import { query } from "./db";

export type StoredPlan = { account: string; plan: Plan; monthly_usd: number; updated_at: string };

export async function getAccountPlan(account: string): Promise<StoredPlan | null> {
  const [r] = await query<StoredPlan>("select account, plan, monthly_usd, updated_at::text as updated_at from account_plans where account = $1", [account]);
  return r ?? null;
}

export async function setAccountPlan(account: string, input: { plan: Plan; monthly_usd: number }): Promise<StoredPlan> {
  const [r] = await query<StoredPlan>(
    `insert into account_plans (account, plan, monthly_usd) values ($1,$2,$3)
     on conflict (account) do update set plan = excluded.plan, monthly_usd = excluded.monthly_usd, updated_at = now()
     returning account, plan, monthly_usd, updated_at::text as updated_at`,
    [account, input.plan, input.monthly_usd], "main");
  return r;
}

/** Cost of the account's messages in the UTC month of `now`; "unknown" is the rows with no account. */
export async function monthUsageUsd(account: string, now: Date): Promise<number> {
  const { start, end } = monthBounds(now);
  const unknown = account === "unknown";
  const [r] = await query<{ usd: number | null }>(
    `select sum(cost_usd)::float8 as usd from messages where ts >= $1 and ts < $2 and ${unknown ? "account is null" : "account = $3"}`,
    unknown ? [new Date(start).toISOString(), new Date(end).toISOString()] : [new Date(start).toISOString(), new Date(end).toISOString(), account]);
  return r?.usd ?? 0;
}
