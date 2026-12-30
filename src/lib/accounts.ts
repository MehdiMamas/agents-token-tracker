// The account list a viewer sees and how an ?account= parameter resolves (v4 HelperBranches7, SpecAuth6).
import { ownSql, type Viewer } from "./scope";
import { ALL_ACCOUNTS, chooseAccount, selectedAccounts, UNKNOWN_ACCOUNT, accountIds, type AccountInfo } from "./accounts-shared";
import { otherToolSql } from "./tools";
import { query } from "./db";

export type AccountEntry = AccountInfo & { organization: string | null; plan: string | null; firstSeen: string | null; lastSeen: string | null; pcs: string[] };
const SAFE = /^[0-9a-f]{16,64}$/;
const iso = (c: string) => `to_char(${c} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export async function listAccounts(viewer: Viewer | null): Promise<AccountEntry[]> {
  const scoped = viewer !== null;
  const mine = scoped ? viewer.accounts.filter((a) => SAFE.test(a)) : null;
  const ownPcs = viewer?.mode === "own" ? " and p.person = $2" : "";
  const [accts, pcs, toolPcs, unknown] = await Promise.all([
    scoped && !mine!.length ? Promise.resolve([]) : query<{ account: string; email: string | null; display_name: string | null; organization: string | null; plan: string | null; first_seen: string | null; last_seen: string | null }>(
      `select account, email, display_name, organization, plan, ${iso("first_seen")} as first_seen, ${iso("last_seen")} as last_seen from accounts where ($1::text[] is null or account = any($1::text[]))`, [mine]),
    scoped && !mine!.length ? Promise.resolve([]) : query<{ account: string; pc: string }>(
      `select p.account, p.pc from pcs p
        where p.account is not null and ($1::text[] is null or p.account = any($1::text[]))${ownPcs} order by p.pc`,
      viewer?.mode === "own" ? [mine, viewer.id] : [mine]),
    // a PC names only its Claude account; the devices of another tool's account are the ones that sent its answers
    scoped && !mine!.length ? Promise.resolve([]) : query<{ account: string; pc: string }>(
      `select distinct p.account, p.pc from messages p where ${otherToolSql("p.account")} and ($1::text[] is null or p.account = any($1::text[]))${ownPcs} order by p.pc`,
      viewer?.mode === "own" ? [mine, viewer.id] : [mine]),
    query<{ n: number }>(`select 1 as n from messages m where m.account is null${ownSql(viewer)} limit 1`),
  ]);
  const by = new Map<string, AccountEntry>();
  const entry = (account: string): AccountEntry => by.get(account) ?? (by.set(account, { account, email: null, displayName: null, organization: null, plan: null, firstSeen: null, lastSeen: null, pcs: [] }), by.get(account)!);
  for (const a of accts) Object.assign(entry(a.account), { email: a.email, displayName: a.display_name, organization: a.organization, plan: a.plan, firstSeen: a.first_seen, lastSeen: a.last_seen });
  for (const { account, pc } of [...pcs, ...toolPcs]) entry(account).pcs.push(pc);
  const newest = (e: AccountEntry) => e.lastSeen;
  const list = [...by.values()].sort((a, b) => {
    const x = newest(a), y = newest(b);
    return x === y ? a.account.localeCompare(b.account) : x === null ? 1 : y === null ? -1 : x < y ? 1 : -1;
  });
  if (unknown.length) list.push({ account: UNKNOWN_ACCOUNT, email: null, displayName: null, organization: null, plan: null, firstSeen: null, lastSeen: null, pcs: [] });
  return list;
}

/** A scoped caller only gets their own accounts; an unscoped caller's param is used as given, else the account the picker starts on. */
export async function resolveAccountParam(param: string | null, viewer: Viewer | null): Promise<string | null> {
  if (viewer) {
    const own = viewer.accounts;
    if (param === ALL_ACCOUNTS) return own.length > 1 ? ALL_ACCOUNTS : own[0] ?? null;
    const named = accountIds(param).filter((a) => own.includes(a));
    return named.length ? named.join(",") : own[0] ?? null;
  }
  if (param) return param;
  const pick = chooseAccount(await listAccounts(null), null);
  return pick.kind === "pick" ? pick.account : null;
}

export const accountInfo = <T extends AccountInfo>(list: T[], account: string): T | null => list.find((a) => a.account === account) ?? null;
// Several picked accounts (and "all") come back by id with Unknown last, so the header account is the lowest id (the old app's, checked by golden); the banner sorts them again by last seen.
const byId = <T extends { account: string }>(l: T[]) => [...l].sort((a, b) => (a.account === UNKNOWN_ACCOUNT ? 1 : b.account === UNKNOWN_ACCOUNT ? -1 : a.account.localeCompare(b.account)));
export const accountsInfo = <T extends AccountInfo>(list: T[], spec: string | null): T[] =>
  spec === ALL_ACCOUNTS || !spec ? byId(selectedAccounts(list, spec)) : accountIds(spec).flatMap((id) => list.filter((a) => a.account === id));
