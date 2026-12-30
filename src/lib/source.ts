const CI = /^ci:([^#]*)(?:#(.*))?$/;
export type Source = { kind: "github"; repo: string; secret: string; label: string; title: string } | { kind: "computer"; label: string; title: string };

export function sourceLabel(pc: string): Source {
  const m = CI.exec(pc);
  if (!m) return { kind: "computer", label: pc, title: `Computer ${pc}` };
  const repo = m[1], secret = m[2] ?? "";
  return { kind: "github", repo, secret, label: `GitHub · ${repo}`, title: `GitHub repo ${repo}${secret ? ` (secret ${secret})` : ""}` };
}
export const isGithubSource = (pc: string) => CI.test(pc);
export function sourcesSummary(pcs: string[]): string {
  const src = pcs.map(sourceLabel);
  const computers = src.filter((s) => s.kind === "computer").map((s) => s.label);
  const repos = [...new Set(src.flatMap((s) => (s.kind === "github" ? [s.repo] : [])))];
  const parts = [];
  if (computers.length) parts.push(computers.join(", "));
  if (src.some((s) => s.kind === "github")) parts.push(`GitHub: ${repos.join(", ")}`);
  return parts.join(" + ");
}
