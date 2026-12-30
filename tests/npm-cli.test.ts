// The npm command itself, in throwaway home folders. Real: cli.mjs, server.mjs, the backups and the built-in database.
// Stand-ins: the web app, the plugin's installer and uploader, and the commands `claude` and `xdg-open`.
// Every computer here says it is Linux, so that no test reaches launchd; not on Windows, which cannot run the stand-ins.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from "vitest";
import { call, channelPath, listen } from "../npm/app/control.mjs";
import { sha256Hex } from "../src/lib/auth";
import { SCHEMA } from "../src/lib/schema";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(realpathSync(tmpdir()), "ctt-cli-"));
const pkg = join(tmp, "pkg"), bin = join(tmp, "bin"), PG = "18";

const WEB = `const http = require("node:http"), { createHash } = require("node:crypto"), { readFileSync } = require("node:fs");
const db = globalThis.__cttLocalDb, [owner, hash] = process.env.TRACKER_KEYS.split(":");
const ready = (async () => {
  for (const s of JSON.parse(readFileSync(__dirname + "/schema.json", "utf8"))) await db?.exec(s);
  await db?.query("insert into people (id, name, key_hash, role, scope) select $1, $1, $2, 'admin', 'all' where not exists (select 1 from people)", [owner, hash]);
})();
http.createServer(async (req, res) => {
  const end = (status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); };
  try {
    await ready;
    let text = "";
    for await (const c of req) text += c;
    if (req.url === "/sql") return end(200, (await db.query(text)).rows);
    const key = createHash("sha256").update((req.headers.authorization ?? "").replace("Bearer ", "")).digest("hex");
    end(!db || (await db.query("select 1 from people where key_hash = $1 and revoked_at is null", [key])).rows.length ? 200 : 401, {});
  } catch (e) { end(500, { error: e.message }); }
}).listen(process.env.PORT, process.env.HOSTNAME);
`;

// Writes down how it was called; the uploader it installs sends the ids in usage.txt, and only the new ones without --force.
// What a test puts in first.py runs before the installer changes anything.
const INSTALLER = `import json, os, sys, urllib.request
HOME = os.environ["HOME"]; DATA = os.path.join(HOME, ".claude-token-tracker"); SCRIPTS = os.path.join(DATA, "marketplace", "plugin", "scripts")
def path(name): return os.path.join(DATA, name)
def load(name, default):
    if not os.path.exists(path(name)): return default
    with open(path(name)) as f: return json.load(f)
def save(name, data):
    with open(path(name), "w") as f: json.dump(data, f)
def note(name, args):
    with open(os.path.join(HOME, "calls.txt"), "a") as f: f.write(" ".join([name] + args) + "\\n")
def value(args, name): return next((a.split("=", 1)[1] if "=" in a else args[i + 1] for i, a in enumerate(args) if a.split("=")[0] == name), None)
def tracker(args):
    note("tracker.py", args)
    cfg = load("config.json", {})
    if args[0] == "configure":
        save("config.json", dict(cfg, pc_name=value(args, "--pc")))
        return
    if os.path.exists(os.path.join(HOME, "busy")):
        os.remove(os.path.join(HOME, "busy"))
        return print('sync all: {"skipped": true}')
    usage = os.path.join(HOME, "usage.txt")
    ids = open(usage).read().split() if os.path.exists(usage) else []
    sent = [] if "--force" in args else load("sent.json", [])
    rows = ", ".join("('%s', 'x', '%s', 's', now())" % (cfg["pc_name"], i) for i in ids if i not in sent)
    for insert in ["pcs (pc, person) values ('%s', 'x')" % cfg["pc_name"], "messages (pc, person, message_id, session_id, ts) values " + rows] if rows else []:
        urllib.request.urlopen(urllib.request.Request(cfg["endpoint"] + "/sql", data=("insert into " + insert + " on conflict do nothing").encode())).read()
    save("sent.json", ids)
def install(args):
    note("install.py", args)
    if "--uninstall" in args: return
    if os.path.exists(os.path.join(HOME, "first.py")): exec(open(os.path.join(HOME, "first.py")).read())
    cfg = dict({"pc_name": "this-pc"}, **load("config.json", {}))
    save("config.json", dict(cfg, endpoint=value(args, "--endpoint"), key=os.environ["CTT_KEY"], pc_name=value(args, "--pc") or cfg["pc_name"]))
    os.makedirs(SCRIPTS, exist_ok=True)
    with open(os.path.join(SCRIPTS, "tracker.py"), "w") as f: f.write(open(__file__).read())
    if "--no-backfill" not in args: tracker(["sync", "--all"])
(tracker if __file__.endswith("tracker.py") else install)(sys.argv[1:])
`;

// Runs a command in a terminal of its own and types each answer once the text it belongs to has appeared.
const TERMINAL = `import json, os, pty, sys
answers, seen = json.loads(sys.argv[1]), ""
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[2], sys.argv[2:])
while True:
    try: text = os.read(fd, 65536).decode("utf8", "replace")
    except OSError: break
    if not text: break
    sys.stdout.write(text); sys.stdout.flush(); seen += text
    while answers and answers[0][0] in seen:
        seen = seen.split(answers[0][0], 1)[1]
        os.write(fd, (answers.pop(0)[1] + "\\n").encode())
sys.exit(1 if os.waitpid(pid, 0)[1] else 0)
`;

/** The app's version is the package's, as pack-npm.mjs makes it: any other one is an update to setup, which saves a backup first. */
const { version: VERSION } = JSON.parse(readFileSync(join(root, "npm/package.json"), "utf8")) as { version: string };
type Settings = { port: number; owner: string; key: string; shared?: string };
type Config = { endpoint: string; key: string; pc_name: string };
const homes: Home[] = [], commands = new Set<ChildProcess>();

class Home {
  readonly server: string;
  /** What each command printed and when, shown when the test fails. */
  readonly trace: string[] = [];
  constructor(readonly dir: string) { this.server = this.file(".claude-token-tracker/server"); homes.push(this); }
  file = (name: string) => join(this.dir, name);
  json = <T,>(name: string) => JSON.parse(readFileSync(this.file(name), "utf8")) as T;
  settings = () => this.json<Settings>(".claude-token-tracker/server/settings.json");
  config = () => this.json<Config>(".claude-token-tracker/config.json");
  /** The folders and files beside settings.json whose name starts like this. */
  beside = (start: string) => readdirSync(this.server).filter((n) => n.startsWith(start));
  /** The usage in this computer's logs: one id per message. */
  logs = (...ids: string[]) => writeFileSync(this.file("usage.txt"), ids.join(" "));
  stored = async () => (await this.sql<{ m: string }>("select pc || ' ' || message_id as m from messages order by 1")).map((r) => r.m);
  calls = () => (existsSync(this.file("calls.txt")) ? readFileSync(this.file("calls.txt"), "utf8").trim().split("\n") : []);

