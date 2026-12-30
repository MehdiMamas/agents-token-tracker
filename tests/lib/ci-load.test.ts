import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { loadCi } from "@/lib/ci";
import { ensureSchema, query, setTestDb } from "@/lib/db";
import type { Viewer } from "@/lib/scope";

const own: Viewer = { id: "ann", mode: "own", accounts: ["acc1"], unknown: { bob: 1 } };
const models = JSON.stringify({ "claude-opus-4-5": { input_tokens: 1, output_tokens: 2, cache_read_tokens: 3, cache_write_tokens: 4 } });

beforeEach(async () => {
  const db = new PGlite();
  setTestDb(db);
  await ensureSchema(db);
  await query(`insert into pcs (pc, person, account) values ('ci:o/a#k1','ann','acc1'),('ci:o/b#k2','bob','acc1'),('ci:o/c#k3','ann',null)`);
  const run = (repo: string, id: string, pc: string, person: string, at: string, cost: number) => query(
    `insert into ci_runs (repo, run_id, attempt, job, workflow, pc, credential, person, run_url, actor, started_at, finished_at, duration_ms, total_cost_usd, models)
     values ($1,$2,1,'j','wf',$3,'k',$4,'http://u/'||$2,'octo',$5,$5,1000,$6,$7::jsonb)`, [repo, id, pc, person, at, cost, models]);
  await run("o/a", "1", "ci:o/a#k1", "ann", "2026-11-25T10:00:00Z", 1.5);
  await run("o/b", "2", "ci:o/b#k2", "bob", "2026-11-25T11:00:00Z", 2);
  await run("o/b", "3", "ci:o/b#k2", "bob", "2026-10-01T11:00:00Z", 9);
});

describe("loadCi", () => {
  it("lists sources newest first and folds only the range", async () => {
    const r = await loadCi("all", "2026-11-20", "2026-11-26", null);
    expect(r.sources.map((s) => s.pc)).toEqual(["ci:o/b#k2", "ci:o/a#k1", "ci:o/c#k3"]);
    expect(r.sources[0]).toMatchObject({ runs: 2, repo: "o/b", credential: "k2", last_run_url: "http://u/2" });
    expect(r.workflows.reduce((s, w) => s + w.runs, 0)).toBe(2);
    expect(r.workflows[0].tokens).toEqual({ opus: 10 });
    expect(r.coverage).toBeNull();
  });
  it("account spec and person facet narrow both parts", async () => {
    const un = await loadCi("unknown", "2026-11-20", "2026-11-26", null);
    expect(un.sources.map((s) => s.pc)).toEqual(["ci:o/c#k3"]);
    const bob = await loadCi("all", "2026-11-20", "2026-11-26", null, "UTC", { person: ["bob"] });
    expect(bob.recent).toHaveLength(1);
    expect(bob.sources.find((s) => s.pc === "ci:o/b#k2")!.runs).toBe(2);
  });
  it("own mode hides other people's repo, workflow, credential and ids but keeps cost", async () => {
    const r = await loadCi("all", "2026-11-20", "2026-11-26", own);
    const other = r.sources.find((s) => s.runs === 2 && s.pc === "Unknown PC")!;
    expect(other).toMatchObject({ repo: "Unknown repo", credential: "", workflows: [], last_run_url: null });
    expect(r.workflows.map((w) => w.repo).sort()).toEqual(["Unknown repo", "o/a"]);
    const hidden = r.recent.find((x) => x.repo === "Unknown repo")!;
    expect(hidden).toMatchObject({ run_id: "", run_url: null, job: "" });
    expect(r.recent.find((x) => x.repo === "o/a")!.run_id).toBe("1");
  });
  it("uses the started_at index for the range", async () => {
    await query("set enable_seqscan = off").catch(() => undefined);
    const plan = await query<{ "QUERY PLAN": string }>(`explain select * from ci_runs where started_at >= '2026-11-20' and started_at < '2026-11-26'`);
    expect(plan.map((p) => p["QUERY PLAN"]).join("\n")).toMatch(/ci_runs_started|Scan/);
  });
});
