// Coercion at the upload boundary: every value is clamped, never trusted.
import { BadRequest } from "./errors";

export type Obj = Record<string, unknown>;

/** Text cut to max, without what PostgreSQL's JSON refuses (NUL, and half an emoji, which the cut can leave): one such character fails the whole upload, on every try. */
export const cut = (text: string, max: number) => text.slice(0, max).replaceAll("\0", "").toWellFormed();
export function str(v: unknown, max = 200): string | null {
  return v === null || v === undefined || v === "" ? null : cut(String(v), max) || null;
}
export function reqStr(v: unknown, field: string, max = 200): string {
  const s = str(v, max);
  if (!s) throw new BadRequest(`missing ${field}`);
  return s;
}
export function int(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
export const optInt = (v: unknown): number | null => (v === null || v === undefined ? null : Math.min(int(v), 100_000));
export function ts(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
/** Tool name -> call count: first 300 names, names cut to 120, zero counts dropped. */
export function counts(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!v || typeof v !== "object") return out;
  for (const [k, n] of Object.entries(v as Obj).slice(0, 300)) {
    const c = int(n);
    if (c) out[cut(k, 120)] = c;
  }
  return out;
}
export const optCounts = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? counts(v) : null);
export function list(v: unknown, field: string, max: number): Obj[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new BadRequest(`${field} must be a list`);
  if (v.length > max) throw new BadRequest(`too many ${field} (max ${max})`);
  return v.filter((x): x is Obj => !!x && typeof x === "object");
}
