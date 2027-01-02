// Shapes shared by the dashboard route, SQL and screens (v4 HelperBranches13, "dashboard-types.ts").
import type { AccountInfo } from "./accounts-shared";
import type { SessionWire } from "./session-list";
import type { TIERS } from "./session-view";

export const FACETS = ["person", "pc", "project", "category", "model", "kind"] as const;
export type Facet = (typeof FACETS)[number];
export type FilterState = Record<Facet, string[]>;
export const NO_PROJECT = "(no project)";

export type Tier = (typeof TIERS)[number];
export type RangePreset = "1" | "7" | "14" | "30" | "90" | "365" | "week" | "5h";
// shift is for week and 5h; period is for week (0 = before the first reset, k = after reset k, absent = whole week).
export type RangeState = { preset: RangePreset; shift?: number; period?: number } | { from: string; to: string };
export type ByChoice = "auto" | "hour" | "day";
export type Metric = "tokens" | "cost" | "pct";
export type PctWindow = "five_hour" | "seven_day";

export type DashboardRequest = {
  filters: FilterState; range: RangeState; by: ByChoice; metric: Metric; pctWindow: PctWindow;
  account: string | null; tz: string; ifVersion?: string | null;
};
export type DashboardUnchanged = { unchanged: true; version: string };

export type Totals = {
  cost: number; tokens: number; input: number; output: number; cache_read: number; cache_write: number; cache_write_5m: number;
  cache_write_1h: number; thinking: number; messages: number; sessions: number; web_search: number; web_fetch: number;
  opus_cost: number; active_minutes: number;
};
// The wire carries one row per tier (read from the running API); series points hold only the tiers that had usage.
export type TierTotals = { cost: Record<Tier, number>; tokens: Record<Tier, number> };
// The response lists one full sums row per tier present (totalsByTierRows).
export type TierRow = Pick<Totals, "cost" | "tokens" | "input" | "output" | "cache_read" | "cache_write" | "cache_write_5m" | "cache_write_1h" | "opus_cost"> & { tier: string };
export type SeriesPoint = {
  /** The same sums per exact model (modelKey). */
  models?: Record<string, { cost: number; tokens: number }>;
  t: string; cost: Partial<Record<Tier, number>>; tokens: Partial<Record<Tier, number>>; totalCost: number; totalTokens: number;
  pct?: Partial<Record<Tier, number>>; totalPct?: number; cacheHit: number | null; sessions: number; activeMinutes: number;
};
export type BreakdownRow = {
  key: string; label?: string; cost: number; tokens: number; messages: number; sessions: number;
  byTier: Partial<Record<Tier, { cost: number; tokens: number }>>; pct?: number | null; toolingCost?: number; noProjectCost?: number;
};
export type SessionRow = {
  id: string; pc: string; person: string; project: string; otherProjects: number; started: string | null; last: string | null;
  cost: number; tokens: number; messages: number; kind?: string | null; first_prompt: string | null; pct?: number | null;
};
export type FacetOption = { value: string; label: string; count: number; cost: number; tier?: string };
export type Facets = Record<Facet, FacetOption[]>;
export type PcStatus = {
  pc: string; person: string; client_version: string | null; last_upload_at: string | null; last_usage_at: string | null;
  last_limits_at: string | null; account: string | null; account_email: string | null; account_changed_at: string | null; prev_account_email: string | null;
};
export type CompactionRow = { id: string; ts: string | null; pre: number; post: number; cost: number };
export type WakeRow = { key: string; cost: number; tokens: number; messages: number };
export type OtherDriver = { key: string; tokens: number; cost: number; messages: number };

export type SessionDetail = {
  id: string; pc: string; person: string; project: string; projects: string[];
  sm_end_state: "done" | "failed" | "abandoned" | "needs-user" | null; issue: string | null; active_minutes?: number;
  tool_errors: number | null; errors_by_tool: Record<string, number> | null; interrupts: number | null; rejections: number | null;
  wait_user_s: number | null; wait_ci_s: number | null;
  byModel: BreakdownRow[]; byCategory: BreakdownRow[]; byWake: WakeRow[]; compactions: CompactionRow[]; bySubagentType: BreakdownRow[];
  series: SeriesPoint[]; bucketSeconds: number; subagents: unknown[]; [sm: `sm_${string}`]: unknown;
};

export type LimitReading = { t: string; name: string; used: number; peak: number; capturedAt: string; resetsAt: string };

type DashboardSession = Omit<SessionRow, "id" | "last"> & SessionWire;

export type DashboardWindow = {
  name: string; label: string; status: "none" | "expired" | "live" | "ended";
  pct: number | null; start: string | null; resetsAt: string | null; capturedAt: string | null; checkedAt?: string;
};
export type PastWindow = { start: string; resetsAt: string; usedPct: number; capturedAt: string; peak: number; early?: boolean };

export type DashboardResponse = {
  /** Single account only. null for ranges longer than a week, [] for no observations. */
  limitReadings?: LimitReading[] | null;
  version: string | null;
  range: { from: string; to: string; by: "hour" | "day"; note: string | null; tz: string };
  prevRange: { from: string; to: string };
  totals: Totals; totalsByTier: TierRow[]; prevTotals: Totals; series: SeriesPoint[];
  breakdowns: Record<"person" | "pc" | "project" | "category" | "model" | "kind", BreakdownRow[]>;
  otherDrivers: OtherDriver[]; wakeSources: WakeRow[]; sessions: { top: DashboardSession[]; latest: DashboardSession[] };
  facets: Facets; account: (AccountInfo & { plan?: string | null; organization?: string | null }) | null;
  limits: DashboardWindow[]; limitPast: Record<string, DashboardWindow | null>;
  limitHistory: { weeks: PastWindow[]; fiveHour: PastWindow[] }; pcs: PcStatus[];
  names: Record<string, string>; pluginVersion: string | null; generatedAt: string;
  prevFullRange?: { from: string; to: string }; prevFullTotals?: Totals; resetPeriods?: unknown; multi?: unknown; pcUsage?: { pc: string; tokens: number; active_minutes: number }[];
  accountDays?: {
    days: {
      day: string; tokens: number; logged: number;
      /** Outside local logs only. Null means no priced history. Omit when there is no gap or the comparison is hidden. */
      estimate?: { usd: number; likelyModel: string | null; weak: boolean } | null;
    }[];
    since: string | null;
  };
  percent?: { window: PctWindow; usdPer100: number | null; total: number | null; byTier: Partial<Record<Tier, number>> };
};

export const DEFAULT_FILTERS: FilterState = { person: [], pc: [], project: [], category: [], model: [], kind: [] };
export const DEFAULT_RANGE: RangeState = { preset: "7" };
export const DEFAULT_BY: ByChoice = "hour";
export const DEFAULT_METRIC: Metric = "tokens";
export const DEFAULT_PCT_WINDOW: PctWindow = "five_hour";
