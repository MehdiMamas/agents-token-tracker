// The WHERE shared by the range loaders: a time window, the account selection and the viewer's own accounts (v4 SpecApi3-4).
import { acctCond } from "./account-sql";
import { rangeIso } from "./buckets";
import { ownSql, type Viewer } from "./scope";
import { normalizeTz } from "./tz";

type R = { from: string; to: string; tz?: string };
/** $1 = from, $2 = to (exclusive), $3 = tz, then the account argument. `ts` and `account` are columns of `alias`. */
export function rangeWhere(range: R, account: string | null | undefined, scope: Viewer | null, alias = "m") {
  const tz = normalizeTz(range.tz), [from, to] = rangeIso(range.from, range.to, tz);
  const acct = acctCond(account, `${alias}.account`, 4);
  return { tz, where: `$3::text is not null and ${alias}.ts >= $1::timestamptz and ${alias}.ts < $2::timestamptz and ${acct.sql}${ownSql(scope, alias)}`, args: [from, to, tz, ...acct.args] as unknown[] };
}
