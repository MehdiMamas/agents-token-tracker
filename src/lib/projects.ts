const JUNK_WORDS = new Set(["users", "home", "projects", "videos", "downloads", "documents", "desktop", "music", "pictures", "tmp", "temp", "scratchpad", "plans", "skills", "plugins", "memory", "logs", "dist", "workspace"]);
const JUNK_PATTERNS = [/^C--Users-/, /^new folder/i, /^tmp\./i, /^scratch-\d{4}-\d{2}-\d{2}-[0-9a-f]+$/i, /^v?\d+(\.\d+)+$/, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, /^[0-9a-f]{16,}$/i];

export function isJunkProject(name: string | null | undefined, persons: string[]): boolean {
  if (name == null) return true;
  const t = name.trim(), l = t.toLowerCase();
  if (t.length <= 2 || persons.some((p) => p.toLowerCase() === l) || t.startsWith(".") || JUNK_WORDS.has(l)) return true;
  return JUNK_PATTERNS.some((r) => r.test(t));
}
export const projectLabel = (name: string, persons: string[]) => (isJunkProject(name, persons) ? "(no project)" : name);

/** Projects counted as tooling: TRACKER_TOOLING, comma separated; a trailing * matches any ending. */
const tooling = () => (process.env.TRACKER_TOOLING ?? "claude-token-tracker").toLowerCase().split(",").map((t) => t.trim()).filter(Boolean);

export function isTooling(name: string | null | undefined): boolean {
  const l = (name ?? "").trim().toLowerCase();
  return !!l && tooling().some((t) => (t.endsWith("*") ? l.startsWith(t.slice(0, -1)) : l === t));
}
