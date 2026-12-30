// A dashboard that updates itself, with the real npx, server and database, in a throwaway home folder.
// Stand-ins: npm's registry (a local one), the web app and the plugin's installer.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call } from "../npm/app/control.mjs";
import { newer } from "../npm/app/update.mjs";

it("newer: only finished versions, never an older one", () => {
  expect([["0.1.10", "0.1.9"], ["1.0.0", "0.9.9"]].map(([a, b]) => newer(a, b))).toEqual([true, true]);
  expect([["0.1.1", "0.1.1"], ["0.1.0", "0.1.1"], ["0.2.0-beta.1", "0.1.1"], [undefined, "0.1.1"], ["0.2.0", undefined], ["../x", "0.1.0"]].map(([a, b]) => newer(a, b))).toEqual([false, false, false, false, false, false]);
});

const root = fileURLToPath(new URL("..", import.meta.url)), win = process.platform === "win32";
const NAME = "agents-token-tracker";
const WEB = `const db = globalThis.__cttLocalDb;
const ready = db.exec("create table if not exists kept (v text)");
require("node:http").createServer(async (req, res) => {
  await ready; let text = ""; for await (const c of req) text += c;
  res.end(JSON.stringify(req.url === "/sql" ? (await db.query(text)).rows : {}));
}).listen(process.env.PORT, process.env.HOSTNAME);`;
const INSTALLER = `import json, os, sys
D = os.path.join(os.path.expanduser("~"), ".claude-token-tracker"); os.makedirs(D, exist_ok=True); a = sys.argv[1:]
with open(os.path.join(D, "calls.txt"), "a") as f: f.write(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "package.json")).read().split('"version":')[1].split('"')[1] + " " + " ".join(a) + "\\n")
p = os.path.join(D, "config.json"); c = json.load(open(p)) if os.path.exists(p) else {"pc_name": "my-name"}
c.update(endpoint=a[a.index("--endpoint") + 1], key=os.environ["CTT_KEY"]); json.dump(c, open(p, "w"))
`;

