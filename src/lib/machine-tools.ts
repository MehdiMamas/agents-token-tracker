import { query } from "./db";
import type { Viewer } from "./scope";
import { toolOf } from "./tools";

export type MachineTool = {
  pc: string; tool: string;
  uploaded: string | null; reading: string | null; oldest: string | null;
};

const iso = (column: string) => `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** pcs.last_upload_at is shared by tools. Use each tool's message receipt times
 * and successful limit checks. Only original samples count for the oldest record. */
export async function loadMachineTools(viewer: Viewer | null): Promise<MachineTool[]> {
  const visible = `pc not like 'ci:%'
    and ($1::text[] is null or coalesce(account, 'unknown') = any($1::text[]))
    and ($2::text is null or person = $2)`;
  const rows = await query<Omit<MachineTool, "tool"> & { account: string | null }>(
    `select pc, account, ${iso("max(updated_at)")} uploaded, null reading, ${iso("min(ts)")} oldest
       from messages where ${visible} group by pc, account
     union all
     select pc, account, null, ${iso("max(greatest(captured_at, checked_at))")}, ${iso("min(captured_at)")}
       from limit_snapshots where ${visible} group by pc, account`,
    [viewer?.accounts ?? null, viewer?.mode === "own" ? viewer.id : null],
  );
  const byTool = new Map<string, MachineTool>();
  for (const { pc, account, uploaded, reading, oldest } of rows) {
    const tool = toolOf(account).id, key = JSON.stringify([pc, tool]);
    const r = byTool.get(key) ?? { pc, tool, uploaded: null, reading: null, oldest: null };
    if (uploaded && (!r.uploaded || uploaded > r.uploaded)) r.uploaded = uploaded;
    if (reading && (!r.reading || reading > r.reading)) r.reading = reading;
    if (oldest && (!r.oldest || oldest < r.oldest)) r.oldest = oldest;
    byTool.set(key, r);
  }
  return [...byTool.values()].sort((a, b) => a.pc.localeCompare(b.pc) || a.tool.localeCompare(b.tool));
}
