import { BadRequest } from "./errors";

const REPO = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const MAX = 2000;
const repo = (r: unknown): string => {
  if (typeof r !== "string" || !REPO.test(r)) throw new BadRequest("invalid repo name");
  return r;
};
const list = (v: unknown, msg: string) => {
  if (!Array.isArray(v) || v.length > MAX) throw new BadRequest(msg);
  return v;
};

export function normalizeCoverage(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest("coverage must be an object");
  const c = raw as Record<string, unknown>;
  const failed = list(c.failed, "invalid failed list");
  const planned = list(c.planned, "invalid repo list");
  const ok = list(c.ok, "invalid repo list");
  return {
    run_id: typeof c.run_id === "string" ? c.run_id.slice(0, 64) : "",
    finished: c.finished === true,
    planned: planned.map(repo),
    ok: ok.map(repo),
    failed: failed.map((f) => {
      const o = (f && typeof f === "object" ? f : {}) as { repo?: unknown; reason?: unknown };
      const r = repo(typeof f === "string" ? f : o.repo);
      return typeof o.reason === "string" ? { repo: r, reason: o.reason.slice(0, 200) } : { repo: r };
    }),
  };
}
