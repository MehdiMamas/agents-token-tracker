import { query } from "./db";
import { Forbidden } from "./errors";

export const isCiPc = (pc: string) => pc.startsWith("ci:");

/** The first uploader owns a pc; CI pcs are shared and skip the check. */
export async function assertPcOwner(pc: string, person: string, clientVersion: string | null) {
  if (isCiPc(pc)) return;
  await query(`insert into pcs (pc, person, client_version) values ($1,$2,$3) on conflict do nothing`, [pc, person, clientVersion]);
  const [row] = await query<{ person: string }>(`select person from pcs where pc = $1`, [pc]);
  if (row && row.person !== person) throw new Forbidden(`pc ${pc} belongs to another person`);
}
