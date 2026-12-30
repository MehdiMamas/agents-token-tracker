// Account ids and the picked selection. The dashboard shows one account at a time; the reading code also takes "all" (every Claude
// account, never another tool's) or up to 50 ids joined by commas. Safe for the browser.
import { CODEX, accountOf, isClaudeAccount, toolOf, type Tool } from "./tools";

export const UNKNOWN_ACCOUNT = "unknown";
export const ALL_ACCOUNTS = "all";
export const ACCOUNT_COOKIE = "ctt_account";
export const ACCOUNT_COOKIE_MAX_AGE = 31_536_000;
export const MAX_PICKED = 50;
/** The id the plugin gives Codex answers whose log names no account and fits none: account_hash(None) in ctt_reader.py. */
export const CODEX_NOT_RECORDED = accountOf(CODEX, "fd4983398a9f6fb4f625a583aaddd642a03110326d3211e32c09daaa3dc528ac");
const VALID = /^([0-9a-f]{16,64}|unknown)$/;

export type AccountInfo = { account: string; email: string | null; displayName: string | null };

export const normalizeAccount = (v: unknown): string | null => (typeof v === "string" && VALID.test(v) ? v : null);
export function accountLabel(a: AccountInfo): string {
  const { prefix, name } = toolOf(a.account), start = prefix?.length ?? 0;
  return a.email || a.displayName || (a.account === UNKNOWN_ACCOUNT ? "Unknown account" : a.account === CODEX_NOT_RECORDED ? "Codex, account not recorded" : `${prefix ? `${name} account` : "Account"} ${a.account.slice(start, start + 8)}`);
}
/** "Codex · name" where a Claude account can carry the same email. */
export const accountTitle = (a: AccountInfo) => (!isClaudeAccount(a.account) && a.account !== CODEX_NOT_RECORDED && (a.email || a.displayName) ? `${toolOf(a.account).name} · ${accountLabel(a)}` : accountLabel(a));
/** "ChatGPT Plus" from the plan word a tool records ("plus"); null when it records none. */
export const planName = (tool: Tool, plan: string | null | undefined) => (plan ? `${tool.plan} ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : null);
export function normalizeAccountSpec(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (v === ALL_ACCOUNTS) return v;
  const parts = v.split(",").map(normalizeAccount);
  if (parts.some((p) => !p)) return null;
  const ids = [...new Set(parts as string[])].sort();
  return ids.length > MAX_PICKED ? null : ids.join(",");
}
export const accountIds = (spec: string | null | undefined): string[] => (!spec || spec === ALL_ACCOUNTS ? [] : spec.split(",").filter(Boolean));
export const isMultiAccount = (spec: string) => spec === ALL_ACCOUNTS || accountIds(spec).length > 1;
export function selectedAccounts<T extends { account: string }>(accounts: T[], spec: string | null | undefined): T[] {
  if (spec === ALL_ACCOUNTS) return accounts.filter((a) => isClaudeAccount(a.account));
  const ids = accountIds(spec);
  return accounts.filter((a) => ids.includes(a.account));
}
/** One account, always: the remembered one while it exists, else the first Claude account of the list (newest first), else the first. */
export function chooseAccount(accounts: { account: string }[], remembered: string | null):
  { kind: "none" } | { kind: "pick"; account: string; why: "single" | "remembered" | "default" } {
  if (!accounts.length) return { kind: "none" };
  if (accounts.length === 1) return { kind: "pick", account: accounts[0].account, why: "single" };
  const [alive, ...more] = accounts.filter((a) => accountIds(remembered).includes(a.account));
  if (alive && !more.length) return { kind: "pick", account: alive.account, why: "remembered" };
  return { kind: "pick", account: (accounts.find((a) => isClaudeAccount(a.account) && a.account !== UNKNOWN_ACCOUNT) ?? accounts[0]).account, why: "default" };
}
export function accountFromCookieHeader(header: string | null | undefined): string | null {
  const m = /(?:^|;\s*)ctt_account=([^;]*)/.exec(header ?? "");
  if (!m || !m[1]) return null;
  let v = m[1];
  try { v = decodeURIComponent(v); } catch { /* a broken escape is used as it is */ }
  return normalizeAccountSpec(v);
}
