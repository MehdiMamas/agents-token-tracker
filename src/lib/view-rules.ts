// Every API method needs a decision. Unknown routes and methods are refused.
// Login and logout set or clear only the browser session. Dashboard and history POSTs are reads.
export const VIEW_RULES: Record<string, Record<string, boolean>> = {
  "account-plan": { GET: true, PUT: false },
  "accounts": { GET: true },
  "admin/db-stats": { GET: false },
  "backfill-links": { POST: false },
  "ci": { GET: true },
  "ci/bind": { POST: false },
  "context-spend": { GET: true },
  "dashboard": { POST: true },
  "found": { GET: false },
  "ingest": { POST: false },
  "ingest/ci": { POST: false },
  "ingest/ci-coverage": { GET: false, POST: false },
  "ingest/codex-sessions": { POST: false },
  "ingest/logs": { POST: false },
  "ingest/power": { POST: false },
  "ingest/pr-outcomes": { GET: false, POST: false },
  "installer": { GET: false },
  "kind-spend": { GET: true },
  "kind-spend/baselines": { GET: false, POST: false, DELETE: false },
  "limit-reset": { GET: false, POST: false, PUT: false, DELETE: false },
  "limit-windows": { GET: true },
  "login": { POST: true },
  "logout": { POST: true },
  "machine-tools": { GET: true },
  "mechanical-spend": { GET: true },
  "open-link": { POST: false },
  "people": { GET: false, POST: false },
  "people/[id]": { PATCH: false, DELETE: false },
  "people/[id]/accounts": { GET: false, PUT: false },
  "plugin-bundle": { GET: false },
  "plugin-version": { GET: false },
  "power": { GET: true },
  "pulse": { GET: false },
  "quality": { GET: true },
  "recompute": { POST: false },
  "session-export": { POST: false },
  "session-search": { POST: true },
  "session/[id]": { GET: true },
  "session/[id]/chat": { GET: false },
  "spend-trends": { GET: true },
  "stats": { GET: false },
  "summary": { GET: false },
  "tasks": { GET: true },
  "tier-outcomes": { GET: true },
  "view-key": { GET: false, POST: false, DELETE: false },
  "whoami": { GET: true },
};

export function canViewApi(method: string, pathname: string): boolean {
  if (!pathname.startsWith("/api/")) return false;
  const route = pathname.slice(5);
  const rule = VIEW_RULES[route] ?? (/^session\/[A-Za-z0-9._-]{1,128}$/.test(route) ? VIEW_RULES["session/[id]"] : undefined);
  return rule?.[method] === true;
}
