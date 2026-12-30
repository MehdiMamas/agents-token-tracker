// Machines tab rules: Live/Stale/Off, row order, labels (v4 SpecUiB1, GenUiD5 "machines/model.ts", GenUiC7).
import type { PcStatus } from "./dashboard-types";
import { compareVersions } from "./pc-status";

export const SILENT_AFTER_MS = 6 * 3600_000;
export const OFF_AFTER_MS = 72 * 3600_000;
export const SEARCH_FROM = 7;
export const SHOW_FIRST = 10;
export type MachineState = "live" | "stale" | "off";

/** Live under 6 h since the last upload, Stale under 72 h, else Off; an unreadable time is Off. */
export function machineState(lastUpload: string | null | undefined, now: number): MachineState {
  const t = Date.parse(lastUpload ?? "");
  if (!Number.isFinite(t)) return "off";
  const age = now - t;
  return age < SILENT_AFTER_MS ? "live" : age < OFF_AFTER_MS ? "stale" : "off";
}

/** "Person 2" for unknown-2, "Someone" for unknown, else the saved name or the id with a capital first letter. */
export function personLabel(id: string, names: Record<string, string>): string {
  const m = /^unknown-(\d+)$/.exec(id);
  if (m) return `Person ${m[1]}`;
  if (id === "unknown") return "Someone";
  return names[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** "0 h" when nothing, "45 min" under an hour, "6.5 h" under 10 h, else whole hours. */
export function activeText(minutes: number | null | undefined): string {
  if (!(minutes && minutes > 0)) return "0 h";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = minutes / 60;
  return h < 10 ? `${h.toFixed(1)} h` : `${Math.round(h)} h`;
}

// shortcut: "N min ago" under an hour, "N h ago" under 48 h, then days; golden masks the text, the frames show only these three shapes.
export function agoText(iso: string | null | undefined, now: number): string {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "never";
  const m = Math.floor(Math.max(0, now - t) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`;
}

const RANK = { off: 0, stale: 1, live: 2 } as const;
export type MachineRow = { pc: string; person: string; version: string | null; lastUpload: string | null; state: MachineState; outdated: boolean; minutes: number; tokens: number };

/** Off first, then Stale, then Live; outdated plugin first within a state; then the newest upload. */
export function machineRows(pcs: PcStatus[], usage: { pc: string; tokens: number; active_minutes: number }[], newest: string | null, now: number): MachineRow[] {
  const use = new Map(usage.map((u) => [u.pc, u]));
  return pcs.map((p) => ({
    pc: p.pc, person: p.person, version: p.client_version, lastUpload: p.last_upload_at, state: machineState(p.last_upload_at, now),
    outdated: !!newest && compareVersions(p.client_version, newest) < 0, minutes: use.get(p.pc)?.active_minutes ?? 0, tokens: use.get(p.pc)?.tokens ?? 0,
  })).sort((a, b) => RANK[a.state] - RANK[b.state] || +b.outdated - +a.outdated || (Date.parse(b.lastUpload ?? "") || 0) - (Date.parse(a.lastUpload ?? "") || 0));
}
