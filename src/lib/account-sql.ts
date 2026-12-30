import { claudeSql } from "./tools";

type Cond = { sql: string; args: unknown[] };
const ids = (spec: string) => spec.split(",").map((s) => s.trim()).filter(Boolean);

// No single account means every Claude one. Another tool's figures are only ever shown for a picked account of it.

/** Account filter as SQL; "unknown" means the column is null. `at` is the placeholder number. */
export function acctCond(spec: string | null | undefined, col: string, at: number): Cond {
  if (!spec || spec === "all") return { sql: claudeSql(col), args: [] };
  const all = ids(spec);
  const named = all.filter((i) => i !== "unknown");
  const unknown = named.length < all.length;
  if (!named.length) return unknown ? { sql: `${col} is null`, args: [] } : { sql: "true", args: [] };
  const test = named.length === 1 ? `${col} = $${at}` : `${col} = any($${at}::text[])`;
  const arg = named.length === 1 ? named[0] : named;
  return { sql: unknown ? `(${test} or ${col} is null)` : test, args: [arg] };
}

/** Same for text columns where "unknown" is a stored word, not null. */
export function acctCondText(spec: string | null | undefined, col: string, at: number): Cond {
  if (!spec || spec === "all") return { sql: claudeSql(col), args: [] };
  const all = ids(spec);
  if (all.length === 1) return { sql: `${col} = $${at}`, args: [all[0]] };
  return { sql: `${col} = any($${at}::text[])`, args: [all] };
}