  /** Runs the command as the person would; `code` is its exit code, `out` all it printed. `answers`: [question, answer], typed in a terminal. */
  cli(args: string[], env: Record<string, string> = {}, { from = pkg, answers }: { from?: string; answers?: [string, string][] } = {}) {
    return new Promise<{ code: number | null; out: string }>((done) => {
      const line = [process.execPath, join(from, "bin", "cli.mjs"), ...args];
      if (answers) line.unshift("python3", "-c", TERMINAL, JSON.stringify(answers));
      const p = spawn(line[0], line.slice(1), {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          NODE_ENV: "test", HOME: this.dir, CLAUDE_CONFIG_DIR: this.file(".claude"), PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter),
          TMPDIR: tmpdir(), NODE_OPTIONS: `--require ${join(tmp, "linux.cjs")}`, PYTHONPATH: join(tmp, "py"), PYTHONDONTWRITEBYTECODE: "1", ...env,
        },
      });
      let out = "";
      const said = (text: string) => this.trace.push(`${new Date().toISOString().slice(11, 23)} ${args.join(" ")}: ${text.trimEnd()}`);
      said("begins");
      commands.add(p);
      for (const s of [p.stdout, p.stderr]) s.setEncoding("utf8").on("data", (d) => { out += d; said(d); });
      p.on("close", (code) => { commands.delete(p); said(`ends with ${code}`); done({ code, out }); });
    });
  }
  ping = () => call("ping", {}, { dir: this.server }) as Promise<{ ready: boolean; pid: number } | null>;
  async sql<T = Record<string, unknown>>(text: string): Promise<T[]> {
    const r = await fetch(`http://127.0.0.1:${this.settings().port}/sql`, { method: "POST", body: text });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  }
  /** Whether the dashboard takes this key. */
  opens = async (key: string) => (await fetch(`http://127.0.0.1:${this.settings().port}/api/whoami`, { headers: { authorization: `Bearer ${key}` } })).ok;
}

/** Waits until a restore loads its file: it notes `resend` just before it asks the server to, and a moment later the server has begun. */
async function loading(h: Home) {
  while (!(h.settings() as Settings & { resend?: boolean }).resend) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 100));
}
/** Another program that has this port. */
const occupy = (port: number) => new Promise<() => void>((r) => { const s = createServer(); s.listen(port, "127.0.0.1", () => r(() => s.close())); });
const freePort = () => new Promise<number>((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address() as AddressInfo; s.close(() => r(port)); }); });

/** A home folder in which the dashboard was set up and is running. */
async function running(name: string, env: Record<string, string> = {}, args: string[] = []): Promise<Home> {
  const h = new Home(join(tmp, name));
  mkdirSync(h.dir);
  const r = await h.cli(["--yes", "--no-open", "--port", String(await freePort()), ...args], env);
  expect(r.code, r.out).toBe(0);
  return h;
}

