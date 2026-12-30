// Who a signed-in person is allowed to see: their accounts, the numbering of other people, per-account narrowing (v4 HelperBranches7).
import { acctCond } from "./account-sql";
import { ALL_ACCOUNTS, accountIds } from "./accounts-shared";
import { query } from "./db";
import type { Scope } from "./auth";
import type { Viewer } from "./scope";

/** Accounts seen on the person's messages and readings, plus "add" overrides, minus "remove" overrides (remove wins). */
export async function accountsOf(person: string): Promise<string[]> {
  const rows = await query<{ account: string }>(
    `select a.account from (
       select distinct coalesce(account, 'unknown') as account from messages where person = $1
       union select account from limit_snapshots where person = $1
       union select account from person_accounts where person = $1 and mode = 'add') a
     where a.account not in (select account from person_accounts where person = $1 and mode = 'remove')
     order by a.account`,
    [person],
  );
  return rows.map((r) => r.account);
}

/** Other people on these accounts, ranked by first activity (nulls last, then id), numbered from 1. */
export async function unknownNumbers(person: string, accounts: string[]): Promise<Record<string, number>> {
  if (!accounts.length) return {};
  const m = acctCond(accounts.join(","), "account", 2);
  const rows = await query<{ person: string }>(
    `select person from (
       select person, min(ts) as t from messages where person <> $1 and ${m.sql} group by person
       union all select person, min(captured_at) from limit_snapshots where person <> $1 and account = any($${m.args.length ? 3 : 2}::text[]) group by person) x
     group by person order by min(t) nulls last, person`,
    m.args.length ? [person, ...m.args, accounts] : [person, accounts],
  );
  return Object.fromEntries(rows.map((r, i) => [r.person, i + 1]));
}

export async function viewerOf(person: { id: string; scope: Scope }): Promise<Viewer | null> {
  if (person.scope === "all") return null;
  const accounts = await accountsOf(person.id);
  if (person.scope === "account") return { id: person.id, mode: "account", accounts, unknown: {} };
  return { id: person.id, mode: "own", accounts, unknown: await unknownNumbers(person.id, accounts) };
}

export type Override = "auto" | "add" | "remove";
/** The person's effective accounts, their overrides, and every known account for the picker (email and name may be null). */
export async function accountSettings(person: string) {
  const [accounts, overrides, known] = await Promise.all([
    accountsOf(person),
    query<{ account: string; mode: "add" | "remove" }>("select account, mode from person_accounts where person = $1 order by account", [person]),
    query<{ account: string; email: string | null; display_name: string | null }>("select account, email, display_name from accounts order by account"),
  ]);
  return { accounts, overrides, known };
}

export async function setAccountOverride(person: string, account: string, mode: Override): Promise<void> {
  if (mode === "auto") {
    await query("delete from person_accounts where person = $1 and account = $2", [person, account], "main");
    return;
  }
  await query(
    "insert into person_accounts (person, account, mode) values ($1,$2,$3) on conflict (person, account) do update set mode = excluded.mode",
    [person, account, mode], "main",
  );
}

/** A masked viewer narrowed to the picked accounts; the numbering restarts inside that selection. */
export async function viewerForAccount(viewer: Viewer | null, account: string | null | undefined): Promise<Viewer | null> {
  if (!viewer || viewer.mode !== "own" || !account || account === ALL_ACCOUNTS) return viewer;
  const picked = accountIds(account).filter((a) => viewer.accounts.includes(a));
  if (!picked.length) return viewer;
  return { ...viewer, unknown: await unknownNumbers(viewer.id, picked) };
}
