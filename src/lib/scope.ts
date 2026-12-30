// Who may see what: SQL filters and masks for scoped viewers, plus in-memory twins (v4 HelperBranches7).
export type Viewer = { id: string; mode: "own" | "account"; accounts: string[]; unknown: Record<string, number> };

export const PROMPT_SQL_LEN = 160;
export const UNKNOWN_PC = "Unknown PC";
const SLUG = /^[a-z0-9_-]{1,40}$/;
const ACCOUNT = /^[A-Za-z0-9._:@+-]{1,200}$/;

export function slugOrThrow(id: string): string {
  if (!SLUG.test(id)) throw new Error("bad person id");
  return id;
}
export const unknownId = (n: number) => `unknown-${n}`;
export const unknownName = (n: number) => `Unknown ${n}`;
export const isUnknownId = (id: unknown) => typeof id === "string" && /^unknown(-\d+)?$/.test(id);

/** " and (...)" limiting rows to the viewer's accounts; "" when the viewer sees everything. */
export function ownSql(viewer: Viewer | null, alias = "m"): string {
  if (!viewer) return "";
  const ids = viewer.accounts.filter((a) => ACCOUNT.test(a));
  const named = ids.filter((a) => a !== "unknown");
  const parts: string[] = [];
  if (named.length) parts.push(`${alias}.account in (${named.map((a) => `'${a}'`).join(", ")})`);
  if (ids.includes("unknown")) parts.push(`${alias}.account is null`);
  return parts.length ? ` and (${parts.join(" or ")})` : " and false";
}

export const masks = (viewer: Viewer | null): viewer is Viewer => viewer?.mode === "own";

/** Other people become unknown-N (numbered) or unknown. */
export function maskPerson(viewer: Viewer | null, col = "m.person"): string {
  if (!masks(viewer)) return col;
  const arms = Object.entries(viewer.unknown).map(([id, n]) => ` when '${slugOrThrow(id)}' then '${unknownId(n)}'`).join("");
  return `(case ${col} when '${slugOrThrow(viewer.id)}' then ${col}${arms} else 'unknown' end)`;
}
export function maskCol(viewer: Viewer | null, col: string, personCol = "m.person", mask = "null"): string {
  return masks(viewer) ? `(case when ${personCol} = '${slugOrThrow(viewer.id)}' then ${col} else ${mask} end)` : col;
}
export const maskPrompt = (viewer: Viewer | null, col: string, personCol = "m.person", len = PROMPT_SQL_LEN) => `left(${maskCol(viewer, col, personCol)}, ${len})`;
export const maskPc = (viewer: Viewer | null, col = "m.pc", personCol = "m.person") => maskCol(viewer, col, personCol, `'${UNKNOWN_PC}'`);
export const maskSessionId = (viewer: Viewer | null, sid: string, pc: string, personCol = "m.person") =>
  maskCol(viewer, sid, personCol, `'anon-' || substr(md5(${pc} || '/' || ${sid}), 1, 12)`);

export function personFor(viewer: Viewer | null, person: string | null): string | null {
  if (!masks(viewer) || person === null || person === viewer.id) return person;
  const n = viewer.unknown[person];
  return n ? unknownId(n) : "unknown";
}
export const pcFor = (viewer: Viewer | null, pc: string, person: string | null) => (!masks(viewer) || person === viewer.id ? pc : UNKNOWN_PC);
export const hideFor = <T>(viewer: Viewer | null, value: T, person: string | null): T | null => (!masks(viewer) || person === viewer.id ? value : null);
export function unknownNames(viewer: Viewer | null): Record<string, string> {
  const out: Record<string, string> = { unknown: "Unknown" };
  for (const n of Object.values(viewer?.unknown ?? {})) out[unknownId(n)] = unknownName(n);
  return out;
}