describe.skipIf(process.platform === "win32")("npx agents-token-tracker", { timeout: 90_000 }, () => {
  beforeEach(() => {
    const before = homes.length;
    onTestFailed(() => {
      for (const h of homes.slice(before)) {
        const log = join(h.server, "server.log");
        console.error([`--- ${h.dir}, ${new Date().toISOString()}`, ...h.trace, "--- server.log", existsSync(log) ? readFileSync(log, "utf8").slice(-6000) : "none"].join("\n"));
      }
    });
  });
  beforeAll(() => {
    cpSync(join(root, "npm"), pkg, { recursive: true });
    symlinkSync(realpathSync(join(root, "node_modules/@electric-sql/pglite")), join(pkg, "app", "pglite"));
    mkdirSync(join(pkg, "app", "web"));
    writeFileSync(join(pkg, "app", "web", "server.js"), WEB);
    writeFileSync(join(pkg, "app", "web", "schema.json"), JSON.stringify(SCHEMA));
    writeFileSync(join(pkg, "app", "version.json"), JSON.stringify({ version: VERSION, postgres: PG }));
    writeFileSync(join(pkg, "app", "modules.json"), "[]");
    writeFileSync(join(pkg, "install.py"), INSTALLER);
    mkdirSync(bin);
    for (const [name, text] of [["claude", "exit 0"], ["xdg-open", 'echo "$1" >> "$HOME/opened.txt"']]) { writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`); chmodSync(join(bin, name), 0o755); }
    writeFileSync(join(tmp, "linux.cjs"), `Object.defineProperty(process, "platform", { value: "linux" });
const { fetch } = globalThis;
globalThis.fetch = async (to, o) => { if (!String(to).startsWith("http://127.0.0.1:")) throw new Error("no network in tests"); return fetch(to, o); };
if (process.env.DASH) { // the first random bytes give a key that starts with "-"
  const c = require("node:crypto"), real = c.randomBytes;
  c.randomBytes = (n) => { c.randomBytes = real; require("node:module").syncBuiltinESMExports(); return Buffer.alloc(n, 0xfb); };
  require("node:module").syncBuiltinESMExports();
}
`);
    mkdirSync(join(tmp, "py"));
    writeFileSync(join(tmp, "py", "sitecustomize.py"), "import time\nreal = time.sleep\ntime.sleep = lambda s: real(min(s, 0.2))\n"); // the login entry waits 30 s between tries
  });
  afterAll(async () => {
    for (const p of commands) p.kill(); // left by a test that ran out of time
    for (const h of homes) await call("stop", {}, { dir: h.server }).catch(() => {});
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); // without its server.mjs the login entry ends by itself
    for (const h of homes) rmSync(channelPath(h.server), { force: true });
  });

  it("does not tie itself to the virtual environment of the project it is started from", async () => {
    const venv = join(tmp, "project", ".venv");
    mkdirSync(join(venv, "bin"), { recursive: true });
    writeFileSync(join(venv, "bin", "python3"), `#!/bin/sh\necho "${venv}/bin/python3"\n`);
    chmodSync(join(venv, "bin", "python3"), 0o755);
    const h = await running("venv", { VIRTUAL_ENV: venv, PATH: [join(venv, "bin"), bin, dirname(process.execPath), process.env.PATH].join(delimiter) });
    expect(readFileSync(h.file(".config/autostart/claude-token-tracker-server.desktop"), "utf8")).not.toContain(venv);
  });

  it("one of Claude Code and Codex is enough", async () => {
    const h = new Home(join(tmp, "no-claude")), port = String(await freePort()), noClaude = { PATH: [join(tmp, "bin2"), dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) };
    mkdirSync(h.dir);
    mkdirSync(join(tmp, "bin2"));
    symlinkSync(realpathSync(spawnSync("which", ["python3"], { encoding: "utf8" }).stdout.trim()), join(tmp, "bin2", "python3"));
    expect(await h.cli(["--yes", "--no-open", "--port", port], noClaude)).toMatchObject({ code: 1, out: expect.stringContaining("Neither Claude Code nor Codex was found") });
    mkdirSync(h.file(".codex"));
    expect(await h.cli(["--yes", "--no-open", "--no-tray", "--port", port], noClaude)).toMatchObject({ code: 1, out: expect.stringContaining("the tray icon is what sends the usage") });
    const r = await h.cli(["--yes", "--no-open", "--port", port], noClaude);
    expect(r.code, r.out).toBe(0);
  });

  it("started from a file, it never names a package that someone else could publish", async () => {
    const at = join(tmp, "npx", "node_modules"), from = join(at, "agents-token-tracker");
    mkdirSync(at, { recursive: true });
    cpSync(pkg, from, { recursive: true });
    writeFileSync(join(at, ".package-lock.json"), JSON.stringify({ packages: { "node_modules/agents-token-tracker": { resolved: "file:../my%20files/tracker.tgz" } } }));
    const { out } = await new Home(join(tmp, "from-file")).cli(["--help"], {}, { from });
    expect(out).toContain(`npx -y -p "${join(tmp, "my files", "tracker.tgz")}" agents-token-tracker [command]`);
    expect(out).not.toContain("npx agents-token-tracker");
  });

  it("share finds this computer's Tailscale address itself and opens it only once the key is asked for", async () => {
    const h = await running("tailscale"), { port } = h.settings();
    const log = h.file("tailscale.txt"), bin3 = join(tmp, "bin3"), env = { PATH: [bin3, bin, dirname(process.execPath), process.env.PATH].join(delimiter) };
    mkdirSync(bin3);
    writeFileSync(join(bin3, "tailscale"), `#!/bin/sh\nif [ "$1" = status ]; then echo '{"BackendState":"Running","Self":{"DNSName":"my-pc.tail1.ts.net."}}'; exit 0; fi\necho "$@ | $(grep -c '"shared"' "$HOME/.claude-token-tracker/server/settings.json")" >> "$HOME/tailscale.txt"\n`);
    chmodSync(join(bin3, "tailscale"), 0o755);
    const on = await h.cli(["share"], env);
    expect(on.code, on.out).toBe(0);
    expect(h.settings().shared).toBe(`https://my-pc.tail1.ts.net:${port}`);
    expect(on.out).toContain(`join https://my-pc.tail1.ts.net:${port}`);
    expect((await h.cli(["share", "--off"], env)).out).toContain("Tailscale no longer carries");
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([`serve --bg --https=${port} http://127.0.0.1:${port} | 1`, `serve --https=${port} off | 1`]);
  });

  it("never makes a key that a command line would read as an option", async () => {
    const h = await running("dash", { DASH: "1" });
    expect(h.settings().key).toMatch(/^[A-Za-z0-9_][A-Za-z0-9_-]{31}$/);
  });

  it("keeps Claude Code's settings file as private as it was, and uninstall puts it back", async () => {
    const h = new Home(join(tmp, "claude-settings")), file = h.file(".claude/settings.json"), mode = () => statSync(file).mode & 0o777;
    mkdirSync(h.file(".claude"), { recursive: true });
    writeFileSync(file, '{"model":"opus"}', { mode: 0o600 });
    expect((await h.cli(["--yes", "--no-open", "--keep-logs", "--port", String(await freePort())])).code).toBe(0);
    expect([h.json(".claude/settings.json"), mode()]).toEqual([{ model: "opus", cleanupPeriodDays: 3650 }, 0o600]);
    expect((await h.cli(["uninstall"])).code).toBe(0);
    expect([h.json(".claude/settings.json"), mode()]).toEqual([{ model: "opus" }, 0o600]);
  });

  it("a linked Claude Code settings file stays linked, and one that cannot be written stops nothing", async () => {
    const h = new Home(join(tmp, "linked-settings")), file = h.file(".claude/settings.json"), dotfiles = h.file("dotfiles"), setup = ["--yes", "--no-open", "--keep-logs"];
    const inTheWay = join(dotfiles, "claude.json.tmp"); // a folder, which stops the write for every user, root too
    mkdirSync(h.file(".claude"), { recursive: true });
    mkdirSync(inTheWay, { recursive: true });
    writeFileSync(join(dotfiles, "claude.json"), '{"model":"opus"}', { mode: 0o600 });
    symlinkSync("../dotfiles/claude.json", file);
    const first = await h.cli([...setup, "--port", String(await freePort())]);
    expect(first).toMatchObject({ code: 0, out: expect.stringMatching(/could not write .*settings\.json \(EISDIR.*\)\. Nothing was changed\. .*\n[^]*Your dashboard: /) });
    expect(h.json("dotfiles/claude.json")).toEqual({ model: "opus" });
    expect(h.settings()).not.toHaveProperty("logDays");

    rmSync(inTheWay, { recursive: true });
    expect((await h.cli(setup)).code).toBe(0);
    expect([readlinkSync(file), h.json("dotfiles/claude.json"), statSync(file).mode & 0o777]).toEqual(["../dotfiles/claude.json", { model: "opus", cleanupPeriodDays: 3650 }, 0o600]);
    mkdirSync(inTheWay);
    expect(await h.cli(["uninstall"])).toMatchObject({ code: 0, out: expect.stringMatching(/Set its cleanupPeriodDays back yourself; before it was not there\.\nRemoved\./) });

    rmSync(dotfiles, { recursive: true }); // the link points to nothing yet
    expect((await h.cli(setup)).code).toBe(0);
    expect([readlinkSync(file), h.json("dotfiles/claude.json")]).toEqual(["../dotfiles/claude.json", { cleanupPeriodDays: 3650 }]);
    expect((await h.cli(["uninstall"])).code).toBe(0);
    expect([readlinkSync(file), h.json("dotfiles/claude.json"), readdirSync(dotfiles)]).toEqual(["../dotfiles/claude.json", {}, ["claude.json"]]);
  });

  it("join leaves no half dashboard behind, and an own one can follow", async () => {
    const main = await running("main"), h = new Home(join(tmp, "joined")), to = ["join", `http://127.0.0.1:${main.settings().port}`, "--keep-logs"];
    mkdirSync(h.file(".claude"), { recursive: true });
    writeFileSync(h.file(".claude/settings.json"), '{"model":"opus"}');
    for (const again of [false, true]) expect((await h.cli(to, { CTT_KEY: main.settings().key })).code, String(again)).toBe(0);
    expect(existsSync(join(h.server, "settings.json"))).toBe(false);
    expect((await h.cli(["status"])).out).toMatch(/^Sending to/);

    mkdirSync(h.server, { recursive: true });
    writeFileSync(join(h.server, "settings.json"), '{"absent":[],"logDays":null}'); // a file without a key is no dashboard either
    expect(await h.cli(["open"])).toMatchObject({ code: 1, out: expect.stringContaining("not set up") });
    const own = await h.cli(["--yes", "--no-open", "--port", String(await freePort())]);
    expect(own.code, own.out).toBe(0);
    expect(h.config().endpoint).toBe(`http://127.0.0.1:${h.settings().port}`);
    expect(await h.opens(h.settings().key)).toBe(true);
    expect((await h.cli(["uninstall"])).code).toBe(0);
    expect(h.json(".claude/settings.json")).toEqual({ model: "opus" }); // also what the first join changed
  });

  it("a join that fails leaves everything as it was, the own dashboard too", async () => {
    const main = await running("not-reached"), to = `http://127.0.0.1:${main.settings().port}`, join_ = ["join", to, "--yes", "--keep-logs"], env = { CTT_KEY: main.settings().key };
    const h = await running("stays"), entry = h.file(".config/autostart/claude-token-tracker-server.desktop"), own = h.config().endpoint, pid = (await h.ping())?.pid;
    h.logs("a");
    mkdirSync(h.file(".claude"));
    writeFileSync(h.file(".claude/settings.json"), '{"model":"opus"}');
    const now = async () => [
      ...[".claude/settings.json", ".claude-token-tracker/config.json", ".claude-token-tracker/server/settings.json"].map((n) => readFileSync(h.file(n), "utf8")),
      existsSync(h.file(".claude-token-tracker/joined.json")), existsSync(entry), (await h.ping())?.pid,
    ];
    const before = await now();
    expect(before.slice(3)).toEqual([false, true, pid]);
    writeFileSync(h.file("first.py"), "sys.exit('This PC keeps its current server')");
    const r = await h.cli(join_, env);
    expect(r).toMatchObject({ code: 1, out: expect.stringMatching(new RegExp(`keeps its current server[^]*did not join: it still sends its usage to ${own}, and its own dashboard is as it was\\.\n$`)) });
    expect(await now()).toEqual(before);
    expect(await h.cli(["join", own, "--yes"], { CTT_KEY: h.settings().key })).toEqual({ code: 1, out: expect.stringContaining("this computer's own dashboard. Run join on the other computers.") });
    expect(await now()).toEqual(before);

    const fresh = new Home(join(tmp, "stays-without"));
    mkdirSync(fresh.dir);
    writeFileSync(fresh.file("first.py"), "sys.exit(1)");
    expect(await fresh.cli(join_, env)).toMatchObject({ code: 1, out: expect.stringMatching(/did not join: it sends its usage nowhere, as before\.\n$/) });
    expect([existsSync(fresh.file(".claude-token-tracker/joined.json")), existsSync(fresh.file(".claude"))]).toEqual([false, false]);

    writeFileSync(h.file("first.py"), `save("config.json", {"endpoint": "${to}", "key": os.environ["CTT_KEY"], "pc_name": "this-pc"}); sys.exit(1)`); // after the move
    expect(await h.cli(join_, env)).toMatchObject({ code: 1, out: expect.stringMatching(/sends its usage to .* now, but the rest did not finish.*Run the same command again\.\n$/) });
    expect((await h.ping())?.pid).toBe(pid);

    writeFileSync(h.file("first.py"), `open(os.path.join(HOME, ".claude", "settings.json"), "w").write('{"model": "opus", "statusLine": 1}')`); // as the installer does
    const done = await h.cli(join_, env);
    expect(done.code, done.out).toBe(0);
    expect([h.config().endpoint, await h.ping(), existsSync(entry)]).toEqual([to, null, false]);
    expect([h.json(".claude/settings.json"), h.settings()]).toEqual([{ model: "opus", statusLine: 1, cleanupPeriodDays: 3650 }, expect.objectContaining({ logDays: null })]);
    expect(await main.stored()).toEqual(["this-pc a"]);
  });

  it("join says that the whole history goes out; chat upload stays on only for the own dashboard", async () => {
    const h = await running("chats"), installs = () => h.calls().filter((c) => c.startsWith("install.py"));
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toContain("--share-chats");
    writeFileSync(h.file(".claude-token-tracker/config.json"), JSON.stringify({ ...h.config(), endpoint: "https://team.example", share_chats: true }));
    expect((await h.cli(["--yes", "--no-open"])).code).toBe(0);
    expect(installs().at(-1)).toContain("--share-chats");

    const asked = await h.cli(["join", "https://team.example"]); // no key and nobody to ask
    expect(asked).toMatchObject({ code: 1, out: expect.stringMatching(/whole usage history of this computer to https:\/\/team\.example[^]*No key given.*npx agents-token-tracker share https:\/\/team\.example$/m) });
    const main = await running("team"), to = `http://127.0.0.1:${main.settings().port}`;
    const refused = await h.cli(["join", to], { CTT_KEY: "from-before-share-off" });
    expect(refused).toMatchObject({ code: 1, out: expect.stringMatching(new RegExp(`did not accept that key.*npx agents-token-tracker share ${to}$`, "m")) });
    const joined = await h.cli(["join", to, "--yes"], { CTT_KEY: main.settings().key });
    expect(joined.code, joined.out).toBe(0);
    expect(installs().at(-1)).not.toContain("--share-chats");
  });

  it("an uninstalled plugin sends nowhere", async () => {
    const h = await running("uninstalled");
    expect((await h.cli(["uninstall"])).code).toBe(0);
    writeFileSync(h.file(".claude-token-tracker/config.json"), JSON.stringify({ endpoint: "https://team.example", pc_name: "this-pc" }));
    expect((await h.cli(["status"])).out).toMatch(/Sending to\s+nothing/);
    expect((await h.cli(["--yes", "--no-open"])).out).not.toContain("team.example");
  });

  it("backup says why it could not save, and the dashboard goes on", async () => {
    const h = await running("backup");
    await h.sql("insert into messages (pc, person, message_id, session_id) select 'pc', 'bob', md5(i::text), md5((-i)::text) from generate_series(1, 6000) i");
    writeFileSync(h.file("not-a-folder"), "");
    mkdirSync(h.file("taken.gz.part"));
    for (const [file, why] of [["not-a-folder/b.gz", /EEXIST|ENOTDIR/], ["taken.gz", /EISDIR/]] as const) {
      const r = await h.cli(["backup", h.file(file)]);
      expect(r, file).toMatchObject({ code: 1, out: expect.stringMatching(why) });
      expect(r.out).toContain("Your data was not changed.");
    }
    expect(await h.sql("select count(*)::int as n from messages")).toEqual([{ n: 6000 }]);
    const ok = await h.cli(["backup", h.file("b.gz")]);
    expect(ok).toMatchObject({ code: 0, out: expect.stringMatching(/^Saved \d+ rows to /) });
    expect(statSync(h.file("b.gz")).mode & 0o777).toBe(0o600);
  });

  it("says in plain words when a file cannot be written", async () => {
    const h = new Home(join(tmp, "unwritable"));
    mkdirSync(join(h.server, "settings.json.tmp"), { recursive: true });
    const r = await h.cli(["--yes", "--no-open"]);
    expect(r).toMatchObject({ code: 1, out: expect.stringMatching(/^It stopped halfway: EISDIR.*\nCheck that the disk has space left/) });
  });

  it("a damaged app is repaired, and the database it could not back up is copied first", async () => {
    const h = await running("damaged-app");
    h.logs("a", "b");
    expect((await h.cli(["--yes", "--no-open"])).code).toBe(0);
    await h.cli(["stop"]);
    rmSync(join(h.server, "app", "web", "server.js"));
    const r = await h.cli(["--yes", "--no-open"]);
    expect(r.code, r.out).toBe(0);
    expect(await h.stored()).toEqual(["this-pc a", "this-pc b"]);
    expect(h.beside("db")).toEqual(["db", expect.stringMatching(/^db-before-repair-\d{4}-/)]);
    expect(r.out).toContain(h.beside("db-before-repair")[0]);
    expect(existsSync(join(h.server, h.beside("db-before-repair")[0], "global", "pg_control"))).toBe(true);
  });

  it("another program on its port: says so at once, and --port moves it", async () => {
    const h = await running("port-taken"), { port, key } = h.settings(), free = await freePort();
    h.logs("a");
    await h.cli(["share", "https://pc.tail1.ts.net"]);
    await h.cli(["stop"]);
    const leave = [await occupy(port), await occupy(free)];
    for (const args of [["start"], ["--yes", "--no-open"]]) {
      expect(await h.cli(args)).toMatchObject({ code: 1, out: expect.stringMatching(new RegExp(`Another program uses port ${port}.*npx agents-token-tracker --port \\d+`)) });
    }
    expect(await h.cli(["--yes", "--no-open", "--port", String(free)])).toMatchObject({ code: 1, out: expect.stringContaining(`Port ${free} is in use`) });
    expect(h.settings().port).toBe(port);
    const first = new Home(join(tmp, "port-taken-first"));
    mkdirSync(first.dir);
    expect(await first.cli(["--yes", "--no-open", "--port", String(free)])).toEqual({ code: 1, out: `Port ${free} is in use. Choose another one.\n` });
    leave[1]();
    const r = await h.cli(["--yes", "--no-open", "--port", String(free)]);
    leave[0]();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`tailscale serve --bg --https=443 http://127.0.0.1:${free}`);
    expect(h.settings()).toMatchObject({ port: free, key, shared: "https://pc.tail1.ts.net" });
    expect(h.config().endpoint).toBe(`http://127.0.0.1:${free}`);
    expect(await h.stored()).toEqual(["this-pc a"]);
    expect(h.beside("db")).toEqual(["db"]); // it could start on the new port, so there is a real backup
    expect(readdirSync(join(h.server, "backups"))).toEqual([expect.stringMatching(/^before-update-/)]);
  });

  it("stop holds also while it is still starting, and between two tries", async () => {
    const h = await running("stop-holds"), { port } = h.settings(), soon = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // A slow Python may not yet have read run.pyw when stop finishes. Signal as it records
    // the start time, before launching Node. A login that starts after stop is allowed.
    const signal = `import runpy, sys
def began(event, args):
    if event == "os.putenv" and args[0] in (b"CTT_RUN", "CTT_RUN"):
        print("1", end="", flush=True)
sys.addaudithook(began)
runpy.run_path(sys.argv[1], run_name="__main__")`;
    const login = () => new Promise<void>((resolve, reject) => {
      const p = spawn("python3", ["-c", signal, join(h.server, "run.pyw")], {
        stdio: ["ignore", "pipe", "ignore"],
        env: { HOME: h.dir, PATH: process.env.PATH, NODE_ENV: "test", TMPDIR: tmpdir(), PYTHONPATH: join(tmp, "py") },
      });
      commands.add(p);
      let began = false;
      p.stdout.once("data", (data) => {
        if (data.toString() !== "1") return reject(new Error("unexpected login signal"));
        began = true;
        resolve();
      });
      p.once("error", reject);
      p.once("close", () => {
        commands.delete(p);
        if (!began) reject(new Error("login ended before recording its start time"));
      });
    });
    await h.cli(["stop"]);
    await login();
    while (!(await h.ping())) await soon(5);
    expect((await h.cli(["stop"])).out).toBe("Stopped until you start it or log in again.\n");
    await soon(3000);
    expect(await h.ping()).toBeNull();

    const free = await occupy(port);
    await login();
    await soon(1500);
    expect((await h.cli(["stop"])).code).toBe(0);
    free();
    await soon(3000);
    expect(await h.ping()).toBeNull();

    for (const ms of [0, 100, 200, 400]) { // before the server is there to be asked
      await login();
      if (ms) await soon(ms);
      expect((await h.cli(["stop"])).code).toBe(0);
      await soon(2000);
      expect(await h.ping(), `stopped after ${ms} ms`).toBeNull();
    }
    expect((await h.cli(["start"])).code).toBe(0);

    const { pid } = (await h.ping())!, runner = join(h.server, "run.pyw"); // a restore starts it anew while stop still waits for its end
    process.kill(pid, "SIGSTOP");
    const stopping = h.cli(["stop"]);
    await soon(2000);
    writeFileSync(runner, readFileSync(runner));
    process.kill(pid, "SIGCONT");
    expect((await stopping).code).toBe(0);
    expect(readFileSync(runner, "utf8")).not.toContain("# stopped\n");
  });

  it("a start while a crashing server is still there takes over from it, and one that finds a command at work ends", async () => {
    const h = await running("takes-over"), soon = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const login = () => new Promise<void>((ended) => { const p = spawn("python3", [join(h.server, "run.pyw")], { stdio: "ignore", env: { HOME: h.dir, PATH: process.env.PATH, NODE_ENV: "test", TMPDIR: tmpdir(), PYTHONPATH: join(tmp, "py") } }); commands.add(p); p.on("close", () => ended()); });
    await h.cli(["stop"]);
    const command = (await listen(() => ({ command: true }), h.server))!;
    await login(); // ends by itself
    await new Promise((r) => command.close(r));
    expect(await h.ping()).toBeNull();

    const crashing = (await listen(() => ({ ready: false, pid: 1 }), h.server))!;
    void login();
    await soon(1500);
    await new Promise((r) => crashing.close(r));
    for (let i = 0; i < 100 && !(await h.ping())?.ready; i++) await soon(100);
    expect((await h.ping())?.ready).toBe(true);
  });

  it("a database that no server can open: setup keeps it and says what to do, restore puts a backup into a new one", async () => {
    const h = await running("damaged-db"), saved = h.file("good.gz"), broken = (dir: string) => existsSync(join(h.server, dir, "PG_VERSION")) && !existsSync(join(h.server, dir, "global", "pg_control"));
    h.logs("a", "b");
    await h.cli(["--yes", "--no-open"]);
    expect((await h.cli(["backup", saved])).code).toBe(0);
    await h.cli(["stop"]);
    rmSync(join(h.server, "db", "global", "pg_control"));
    for (const again of [false, true]) { // the second try needs no second copy
      const r = await h.cli(["--yes", "--no-open"]);
      expect(r, String(again)).toMatchObject({ code: 1, out: expect.stringMatching(/did not start[^]*Nothing was deleted[^]*npx agents-token-tracker restore <file>/) });
      expect(h.beside("db")).toEqual(["db", "db-before-repair"]);
      expect(broken("db") && broken("db-before-repair")).toBe(true);
    }
    const r = await h.cli(["restore", saved, "--yes"]);
    expect(r.code, r.out).toBe(0);
    expect(await h.stored()).toEqual(["this-pc a", "this-pc b"]);
    const [db, aside, copy, ...more] = h.beside("db").sort((a, b) => Number(a.includes("repair")) - Number(b.includes("repair")) || a.length - b.length);
    expect([db, more]).toEqual(["db", []]);
    expect(broken(aside) && broken(copy)).toBe(true); // both are still there, and both are named
    expect(r.out).toContain(`What was there before is in ${join(h.server, aside)}`);
    expect(r.out).toContain(join(h.server, copy));
  });

  it("a new PostgreSQL version is not put over a dashboard that cannot save its data", async () => {
    const h = await running("other-postgres"), next = join(tmp, "next");
    cpSync(pkg, next, { recursive: true });
    writeFileSync(join(next, "app", "version.json"), JSON.stringify({ version: "99.0.0", postgres: "99" }));
    await h.cli(["stop"]);
    rmSync(join(h.server, "app", "web", "server.js"));
    const r = await h.cli(["--yes", "--no-open"], {}, { from: next });
    expect(r).toMatchObject({ code: 1, out: expect.stringContaining(`Your data was not changed.\nRepair that version first: npx agents-token-tracker@${VERSION}\n`) });
    expect(h.beside("db")).toEqual(["db"]);
    renameSync(join(h.server, "settings.json"), h.file("lost.json")); // without it the old version cannot save its data either
    expect(await h.cli(["--yes", "--no-open"], {}, { from: next })).toMatchObject({ code: 1, out: expect.stringContaining(`cannot open. Set up the version you had before (npx agents-token-tracker@${VERSION}), then`) });
    expect(h.json(".claude-token-tracker/server/app/version.json")).toEqual({ version: VERSION, postgres: PG });
    const before = await h.cli(["--yes", "--no-open"]); // which is what both told us to do
    expect(before.code, before.out + readFileSync(join(h.server, "server.log"), "utf8").slice(-3000)).toBe(0);
  });

  it("a new PostgreSQL version takes the data over through a backup, with what came in while it did", async () => {
    const h = await running("next-postgres");
    h.logs("a", "b");
    await h.cli(["--yes", "--no-open"]);
    await h.sql("delete from messages where message_id = 'b'"); // as if it came after the backup: sent, but only in the old database
    writeFileSync(join(h.server, "db", "PG_VERSION"), "17\n"); // the running server has read this already
    writeFileSync(join(h.server, "app", "version.json"), JSON.stringify({ version: VERSION, postgres: "17" }));
    const r = await h.cli(["--yes", "--no-open"]);
    expect(r.code, r.out).toBe(0);
    expect(await h.stored()).toEqual(["this-pc a", "this-pc b"]);
    expect(h.beside("db")).toEqual(["db", expect.stringMatching(/^db-postgres17-/)]);
    expect(readdirSync(join(h.server, "backups"))).toEqual([expect.stringMatching(/^before-update-/)]);
  });

  it("a lost settings.json gets a new one, also while the dashboard runs", async () => {
    const h = await running("lost-settings"), { port, key } = h.settings();
    h.logs("a");
    await h.cli(["--yes", "--no-open"]);
    renameSync(join(h.server, "settings.json"), h.file("lost.json"));
    const r = await h.cli(["--yes", "--no-open", "--port", String(port)]); // the port it has itself
    expect(r.code, r.out).toBe(0);
    expect([h.settings().port, await h.opens(h.settings().key), await h.opens(key)]).toEqual([port, true, false]);
    expect(await h.stored()).toEqual(["this-pc a"]);
  });

  it("uninstall ends the dashboard and its login entry also without settings.json", async () => {
    const h = await running("uninstall-lost"), login = h.file(".config/autostart/claude-token-tracker-server.desktop");
    expect(existsSync(login)).toBe(true);
    renameSync(join(h.server, "settings.json"), h.file("lost.json"));
    expect(await h.cli(["uninstall"])).toMatchObject({ code: 0, out: expect.stringContaining("Removed.") });
    expect([await h.ping(), existsSync(login), h.beside("db")]).toEqual([null, false, ["db"]]);
  });

  it("a second setup at the same moment waits its turn, so the plugin and the dashboard have one key", async () => {
    const h = new Home(join(tmp, "twice")), port = String(await freePort());
    mkdirSync(h.dir);
    const both = await Promise.all([1, 2].map(() => h.cli(["--yes", "--no-open", "--port", port])));
    expect(both.map((r) => r.code).sort(), both.map((r) => r.out).join("\n")).toEqual([0, 1]);
    expect(both.find((r) => r.code)!.out).toContain("Another Agent Token Tracker command is still running.");
    expect([h.config().key, await h.opens(h.config().key)]).toEqual([h.settings().key, true]);
    expect((await h.cli(["--yes", "--no-open"])).code).toBe(0); // the lock is gone
  });

  it("an update that cannot be copied leaves the dashboard running and no half copy", async () => {
    const h = await running("no-space"), pid = (await h.ping())!.pid, full = join(tmp, "pkg-full");
    cpSync(pkg, full, { recursive: true });
    writeFileSync(join(full, "app", "modules.json"), '["not-there"]'); // breaks off, as on a full disk
    expect(await h.cli(["--yes", "--no-open"], {}, { from: full })).toMatchObject({ code: 1, out: expect.stringContaining("It stopped halfway") });
    expect([(await h.ping())?.pid, h.beside("app")]).toEqual([pid, ["app"]]);
    expect((await h.cli(["--yes", "--no-open"])).code).toBe(0);
  });

  it("a card that a server was computing when it crashed is free again after the next start", async () => {
    const h = await running("crashed-card");
    await h.sql("insert into card_cache (key, route, person, input, body, computed_at, read_at, refreshing_until) values ('k', 'stats', 'x', '', '', to_timestamp(0), now(), now() + interval '5 minutes')");
    process.kill((await h.ping())!.pid, "SIGKILL");
    expect((await h.cli(["start"])).code).toBe(0);
    expect(await h.sql("select key, refreshing_until from card_cache")).toEqual([{ key: "k", refreshing_until: null }]);
    await h.sql("drop table card_cache"); // as after a first start that was cut off: the tables are made one by one
    expect([(await h.cli(["stop"])).code, (await h.cli(["start"])).code, (await h.ping())?.ready]).toEqual([0, 0, true]);
  });

  it("a restored history has planner statistics at once: without them the dashboard hangs for minutes", async () => {
    const h = await running("statistics"), file = h.file("history.gz");
    h.logs("a", "b");
    await h.cli(["--yes", "--no-open"]);
    await h.cli(["backup", file]);
    expect((await h.cli(["restore", file, "--yes"])).code).toBe(0);
    expect(await h.sql("select relname from pg_class where relname in ('messages', 'people') and reltuples < 0")).toEqual([]);
  });

  it("an empty database in place of a renamed one gets everything again that this computer has", async () => {
    const h = await running("empty-db");
    h.logs("a", "b");
    await h.cli(["--yes", "--no-open"]);
    await h.cli(["stop"]);
    renameSync(join(h.server, "db"), join(h.server, "my-old-db"));
    expect((await h.cli(["--yes", "--no-open"])).code).toBe(0);
    expect(await h.stored()).toEqual(["this-pc a", "this-pc b"]);
  });

  it("restore looks at the whole file before it touches anything", async () => {
    const h = await running("bad-file");
    h.logs("a");
    await h.cli(["--yes", "--no-open"]);
    await h.cli(["backup", h.file("good.gz")]);
    const { pid } = (await h.ping())!;
    writeFileSync(h.file("cut.gz"), readFileSync(h.file("good.gz")).subarray(0, -200));
    writeFileSync(h.file("other.gz"), gzipSync('{"some":"json"}\n'));
    for (const file of ["cut.gz", "other.gz"]) {
      expect(await h.cli(["restore", h.file(file), "--yes"]), file).toMatchObject({ code: 1, out: expect.stringMatching(/^This backup cannot be loaded: .*\nNothing was changed\.\n$/) });
    }
    expect(await h.cli(["restore", h.file("good.gz"), "--yes", "--pc", "nobody"])).toMatchObject({ code: 1, out: expect.stringContaining("It has: this-pc\nNothing was changed.") });
    expect([existsSync(join(h.server, "backups")), await h.stored(), (await h.ping())?.pid]).toEqual([false, ["this-pc a"], pid]);
  });

  it("restore brings back what is newer than the backup, and names the other computers' part", async () => {
    const h = await running("newer");
    h.logs("a");
    await h.cli(["--yes", "--no-open"]);
    await h.cli(["backup", h.file("old.gz")]);
    h.logs("a", "b", "c");
    await h.cli(["--yes", "--no-open"]);
    expect(await h.stored()).toEqual(["this-pc a", "this-pc b", "this-pc c"]);
    writeFileSync(h.file("busy"), ""); // another upload runs when the first try comes
    const alone = await h.cli(["restore", h.file("old.gz"), "--yes"]);
    expect(alone.code, alone.out).toBe(0);
    expect(await h.stored()).toEqual(["this-pc a", "this-pc b", "this-pc c"]);
    expect(alone.out).not.toContain("Other computers");
    await h.cli(["share", "https://pc.tail1.ts.net"]);
    expect((await h.cli(["restore", h.file("old.gz"), "--yes"])).out).toMatch(/Other computers that send to this one[^]*tracker\.py" sync --all --force/);
  });

  it("an upload during the restore of a backup made under another name does not keep this computer out", async () => {
    const h = await running("other-owner"), file = h.file("bob.gz"), { owner } = h.settings();
    const rows = Array.from({ length: 20_000 }, (_, i) => JSON.stringify({ pc: "old-mac", person: "bob", message_id: `m${i}`, session_id: "s", ts: "2026-12-01T10:00:00Z" }));
    writeFileSync(file, gzipSync(['{"format":"claude-token-tracker-backup","v":1,"owner":"bob"}', '{"table":"messages"}', ...rows, '{"table":"pcs"}', '{"pc":"old-mac","person":"bob"}', '{"table":"people"}', '{"id":"bob","name":"Bob","key_hash":"h1"}', ""].join("\n")));
    const done = h.cli(["restore", file, "--yes"]);
    await loading(h);
    await h.sql(`insert into pcs (pc, person) values ('this-pc', '${owner}')`); // waits for it, as every query does
    expect((await done).code).toBe(0);
    expect(await h.sql("select pc, person from pcs order by pc")).toEqual([{ pc: "old-mac", person: "bob" }, { pc: "this-pc", person: "bob" }]);
  });

  it("a restore that is cut off, or stopped by another command, does not leave this computer's usage out", async () => {
    const h = await running("cut-off"), big = h.file("big.gz");
    const own = async () => (await h.stored()).filter((m) => m.startsWith("this-pc"));
    h.logs("a");
    await h.cli(["--yes", "--no-open"]);
    const rows = Array.from({ length: 40_000 }, (_, i) => JSON.stringify({ pc: "old-mac", person: "bob", message_id: `m${i}`, session_id: "s", ts: "2026-12-01T10:00:00Z" }));
    writeFileSync(big, gzipSync(['{"format":"claude-token-tracker-backup","v":1,"owner":"bob"}', '{"table":"messages"}', ...rows, '{"table":"people"}', '{"id":"bob","name":"Bob","key_hash":"h1"}', ""].join("\n")));

    const stopped = h.cli(["restore", big, "--yes"]);
    await loading(h);
    expect((await h.cli(["stop"])).code).toBe(0);
    expect(await stopped).toMatchObject({ code: 0, out: expect.stringContaining("Restored 40001 rows.") });
    expect(await own()).toEqual(["this-pc a"]);

    const cut = h.cli(["restore", big, "--yes"]);
    await loading(h);
    for (const p of commands) p.kill("SIGINT");
    expect((await cut).code).not.toBe(0);
    expect([(await h.stored()).length, await own(), await h.opens(h.settings().key)]).toEqual([40_000, [], true]); // the dashboard went on alone
    expect((await h.cli(["--yes", "--no-open"])).code).toBe(0);
    expect([await own(), h.settings()]).toEqual([["this-pc a"], expect.not.objectContaining({ resend: true })]);
  });

  it("restore on a new computer asks which one it was, so that nothing counts twice", async () => {
    const old = await running("old-computer", {}, ["--pc", "old-mac"]), file = old.file("moved.gz");
    old.logs("a", "b");
    await old.cli(["--yes", "--no-open"]);
    await old.cli(["backup", file]);
    const moved = async (name: string) => { const h = await running(name); h.logs("a", "b", "c"); return h; }; // the logs came along, with a newer message

    const asked = await moved("asked"), sure = "Continue? [y/N] ";
    const r = await asked.cli(["restore", file], {}, { answers: [["press Enter: ", "old-mc"], ["press Enter: ", "old-mac"], [sure, "y"]] });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("The backup has usage from: old-mac. This computer is called this-pc.");
    expect(await asked.stored()).toEqual(["old-mac a", "old-mac b", "old-mac c"]);

    const other = await moved("another-one");
    expect((await other.cli(["restore", file], {}, { answers: [["press Enter: ", "old-mac"], [sure, "n"]] })).code).toBe(1);
    expect(other.config().pc_name).toBe("this-pc"); // nothing was changed
    expect((await other.cli(["restore", file], {}, { answers: [["press Enter: ", ""], [sure, "y"]] })).code).toBe(0);
    expect((await other.stored()).filter((m) => m.startsWith("this-pc"))).toEqual(["this-pc a", "this-pc b", "this-pc c"]);

    const silent = await moved("silent"), hint = await silent.cli(["restore", file, "--yes"]);
    expect(hint).toMatchObject({ code: 0, out: expect.stringContaining("run the same restore again with --pc <that name>") });
    expect((await silent.cli(["restore", file, "--yes", "--pc", "old-mac"])).code).toBe(0);
    expect(await silent.stored()).toEqual(["old-mac a", "old-mac b", "old-mac c"]);
  });

  it("share --off ends every key that was given away, and prints how to end the proxy", async () => {
    const h = await running("share"), { key } = h.settings();
    await h.sql(`insert into people (id, name, key_hash, role) values ('eve', 'Eve', '${sha256Hex("eves-key")}', 'admin')`);
    const on = await h.cli(["share", "https://pc.tail1.ts.net:8443"]);
    expect(on).toMatchObject({ code: 0, out: expect.stringContaining(key) });
    expect(on.out).toContain(`tailscale serve --bg --https=8443 http://127.0.0.1:${h.settings().port}`);
    expect([h.settings().key, h.config().key, await h.opens(key), await h.opens("eves-key")]).toEqual([key, key, true, true]); // PCs that joined stay in

    const off = await h.cli(["share", "--off"]), now = h.settings().key;
    expect(off).toMatchObject({ code: 0, out: expect.stringContaining("tailscale serve --https=8443 off") });
    expect(off.out).toContain("https://pc.tail1.ts.net:8443");
    expect(now).not.toBe(key);
    expect([h.config().key, await h.opens(now), await h.opens(key), await h.opens("eves-key")]).toEqual([now, true, false, false]);
    expect(statSync(h.file(".claude-token-tracker/config.json")).mode & 0o777).toBe(0o600);
    expect(await h.sql("select id, revoked_at is null as active from people order by id")).toEqual([{ id: "eve", active: false }, { id: h.settings().owner, active: true }]);
  });

  it("share --off leaves the key alone in a database of one's own", async () => {
    const h = await running("own-database"), s = h.settings();
    writeFileSync(join(h.server, "settings.json"), JSON.stringify({ ...s, databaseUrl: "postgres://db.invalid/x" }));
    const off = await h.cli(["share", "--off"]);
    expect(off).toMatchObject({ code: 0, out: expect.stringContaining("The key stays the same") });
    expect([h.settings().key, h.config().key]).toEqual([s.key, s.key]);
    writeFileSync(join(h.server, "db", "PG_VERSION"), "17\n"); // this folder is not in use, so its version does not matter
    const again = await h.cli(["--yes", "--no-open"]);
    expect(again.code, again.out).toBe(0);
  });
});
