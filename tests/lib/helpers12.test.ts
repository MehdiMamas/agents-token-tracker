// HelperBranches11 (tasks.ts) and HelperBranches12 (ci.ts ingest side). CI reads (foldCi, loadCi, tokensByTier) are M4.
import { describe, expect, it } from "vitest";
import { flagText, foldSql, foldTasks, refFromBranch, refFromPrompt, taskOf, type TaskSession } from "../../src/lib/tasks";
import { ciPc, normalizeCi, normalizeCoverage } from "../../src/lib/ci";

describe("tasks refs", () => {
  it("refFromPrompt order", () => {
    expect(refFromPrompt("see https://github.com/O/R/PULL/0 x")).toEqual({ repo: "O/R", kind: "pr", number: 0 }); expect(refFromPrompt("https://github.com/o/r/issues/4")).toEqual({ repo: "o/r", kind: "issue", number: 4 });
    expect(refFromPrompt("x/a/b#4")).toBeNull(); expect(refFromPrompt("a/b#4 and issue #9")).toMatchObject({ repo: "a/b", number: 4 }); expect(refFromPrompt("https://github.com/o/r/pull/1 a/b#4")).toMatchObject({ number: 1 });
    expect(refFromPrompt("issue#5")).toMatchObject({ kind: "issue", number: 5 }); expect(refFromPrompt("pull request #3")).toMatchObject({ kind: "pr" }); expect(refFromPrompt("#44")).toBeNull();
  });
  it("refFromBranch", () => {
    for (const [b, kind, n] of [["pr-9", "pr", 9], ["pull/9", "pr", 9], ["pull9", "pr", 9], ["feat/pr-9-and-issue-7", "pr", 9], ["issue-7", "issue", 7], ["issues/8", "issue", 8], ["fix/123-x", "issue", 123], ["feat/#12", "issue", 12], ["123", "issue", 123], ["a/#5", "issue", 5], ["fix/12", "issue", 12], ["tt-44-verified-task", "issue", 44], ["abc-12", "issue", 12], ["release-2026", "issue", 2026]] as const)
      expect(refFromBranch(b), b).toEqual({ repo: null, kind, number: n });
    for (const b of ["fix/1234567-x", "abcdefghi-12", "fix/12a", "pr-x", "feature/foo", " main ", "HEAD", "dev"]) expect(refFromBranch(b), b).toBeNull();
  });
  it("taskOf order", () => {
    const s = (o: object) => ({ branch: null, first_prompt: null, project: "/w/.claude/worktrees/foo", ...o });
    expect(taskOf(s({ issue: "o/r#5", branch: "issue-3", first_prompt: "a/b#9" }))).toMatchObject({ key: "o/r#5", kind: "issue" }); expect(taskOf(s({ issue: "bad", branch: "issue-3" }))).toMatchObject({ key: "/w#3" });
    expect(taskOf(s({ branch: "issue-3", first_prompt: "a/b#9" }))).toMatchObject({ key: "a/b#9" }); expect(taskOf(s({ branch: "issue-3", first_prompt: "issue #9" }))).toMatchObject({ key: "/w#3" });
    expect(taskOf(s({ first_prompt: "issue #9", project: null }))).toMatchObject({ key: "(no project)#9" }); expect(taskOf(s({}))).toBeNull();
  });
});
const sess = (o: Partial<TaskSession> & { id: string }): TaskSession => ({ pc: "x", session_id: o.id, person: "p", project: "r", branch: "issue-1", first_prompt: "the same long prompt for a worker job", agent_kind: "worker", first_ts: "2026-11-01T00:00:00Z", last_ts: "2026-11-01T00:10:00Z", cost: 1, calls: 10, subagents: 0, tiers: { haiku: 1 }, ...o });
describe("foldTasks", () => {
  it("retry starts when the earlier one ended, duplicate while it runs", () => {
    const r = foldTasks([sess({ id: "a" }), sess({ id: "b", first_ts: "2026-11-01T00:10:00Z", last_ts: "2026-11-01T00:20:00Z" })]).tasks[0];
    expect(r).toMatchObject({ retries: 1, duplicates: 0, wasted_usd: 1, workers: 2, sessions: 2 });
    const d = foldTasks([sess({ id: "a" }), sess({ id: "b", first_ts: "2026-11-01T00:09:59Z", last_ts: "2026-11-01T00:20:00Z" })]).tasks[0]; expect(d).toMatchObject({ duplicates: 1, retries: 0, escalations: 0 });
  });
  it("escalation needs a pricier tier on a retry; unranked ranks 0", () => {
    const up = (t: Record<string, number>) => foldTasks([sess({ id: "a", tiers: { sonnet: 1 } }), sess({ id: "b", first_ts: "2026-11-01T01:00:00Z", last_ts: "2026-11-01T01:10:00Z", tiers: t })]).tasks[0].escalations;
    expect([up({ opus: 1 }), up({ haiku: 1 }), up({ sonnet: 1 })]).toEqual([1, 0, 0]);
    expect(foldTasks([sess({ id: "a", tiers: { other: 1 } }), sess({ id: "b", first_ts: "2026-11-01T01:00:00Z", last_ts: "2026-11-01T01:10:00Z", tiers: { opus: 1 } })]).tasks[0].escalations).toBe(1);
  });
  it("slices of one root are never repeats; short prompts never match", () => {
    expect(foldTasks([sess({ id: "a" }), sess({ id: "a", branch: "issue-1", first_ts: "2026-11-01T00:05:00Z" })]).tasks[0]).toMatchObject({ retries: 0, duplicates: 0, sessions: 1, workers: 1 });
    expect(foldTasks([sess({ id: "a", first_prompt: "short" }), sess({ id: "b", first_prompt: "short" })]).tasks[0]).toMatchObject({ retries: 0, duplicates: 0 });
  });
  it("stalled: 30 minutes and 5 calls", () => {
    const st = (min: number, calls: number) => foldTasks([sess({ id: "a", last_ts: new Date(Date.parse("2026-11-01T00:00:00Z") + min * 60000).toISOString(), calls })]).tasks[0].stalled;
    expect([st(30, 5), st(29.98, 5), st(30, 6)]).toEqual([1, 0, 0]);
    const two = foldTasks([sess({ id: "a", last_ts: "2026-11-01T00:30:00Z", calls: 2 }), sess({ id: "a", branch: "issue-1", last_ts: "2026-11-01T00:30:00Z", calls: 2 })]).tasks[0]; expect(two.stalled).toBe(1); expect(two.sessions_list[0].flags).toEqual(["stalled"]);
  });
  it("unattributed, limit, totals", () => {
    const nt = (id: string) => sess({ id, branch: null, first_prompt: null, project: null, cost: 2 });
    const r = foldTasks([nt("u"), nt("u"), sess({ id: "t1", cost: 5 }), sess({ id: "t2", branch: "issue-2", first_prompt: "x", cost: 3 })], 0);
    expect(r.tasks).toEqual([]); expect(r.totals).toMatchObject({ tasks: 2, cost_usd: 8, unattributed_usd: 4, unattributed_sessions: 1 });
    expect(foldTasks([sess({ id: "t1", cost: 5 }), sess({ id: "t2", branch: "issue-2", first_prompt: "x", cost: 3 })], 1).tasks.map((t) => t.number)).toEqual([1]);
  });
  it("flagText", () => {
    expect(flagText({ retries: 1, duplicates: 2, escalations: 1, stalled: 2 })).toBe("1 retry · 2 duplicate workers · 1 escalation · 2 stalled workers"); expect(flagText({ retries: 2, duplicates: 1, escalations: 0, stalled: 0 })).toBe("2 retries · 1 duplicate worker"); expect(flagText({ retries: 0, duplicates: 0, escalations: 0, stalled: 0 })).toBe("");
  });
  it("foldSql adds tiers, keeps the biggest subagents and a null branch separate", () => {
    const r = (o: object) => ({ pc: "x", session_id: "a", person: "p", project: "r", branch: "b", first_prompt: null, agent_kind: null, first_ts: "2026-11-02T00:00:00Z", last_ts: "2026-11-02T01:00:00Z", calls: "2", subagents: 1, tier: "opus", tier_cost: "1.5", ...o }) as never;
    const f = foldSql([r({}), r({ tier: "haiku", tier_cost: 0.5, subagents: 3, first_prompt: "hello", first_ts: "2026-11-01T00:00:00Z", last_ts: "2026-11-03T00:00:00Z" }), r({ branch: null })]);
    expect(f).toHaveLength(2); expect(f[0]).toMatchObject({ cost: 2, calls: 4, subagents: 3, first_prompt: "hello", first_ts: "2026-11-01T00:00:00Z", last_ts: "2026-11-03T00:00:00Z", tiers: { opus: 1.5, haiku: 0.5 } });
  });
});
describe("ci ingest", () => {
  const ok = { repo: "a/b", run_id: "9", job: "j", finished_at: "2026-11-01T01:00:00Z", duration_ms: 60000, models: { "claude-opus-5-5": { input_tokens: 1, output_tokens: 2, cache_read_tokens: 3, cache_write_tokens: 4 } } };
  it("errors and the pseudo-pc", () => {
    for (const b of [null, [], "s"]) expect(() => normalizeCi("p", b)).toThrow("body must be a JSON object");
    expect(() => normalizeCi("p", { ...ok, repo: "" })).toThrow("missing repo"); expect(() => normalizeCi("p", { ...ok, run_id: undefined })).toThrow("missing run_id"); expect(() => normalizeCi("p", { ...ok, job: "" })).toThrow("missing job");
    expect([ciPc("a/b", "K"), ciPc("a/b", "")]).toEqual(["ci:a/b#K", "ci:a/b#"]);
  });
  it("fields, defaults and cuts", () => {
    const { run, n } = normalizeCi("p", { ...ok, attempt: "3", workflow: "", num_turns: "4.7", total_cost_usd: -5, credential: "c".repeat(150), actor: "", conclusion: "x".repeat(40) });
    expect(run).toMatchObject({ attempt: 3, workflow: "(unnamed)", num_turns: 4, total_cost_usd: 0, actor: null, usage_known: true, started_at: "2026-11-01T00:59:00.000Z", pc: `ci:a/b#${"c".repeat(100)}` }); expect(run.conclusion).toHaveLength(30);
    expect(normalizeCi("p", { ...ok, total_cost_usd: "abc" }).run.total_cost_usd).toBe(0); expect(normalizeCi("p", { ...ok, attempt: 0 }).run.attempt).toBe(1);
    expect(n.sessions).toHaveLength(1); expect(n.sessions[0]).toMatchObject({ session_id: "ci:a/b:9:3:j", category: "ci", branch: "(unnamed)", message_count: 1 }); expect(n.messages).toHaveLength(1); expect(n.messages[0]).toMatchObject({ message_id: "ci:a/b:9:3:j:claude-opus-5-5", turn: 0 });
    expect(normalizeCi("p", { ...ok, finished_at: undefined, started_at: "2026-11-01T00:00:00Z" }).run.finished_at).toBe("2026-11-01T00:00:00.000Z");
  });
  it("models: at most 20, token counts whole, usage unknown empties them", () => {
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`m${i}`, { input_tokens: -4, output_tokens: 2.9 }]));
    const { run } = normalizeCi("p", { ...ok, models: many }); expect(Object.keys(run.models)).toHaveLength(20); expect(run.models.m0).toEqual({ input_tokens: 0, output_tokens: 2, cache_read_tokens: 0, cache_write_tokens: 0 });
    for (const m of [{}, [1], undefined]) { const r = normalizeCi("p", { ...ok, models: m }); expect([r.run.usage_known, r.n.messages.length, r.n.sessions.length]).toEqual([false, 0, 0]); }
    const off = normalizeCi("p", { ...ok, usage_known: false }); expect([off.run.usage_known, off.run.models, off.n.messages.length]).toEqual([false, {}, 0]);
    expect(Object.keys(normalizeCi("p", { ...ok, models: { ["x".repeat(150)]: {} } }).run.models)[0]).toHaveLength(100);
  });
  it("coverage", () => {
    const wf = { repo: "a/b", workflow: "w", patterns: Array.from({ length: 12 }, () => "p".repeat(80)), reports: "yes", runs: "3.5", missing_runs: [{ run_id: "1", attempt: 0, url: "" }] };
    const c = normalizeCoverage({ workflows: [wf, { ...wf, reports: true }], days: 0, unreadable: ["u".repeat(400)] });
    expect(c).toMatchObject({ days: 7, total: 2, reporting: 1, missing: 2 }); expect(c.workflows[0]).toMatchObject({ reports: false, runs: 3 }); expect(c.workflows[0].patterns).toHaveLength(10); expect(c.workflows[0].patterns[0]).toHaveLength(60);
    expect(c.workflows[0].missing_runs[0]).toEqual({ run_id: "1", attempt: 1, url: null }); expect(c.unreadable[0]).toHaveLength(300);
    expect(() => normalizeCoverage([])).toThrow("body must be a JSON object"); for (const w of [{}, undefined, "x"]) expect(() => normalizeCoverage({ workflows: w })).toThrow("missing workflows");
    expect(() => normalizeCoverage({ workflows: [{ workflow: "w" }] })).toThrow("missing repo"); expect(() => normalizeCoverage({ workflows: [{ ...wf, missing_runs: [{}] }] })).toThrow("missing run_id");
    expect(normalizeCoverage({ workflows: Array.from({ length: 250 }, () => ({ ...wf, missing_runs: Array.from({ length: 60 }, (_, i) => ({ run_id: `${i}` })) })) })).toMatchObject({ total: 200, missing: 10000 });
    expect(normalizeCoverage({ workflows: [], unreadable: "x" }).unreadable).toEqual([]);
  });
});
