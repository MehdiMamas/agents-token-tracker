import type { FilterState, RangeState } from "./dashboard-types";
import { normalizeFilters, normalizeRange } from "./filters";

// One browser tab, scoped to both the signed-in viewer and the selected account.
// A fresh tab still opens on the current window. Filter labels never go in the address.
const PREFIX = "ctt.selection.v1.";
export const selectionKey = (viewer: string, account: string | null) => PREFIX + JSON.stringify([viewer, account]);

export function storedSelection(key: string) {
  try { return sessionStorage.getItem(key) ?? ""; } catch { return ""; }
}

export function restoreSelection(raw: string, base: RangeState) {
  try {
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || !saved.filters) return { range: base, filters: null };
    const r = normalizeRange(saved.range);
    // A shift and a reset period belong only to their original live preset.
    const range = "preset" in r && "preset" in base && r.preset === base.preset ? r : base;
    return { range, filters: normalizeFilters(saved.filters) };
  } catch { return { range: base, filters: null }; }
}

export function saveSelection(key: string, range: RangeState, filters: FilterState) {
  const raw = JSON.stringify({ range, filters });
  try { sessionStorage.setItem(key, raw); } catch { /* still works in memory */ }
  return raw;
}

export function forgetSelections() {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
  } catch { /* browser storage is disabled */ }
}
