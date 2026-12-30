import { PGlite } from "@electric-sql/pglite";
import { ensureSchema, query, setTestDb } from "@/lib/db";

export async function freshDb() {
  const db = new PGlite();
  setTestDb(db);
  await ensureSchema(db);
  return db;
}

type Msg = { id: string; sid: string; ts: string; model?: string; cost?: number; kind?: string | null; input?: number; output?: number; read?: number; write?: number; w1h?: number; category?: string | null; account?: string | null; pc?: string; person?: string; project?: string | null; branch?: string | null; speed?: string | null };
export const msg = (m: Msg) => query(
  `insert into messages (pc, message_id, person, session_id, ts, model, model_tier, agent_kind, category, project, branch, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, cost_usd, account, speed)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
  [m.pc ?? "pc1", m.id, m.person ?? "ann", m.sid, m.ts, m.model ?? "claude-opus-5-5", ((m.model ?? "claude-opus-5-5").match(/opus|sonnet|haiku|fable/) ?? ["other"])[0], m.kind ?? null, m.category ?? null, m.project ?? null, m.branch ?? null,
    m.input ?? 100, m.output ?? 50, m.read ?? 0, m.write ?? 0, m.w1h ?? 0, m.cost ?? 1, m.account === undefined ? "acc1" : m.account, m.speed ?? null]);
export const session = (sid: string, o: { kind?: string | null; prompt?: string | null; pc?: string; person?: string; issue?: string | null } = {}) => query(
  "insert into sessions (pc, session_id, person, agent_kind, first_prompt, issue) values ($1,$2,$3,$4,$5,$6)", [o.pc ?? "pc1", sid, o.person ?? "ann", o.kind ?? null, o.prompt ?? null, o.issue ?? null]);
