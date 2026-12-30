// Exact model names for charts, legends and lists: every model keeps its own name and shade, grouped by family. Safe for the browser.
import { modelTier, PRICED_MODELS } from "./pricing";
import { asTier, TIER_NAME, TIERS, type Tier } from "./tiers";

/** The key of an answer whose log names no model. */
export const NO_MODEL = "(no model)";
const isTier = (k: string): k is Tier => (TIERS as readonly string[]).includes(k);

/** One key per model: a release date or [1m] suffix is the same model. */
export const modelKey = (model: string | null | undefined): string =>
  (model ?? "").trim().toLowerCase().replace(/\[1m\]$/, "").replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "") || NO_MODEL;

const cap = (s: string) => s.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
/** "claude-opus-5-6" is "Opus 5.6", "gpt-6.3-astra" is "GPT-6.3 Astra"; a name of another shape is shown as it is. A family key keeps its family name. */
export function modelName(key: string): string {
  if (key === NO_MODEL) return "Not named in the log";
  if (isTier(key)) return TIER_NAME[key];
  const k = modelKey(key);
  const c = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(k);
  if (c) return `${cap(c[1])} ${c[2]}${c[3] ? `.${c[3]}` : ""}`;
  const old = /^claude-(\d+)(?:-(\d+))?-([a-z]+)$/.exec(k);
  if (old) return `${cap(old[3])} ${old[1]}${old[2] ? `.${old[2]}` : ""}`;
  const g = /^gpt-(\d+(?:\.\d+)?[a-z]?)(?:-([a-z-]+))?$/.exec(k);
  if (g) return `GPT-${g[1]}${g[2] ? ` ${cap(g[2])}` : ""}`;
  return key;
}
export const familyOf = (key: string): Tier => (isTier(key) ? key : asTier(modelTier(key)));

function version(key: string): number {
  const m = /(\d+)(?:[.-](\d+))?/.exec(key);
  return m ? Number(m[1]) * 100 + Number(m[2] ?? 0) : 0;
}
/** Families in their fixed order, the newest model of a family first. */
export const sortModels = (keys: Iterable<string>): string[] =>
  [...new Set(keys)].sort((a, b) => TIERS.indexOf(familyOf(a)) - TIERS.indexOf(familyOf(b)) || version(b) - version(a) || a.localeCompare(b));

const KNOWN = new Map<Tier, string[]>();
for (const k of sortModels(PRICED_MODELS)) KNOWN.set(familyOf(k), [...(KNOWN.get(familyOf(k)) ?? []), k]);
const SHADES = ["", "55%, var(--card)", "65%, var(--foreground)", "32%, var(--card)", "40%, var(--foreground)"];
/** The family's colour for its newest model, a fixed lighter or darker shade for each older one, so a model looks the same on every card. */
export function modelColor(key: string): string {
  const t = familyOf(key), base = `var(--tier-${t})`;
  if (isTier(key) || key === NO_MODEL) return base;
  const at = KNOWN.get(t)?.indexOf(modelKey(key)) ?? -1;
  const n = at >= 0 ? at : t === "other" ? [...key].reduce((s, c) => s + c.charCodeAt(0), 0) : 0;
  const shade = SHADES[n % SHADES.length];
  return shade ? `color-mix(in oklab, ${base} ${shade})` : base;
}
