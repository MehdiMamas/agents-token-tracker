"use client";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { accountLabel, UNKNOWN_ACCOUNT, type AccountInfo } from "@/lib/accounts-shared";

type Person = { id: string; name: string; role: string; scope: string; revoked_at: string | null };
type Known = { account: string; email: string | null; display_name: string | null };
type Settings = { accounts: string[]; known: Known[] };
type Fresh = { id: string; name: string; key: string };

const SCOPES = [["all", "All data"], ["account", "Own account only"], ["own", "Own data only"]] as const;
const input = "min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base md:text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";
const select = "rounded-md border bg-background px-2 py-1 text-sm";

async function call(url: string, method: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = (await r.json().catch(() => null)) as (Record<string, unknown> & { error?: string }) | null;
  if (!r.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
  return j ?? {};
}

export function PeopleManager({ me }: { me: string }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [accts, setAccts] = useState<Record<string, Settings>>({});
  const [err, setErr] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Fresh | null>(null);

  const load = useCallback(async () => {
    try {
      const list = ((await call("/api/people", "GET")).people ?? []) as Person[];
      setPeople(list);
      const rows = await Promise.all(list.filter((p) => p.scope !== "all").map(async (p) => [p.id, (await call(`/api/people/${encodeURIComponent(p.id)}/accounts`, "GET")) as unknown as Settings] as const));
      setAccts(Object.fromEntries(rows));
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not load people."); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<void>) => {
    setErr(null);
    try { await fn(); await load(); } catch (e) { setErr(e instanceof Error ? e.message : "Could not save."); await load(); }
  };
  const patch = (p: Person, body: object) => act(async () => {
    const j = await call(`/api/people/${encodeURIComponent(p.id)}`, "PATCH", body);
    if (typeof j.key === "string") setFresh({ id: p.id, name: p.name, key: j.key });
  });

  if (!people) return err ? <p role="alert" className="text-sm text-crit">{err}</p> : <p className="text-sm text-muted-foreground" aria-label="Loading">Loading…</p>;
  return (
    <div className="space-y-6">
      <AddForm onAdded={(f) => { setFresh(f); void load(); }} onError={setErr} />
      {err ? <p role="alert" className="text-sm text-crit">{err}</p> : null}
      {fresh ? (
        <div role="status" className="space-y-1 rounded-lg border bg-card p-3 text-sm" data-testid="new-key">
          <p>New key for {fresh.name}. Copy it now: it is not shown again. Send it to {fresh.name} privately.</p>
          <code className="block break-all rounded bg-muted px-2 py-1 text-xs">{fresh.key}</code>
        </div>
      ) : null}
      <ul className="space-y-2">
        {people.map((p) => (
          <Row key={p.id} p={p} me={me} s={accts[p.id]}
            onRename={(name) => patch(p, { name })}
            onRole={(role) => patch(p, { role })}
            onScope={(scope) => patch(p, { scope })}
            onKey={() => { if (p.revoked_at || window.confirm(`Issue a new key for ${p.name}? The old key stops working.`)) void patch(p, { regenerateKey: true }); }}
            onRevoke={() => { if (window.confirm(`Revoke ${p.name}'s key? It stops working at once.`)) void act(async () => { await call(`/api/people/${encodeURIComponent(p.id)}`, "DELETE"); }); }}
            onAccount={(account, mode) => act(async () => { await call(`/api/people/${encodeURIComponent(p.id)}/accounts`, "PUT", { account, mode }); })} />
        ))}
      </ul>
    </div>
  );
}

function AddForm({ onAdded, onError }: { onAdded: (f: Fresh) => void; onError: (m: string | null) => void }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("member");
  const [scope, setScope] = useState("own");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    try {
      const j = await call("/api/people", "POST", { name, role, scope });
      const p = j.person as { id: string; name: string };
      onAdded({ id: p.id, name: p.name, key: String(j.key) });
      setName("");
    } catch (x) { onError(x instanceof Error ? x.message : "Could not add."); }
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4">
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">Name
        <input data-slot="input" className={`h-8 w-44 ${input}`} placeholder="e.g. Adam" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">Role
        <select className="h-8 rounded-md border bg-background px-2 text-sm text-foreground" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="member">Member</option><option value="admin">Admin</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">Data
        <select className="h-8 rounded-md border bg-background px-2 text-sm text-foreground" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="own">Own data only</option><option value="account">Own account only</option><option value="all">All data</option>
        </select>
      </label>
      <Button type="submit" size="sm" className="px-2.5" disabled={!name.trim()}>Add person</Button>
    </form>
  );
}

function Row({ p, me, s, onRename, onRole, onScope, onKey, onRevoke, onAccount }: {
  p: Person; me: string; s?: Settings; onRename: (n: string) => void; onRole: (r: string) => void; onScope: (r: string) => void;
  onKey: () => void; onRevoke: () => void; onAccount: (account: string, mode: "add" | "remove") => void;
}) {
  const [name, setName] = useState(p.name);
  const [pick, setPick] = useState("");
  const label = (account: string) => {
    const k = s?.known.find((x) => x.account === account);
    return account === UNKNOWN_ACCOUNT || !k ? "No account" : accountLabel({ account, email: k.email, displayName: k.display_name } as AccountInfo);
  };
  const options = s ? [...s.known.map((k) => k.account), UNKNOWN_ACCOUNT].filter((a, i, all) => all.indexOf(a) === i && !s.accounts.includes(a)) : [];
  return (
    <li className="space-y-2 rounded-lg border p-3" data-testid="person-row">
      <div className="flex flex-wrap items-center gap-2">
        <input data-slot="input" aria-label="Name" className={`h-8 w-full max-w-48 ${input}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        <Button variant="outline" size="sm" className="px-2.5" disabled={!name.trim() || name.trim() === p.name} onClick={() => onRename(name.trim())}>Rename</Button>
        <span className="text-xs text-muted-foreground">id <code className="break-all">{p.id}</code> {p.id === me ? "(you)" : null}{p.revoked_at ? "Revoked" : null}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select aria-label={`Role of ${p.id}`} className={select} value={p.role} onChange={(e) => onRole(e.target.value)}>
          <option value="member">Member</option><option value="admin">Admin</option>
        </select>
        <select aria-label={`Scope of ${p.id}`} className={select} value={p.scope} onChange={(e) => onScope(e.target.value)}>
          {SCOPES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
        <Button variant="outline" size="sm" className="px-2.5" onClick={onKey}>{p.revoked_at ? "New key (re-enable)" : "Regenerate key"}</Button>
        {p.revoked_at ? null : <Button variant="outline" size="sm" className="px-2.5" onClick={onRevoke}>Revoke</Button>}
      </div>
      {s ? (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="person-accounts">
          <span className="text-xs text-muted-foreground">Accounts</span>
          {s.accounts.map((a) => (
            <span key={a} className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-xs">
              {label(a)}
              <button type="button" className="text-muted-foreground hover:text-foreground" aria-label={`Remove ${label(a)} from ${p.id}`} onClick={() => onAccount(a, "remove")}>×</button>
            </span>
          ))}
          <select aria-label={`Add account to ${p.id}`} className={`${select} text-xs`} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Add account…</option>
            {options.map((a) => <option key={a} value={a}>{label(a)}</option>)}
          </select>
          <Button variant="outline" size="sm" className="px-2.5" disabled={!pick} onClick={() => { onAccount(pick, "add"); setPick(""); }}>Add</Button>
        </div>
      ) : null}
    </li>
  );
}
