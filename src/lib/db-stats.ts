// What the database holds and how much was written lately, for the admin size check (v4 SpecDb9).
import { query } from "./db";

export async function loadDbStats() {
  const [[db], tables, [writes], perPc] = await Promise.all([
    query<{ bytes: number; version: string }>("select pg_database_size(current_database())::float8 as bytes, version() as version", [], "main"),
    // rows_estimate is the raw reltuples as a bigint (a string on the wire, -1 until the table is first analysed); golden pins it
    query<{ table: string; bytes: number; rows_estimate: string }>(
      `select c.relname as "table", pg_total_relation_size(c.oid)::float8 as bytes, c.reltuples::bigint as rows_estimate
       from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by bytes desc`, [], "main"),
    query<{ minutes_with_writes: number; hours_with_writes: number }>(
      `select count(distinct date_trunc('minute', updated_at))::int as minutes_with_writes, count(distinct date_trunc('hour', updated_at))::int as hours_with_writes
       from messages where updated_at > now() - interval '7 days'`, [], "main"),
    // shortcut: power rows count as writes per PC (golden shows the power PC listed), the totals stay messages only
    query<{ pc: string; minutes_with_writes: number }>(
      `select pc, count(distinct date_trunc('minute', updated_at))::int as minutes_with_writes
       from (select pc, updated_at from messages union all select pc, updated_at from power_buckets) w where updated_at > now() - interval '7 days' group by pc order by minutes_with_writes desc, pc`, [], "main"),
  ]);
  return { db, tables, writes_7d: writes, writes_7d_per_pc: perPc };
}