describe("a dashboard that came from npm", { timeout: 170_000 }, () => {
  const tmp = mkdtempSync(join(realpathSync(tmpdir()), "ctt-upd-")), home = join(tmp, "home"), data = join(home, ".claude-token-tracker"), server = join(data, "server");
  const tars: Record<string, Buffer> = {};
  let latest = "0.1.0", registry: Server, url = "", port = 0, looks = 0;
  const json = <T = Record<string, unknown>>(p: string) => JSON.parse(readFileSync(p, "utf8")) as T;
  const state = () => (existsSync(join(server, "update.json")) ? json<{ failed?: string; pending?: string; began?: number; error?: string; updated?: { from: string; to: string } }>(join(server, "update.json")) : {});
  const ping = () => call("ping", {}, { dir: server }).catch(() => null) as Promise<{ ready: boolean; version: string } | null>;
  const sql = async (q: string) => (await fetch(`http://127.0.0.1:${port}/sql`, { method: "POST", body: q })).json();
  const until = async (what: string, ok: () => unknown, ms = 120_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await ok()) return;
    throw new Error(`${what}: ${JSON.stringify(state())}\n${existsSync(join(server, "update.log")) ? readFileSync(join(server, "update.log"), "utf8") : "no update.log"}\n${readFileSync(join(server, "server.log"), "utf8").slice(-1500)}`);
  };
  const env = (after: string): NodeJS.ProcessEnv => ({
    ...process.env, NODE_ENV: "test", HOME: home, USERPROFILE: home, APPDATA: join(home, "roaming"), LOCALAPPDATA: join(home, "local"), XDG_CONFIG_HOME: join(home, ".config"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    PYTHONPATH: join(tmp, "py"), CTT_REGISTRY: url, CTT_UPDATE_AFTER: after, npm_config_cache: join(tmp, "cache"), ...(win ? {} : { NODE_OPTIONS: `--require ${join(tmp, "linux.cjs")}` }),
  });
  /** npx, as the person types it. */
  const run = (args: string[], after = "3600000") => new Promise<{ code: number | null; out: string }>((done) => {
    const js = [join(dirname(process.execPath), "node_modules/npm/bin/npx-cli.js"), ...(process.env.PATH ?? "").split(delimiter).map((d) => join(d, "npx"))].find((p) => existsSync(p))!;
    const p: ChildProcess = spawn(process.execPath, [realpathSync(js), "-y", `--registry=${url}/`, `${NAME}@latest`, ...args], { env: env(after), cwd: tmp, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    for (const s of [p.stdout, p.stderr]) s?.on("data", (d) => { out += d; });
    p.on("close", (code) => done({ code, out }));
  });
  const npx = (...args: string[]) => run(args);
  /** A login: the server starts again and looks for an update soon after. */
  const again = async () => {
    await npx("stop"); // first, or the running one could begin an update in between
    const st = state() as Record<string, unknown>;
    delete st.checked;
    writeFileSync(join(server, "update.json"), JSON.stringify(st));
    const r = await run(["start"], "300");
    expect(r.code, r.out).toBe(0);
  };

  function publish(version: string, web = WEB) {
    const at = join(tmp, "src", version);
    cpSync(join(root, "npm"), at, { recursive: true });
    const lite = realpathSync(join(root, "node_modules/@electric-sql/pglite"));
    cpSync(lite, join(at, "app/pglite"), { recursive: true, filter: (p) => !/\.(tar\.gz|map|cjs|ts)$/.test(p) && !/[\\/](contrib|live|vector|worker|node_modules|src)$/.test(relative(lite, p)) });
    mkdirSync(join(at, "app/web"));
    writeFileSync(join(at, "app/web/server.js"), web);
    writeFileSync(join(at, "app/web/package.json"), "{}");
    writeFileSync(join(at, "app/version.json"), JSON.stringify({ version, postgres: "18" }));
    writeFileSync(join(at, "app/modules.json"), "[]");
    writeFileSync(join(at, "install.py"), INSTALLER);
    const pkg = json(join(at, "package.json"));
    writeFileSync(join(at, "package.json"), JSON.stringify({ ...pkg, version }));
    const r = spawnSync("npm", ["pack", "--silent", "--ignore-scripts"], { cwd: at, encoding: "utf8", shell: win, env: { ...process.env, npm_config_cache: join(tmp, "cache") } });
    expect(r.status, r.stderr).toBe(0);
    tars[version] = readFileSync(join(at, `${NAME}-${version}.tgz`));
  }

  beforeAll(async () => {
    for (const d of [join(home, ".codex"), join(home, "roaming/Microsoft/Windows/Start Menu/Programs/Startup"), join(tmp, "py")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(tmp, "py/sitecustomize.py"), "import time\nreal = time.sleep\ntime.sleep = lambda s: real(min(s, 0.2))\n"); // the login entry waits 30 s between tries
    writeFileSync(join(tmp, "linux.cjs"), 'Object.defineProperty(process, "platform", { value: "linux" });');
    publish("0.1.0"); publish("0.1.1"); publish("0.1.2", 'throw new Error("broken release");'); publish("0.1.3");
    const meta = (v: string) => ({ ...json(join(tmp, "src", v, "package.json")), dist: { tarball: `${url}/${NAME}/-/${NAME}-${v}.tgz`, integrity: `sha512-${createHash("sha512").update(tars[v]).digest("base64")}` } });
    registry = createServer((req, res) => {
      const file = /-(\d+\.\d+\.\d+)\.tgz$/.exec(req.url ?? "");
      if (file) return void res.end(tars[file[1]]);
      if (req.url === `/${NAME}/latest`) { looks++; return void res.end(JSON.stringify(meta(latest))); }
      if (req.url === `/${NAME}`) return void res.end(JSON.stringify({ name: NAME, "dist-tags": { latest }, versions: Object.fromEntries(Object.keys(tars).map((v) => [v, meta(v)])) }));
      res.statusCode = 404; res.end("{}");
    });
    await new Promise<void>((r) => { registry.listen(0, "127.0.0.1", r); });
    url = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
    const s = createServer(); await new Promise<void>((r) => { s.listen(0, "127.0.0.1", r); });
    port = (s.address() as AddressInfo).port; await new Promise((r) => s.close(r));
  }, 120_000);
  afterAll(async () => {
    await call("stop", {}, { dir: server }).catch(() => {});
    registry?.close();
    await new Promise((r) => setTimeout(r, 1500));
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }, 30_000);

  it("replaces itself and keeps the history, settings and key; a version that does not start is taken back; off is off", async () => {
    const first = await npx("--yes", "--no-open", "--port", String(port));
    expect(first.code, first.out).toBe(0);
    expect(first.out).toContain("keeps itself up to date");
    await sql("insert into kept values ('history')");
    const before = json<{ key: string; shared?: string }>(join(server, "settings.json"));
    writeFileSync(join(server, "settings.json"), JSON.stringify({ ...before, shared: "https://main.example.ts.net:1234" }));

    latest = "0.1.1";
    await again();
    await until("0.1.1 did not arrive", async () => (await ping())?.version === "0.1.1" && state().updated && !state().began);
    expect(state()).toMatchObject({ updated: { from: "0.1.0", to: "0.1.1" } });
    expect(state().error ?? state().pending).toBeUndefined();
    expect(await sql("select v from kept")).toEqual([{ v: "history" }]);
    expect(json(join(server, "settings.json"))).toMatchObject({ key: before.key, port, shared: "https://main.example.ts.net:1234", auto: true });
    expect(json(join(data, "config.json"))).toMatchObject({ pc_name: "my-name", key: before.key });
    expect(readFileSync(join(data, "calls.txt"), "utf8")).toMatch(/0\.1\.1 .*--tray-background/);
    expect(readdirSync(join(server, "backups")).filter((n) => n.startsWith("before-auto-update-"))).toHaveLength(1);

    latest = "0.1.2";
    await again();
    await until("0.1.1 did not come back", async () => state().failed === "0.1.2" && (await ping())?.ready);
    expect((await ping())?.version).toBe("0.1.1");
    expect(await sql("select v from kept")).toEqual([{ v: "history" }]);
    const n = looks;
    await again();
    await until("it did not look again", () => looks > n);
    await new Promise((r) => setTimeout(r, 1500));
    expect(state().began).toBeUndefined(); // the broken one is not tried twice

    latest = "0.1.3";
    const off = await npx("--yes", "--no-open", "--no-auto-update"); // by hand it still updates
    expect(off.code, off.out).toBe(0);
    expect((await ping())?.version).toBe("0.1.3");
    const m = looks;
    await again();
    await new Promise((r) => setTimeout(r, 2000));
    expect([looks, json<{ auto: boolean }>(join(server, "settings.json")).auto]).toEqual([m, false]);
  });
});
