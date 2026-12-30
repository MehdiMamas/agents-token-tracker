// One page with a person's Codex usage, made to be sent to someone: dates, models, project names, tokens and API cost, never an
// email, a session, a chat or a path. Plain HTML without scripts or links, so it opens anywhere and can be read before it goes out.
import { PLAN_LABEL, canManagePlan } from "./account-plan";
import { getAccountPlan } from "./account-plan-db";
import { CODEX_NOT_RECORDED } from "./accounts-shared";
import { query } from "./db";
import { int, usd } from "./format";
import { priceFor } from "./pricing";
import type { Viewer } from "./scope";
import { CODEX } from "./tools";

type Row = { day: string; model: string | null; project: string | null; input: number; cached: number; output: number; cost: number };
type Sum = { input: number; cached: number; output: number; cost: number; unpriced: number };
const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const all = (s: Sum) => s.input + s.cached + s.output;

function sums(rows: Row[], key: (r: Row) => string): [string, Sum][] {
  const m = new Map<string, Sum>();
  for (const r of rows) {
    const k = key(r), s = m.get(k) ?? { input: 0, cached: 0, output: 0, cost: 0, unpriced: 0 };
    s.input += r.input; s.cached += r.cached; s.output += r.output; s.cost += r.cost;
    if (!priceFor(r.model)) s.unpriced += r.input + r.cached + r.output;
    m.set(k, s);
  }
  return [...m];
}
const table = (head: string[], rows: (string | number)[][]) =>
  `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</table>`;
/** What the tokens cost; a model without a known price is said so, never shown as free. */
const cost = (s: Sum) => (s.unpriced === 0 ? usd(s.cost) : s.unpriced === all(s) ? "no price" : `over ${usd(s.cost)}`);
const cells = (s: Sum) => [int(s.input), int(s.cached), int(s.output), int(all(s)), cost(s)];
const HEAD = ["Input", "Cached input", "Output", "All tokens", "At API prices"];

async function section(account: string, title: string, projects: boolean, tz: string): Promise<string> {
  const rows = await query<Row>(
    `select to_char(ts at time zone $2, 'YYYY-MM-DD') as day, model, project, sum(input_tokens + cache_write_tokens)::float8 as input,
       sum(cache_read_tokens)::float8 as cached, sum(output_tokens)::float8 as output, sum(cost_usd)::float8 as cost
     from messages where account = $1 and ts is not null group by 1, 2, 3 order by 1, 2, 3`, [account, tz]);
  // OpenAI's own total of each UTC day, against the same UTC days in the logs: the rest ran in the cloud or on another device.
  const cloud = new Map((await query<{ month: string; rest: number }>(
    `select to_char(d.day, 'YYYY-MM') as month, sum(greatest(0, d.tokens - coalesce(l.n, 0)))::float8 as rest from codex_days d
       left join (select (ts at time zone 'UTC')::date as day, sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) as n
                  from messages where account = $1 group by 1) l on l.day = d.day
      where d.account = $1 group by 1`, [account])).map((r) => [r.month, r.rest]));
  if (!rows.length && !cloud.size) return "";
  const plan = await getAccountPlan(account), paid = plan?.monthly_usd ?? 0;
  const byMonth = new Map(sums(rows, (r) => r.day.slice(0, 7)));
  const months = [...new Set([...byMonth.keys(), ...cloud.keys()])].sort();
  const NONE: Sum = { input: 0, cached: 0, output: 0, cost: 0, unpriced: 0 };
  const total = sums(rows, () => "")[0]?.[1] ?? NONE;
  const model = (r: Row) => r.model ?? "not recorded";
  return `<h2>${esc(title)}</h2>
<p>${rows.length ? `${esc(rows[0].day)} to ${esc(rows[rows.length - 1].day)}: <b>${int(all(total))}</b> tokens, <b>${esc(cost(total))}</b> at API prices.` : "No logs on these computers."}
${plan ? `Plan: ${esc(PLAN_LABEL[plan.plan])}${paid > 0 ? `, ${esc(usd(paid))} a month` : ""}.` : "No plan was picked."}</p>
<h3>By month</h3>${table(["Month", ...HEAD, "Cloud or other devices, tokens", ...(paid > 0 ? ["Against the plan's price"] : [])], months.map((m) => {
    const s = byMonth.get(m) ?? NONE, rest = cloud.get(m) ?? 0;
    return [m, ...cells(s), rest ? int(rest) : cloud.has(m) ? 0 : "not known", ...(paid > 0 ? [`${rest || s.unpriced ? "over " : ""}${(s.cost / paid).toFixed(1)}x`] : [])];
  }))}
<h3>By model</h3>${table(["Model", ...HEAD], sums(rows, model).sort((a, b) => b[1].cost - a[1].cost || all(b[1]) - all(a[1])).map(([k, s]) => [k, ...cells(s)]))}
${projects ? `<h3>By project</h3>${table(["Project", ...HEAD], sums(rows, (r) => r.project || "none").sort((a, b) => b[1].cost - a[1].cost || all(b[1]) - all(a[1])).map(([k, s]) => [k, ...cells(s)]))}` : ""}
<h3>By day and model</h3>${table(["Day", "Model", ...HEAD], sums(rows, (r) => `${r.day}\n${model(r)}`).map(([k, s]) => [...k.split("\n"), ...cells(s)]))}`;
}

export async function codexSummary(viewer: Viewer | null, admin: boolean, projects: boolean, tz: string, now: Date): Promise<string> {
  const found = await query<{ account: string }>(
    `select account from messages where account like '${CODEX.prefix}%' union select account from codex_days order by 1`);
  const mine = found.map((r) => r.account).filter((a) => canManagePlan(viewer, admin, a));
  const known = mine.filter((a) => a !== CODEX_NOT_RECORDED);
  const parts: string[] = [];
  for (const a of [...known, ...mine.filter((x) => x === CODEX_NOT_RECORDED)]) {
    parts.push(await section(a, a === CODEX_NOT_RECORDED ? "Codex, account not recorded" : known.length > 1 ? `Codex account ${known.indexOf(a) + 1}` : "Codex account", projects, tz));
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Codex usage</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:1000px;margin:24px auto;padding:0 16px}table{border-collapse:collapse;display:block;overflow-x:auto}th,td{border-bottom:1px solid #ccc;padding:4px 12px 4px 0;text-align:right;white-space:nowrap}th:first-child,td:first-child{text-align:left}</style></head><body>
<h1>Codex usage</h1>
<p>Made ${esc(now.toISOString().slice(0, 10))}. Days are in ${esc(tz)}. It holds dates, models, ${projects ? "project names, " : ""}token counts, API prices and the plan. No chats, code, file names, emails or keys.</p>
${parts.join("\n") || "<p>No Codex usage is stored.</p>"}
<h2>How to read it</h2>
<p>"At API prices" is what the same tokens would have cost through OpenAI's API, not what was paid. Tasks that ran in the ChatGPT cloud, or on a computer that does not send here, come from OpenAI as tokens per day without a model, so they have no price and the real worth is higher. The plan's price is the one entered now, for every month.</p>
</body></html>
`;
}
