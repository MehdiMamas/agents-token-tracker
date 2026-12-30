import { expect, it } from "vitest";
import { compareAgents } from "@/lib/agent-series";
import { query } from "@/lib/db";
import { loadDashboard } from "@/lib/dashboard";
import { DEFAULT_FILTERS } from "@/lib/dashboard-types";
import { normalizeRequest } from "@/lib/filters";
import { accountOf, CLAUDE, CODEX } from "@/lib/tools";
import { freshDb, msg } from "./helpers-seed";

const a = accountOf(CLAUDE, "1".repeat(64)), b = accountOf(CODEX, "2".repeat(64));
const range = { from: "2026-10-11", to: "2026-10-12", by: "day", note: null, tz: "UTC" } as const;
const scope = { account: a, from: "2026-10-11T00:00Z", to: "2026-10-13T00:00Z" };
const list = [{ account: a }, { account: b }];

it("does not silently compare a missing, duplicate, unauthorized or substituted account", async () => {
  const viewer = { id: "test", mode: "account" as const, accounts: [a], unknown: {} };
  const spec = [a, b].join(",");
  expect(await compareAgents(spec, list, { ...scope, viewer }, range, [])).toBeUndefined();
  expect(await compareAgents(spec, list.slice(1), scope, range, [])).toBeUndefined();
  expect(await compareAgents(spec, list, { ...scope, account: "unknown" }, range, [])).toBeUndefined();
  expect(await compareAgents([a, a].join(","), list, scope, range, [])).toBeUndefined();
  expect(normalizeRequest({ compare: "all" })).not.toHaveProperty("compare");
  expect(normalizeRequest({ compare: a })).not.toHaveProperty("compare");
  expect(normalizeRequest({ compare: b + "," + a + "," + b }).compare).toBe(spec);
});

it("compares the same filtered hours or days without returning the other account's details", async () => {
  await freshDb();
  const ts = "2026-10-11T11:00Z";
  await query("insert into pcs (pc, person, account) values ('pc1', 'ann', $1)", [a]);
  await msg({ id: "1", sid: "fixture", account: a, input: 50, project: "x", ts });
  await msg({ id: "2", sid: "hidden-session", account: b, input: 25, model: "gpt-6.3-astra", project: "x", ts });
  await msg({ id: "3", sid: "hidden-session", account: b, input: 200, project: "excluded", ts });
  const req = { range, filters: { ...DEFAULT_FILTERS, project: ["x"] }, account: a, by: "day", metric: "tokens", tz: "UTC" };
  const run = (changes: object) => loadDashboard(normalizeRequest({ ...req, ...changes }), null, null, new Date("2026-10-13T10:00Z"));
  const compare = a + "," + b;
  const d = await run({ compare });
  expect(d.agentSeries).toEqual([
    { id: CLAUDE.id, values: [{ tokens: 100, cost: 1 }, { tokens: 0, cost: 0 }] },
    { id: CODEX.id, values: [{ tokens: 75, cost: 1 }, { tokens: 0, cost: 0 }] },
  ]);
  expect(d.totals).toMatchObject({ tokens: 100 });
  const restricted = await loadDashboard(normalizeRequest({ ...req, compare }),
    { id: "ann", mode: "account", accounts: [a], unknown: {} }, "ann", new Date("2026-10-13T10:00Z"));
  expect(restricted.agentSeries).toBeUndefined();
  expect(restricted.totals).toMatchObject({ tokens: 100 });
  const hour = await run({ account: b, compare, by: "hour" });
  const compared = hour.agentSeries as { values: { tokens: number }[] }[];
  expect(compared[0].values).toHaveLength(48);
  expect(compared.map((r) => r.values[11].tokens)).toEqual([100, 75]);
  expect((await run({ compare, metric: "pct" })).agentSeries).toBeUndefined();
  expect((await run({ account: b })).agentSeries).toBeUndefined();
});
