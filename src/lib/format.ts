import { asTier } from "./tiers";

const grouped = (n: number) => Math.round(n).toLocaleString("en-US");

export function compact(n: number): string {
  const abs = Math.abs(n);
  const unit = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]].find(([u]) => abs >= (u as number));
  if (!unit) return String(Math.round(n));
  const v = n / (unit[0] as number), a = Math.abs(v);
  return v.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : 2).replace(/\.0+$|(\.\d*[1-9])0+$/, "$1") + unit[1];
}

export function usd(n: number): string {
  if (!(n > 0)) return "$0";
  if (n >= 10_000) return `$${compact(n)}`;
  if (n >= 100) return `$${grouped(n)}`;
  return `$${n.toFixed(n >= 0.01 ? 2 : 3)}`;
}
export const int = grouped;

export const tierOf = (t: string): string => asTier(t);
export const splitTierOf = (t: string) => (t === "opus-helper" ? t : tierOf(t));

export const stripWorktree = (project: string | null | undefined) =>
  (project ?? "").replace(/[\\/]\.(?:worktrees?|claude[\\/]worktrees)(?:[\\/].*)?$/i, "").replace(/\/+$/, "");

const WAKE: Record<string, string> = {
  user: "You", "task-notification": "Task finished", idle: "Helper idle", teammate: "Teammate message",
  system: "System/hook", subagent: "Subagent work", mod: "Mod calls", unknown: "Unknown",
};
export const wakeLabel = (k: string) => WAKE[k] ?? k;

export const rootSql = (alias = "m") => `regexp_replace(split_part(${alias}.session_id, '/', 1), '^mr:', '')`;
export const wakeKeySql = (alias = "m") =>
  `case when ${alias}.session_id like 'mr:%' then 'mod' when ${alias}.session_id like '%/%' then 'subagent' else coalesce(${alias}.wake_source, 'unknown') end`;
export const splitTierSql = (alias = "m") =>
  `case when ${alias}.model_tier = 'opus' and coalesce(${alias}.agent_kind, case when ${alias}.session_id like '%/%' then 'subagent' else 'main' end) <> 'main' then 'opus-helper' else ${alias}.model_tier end`;
