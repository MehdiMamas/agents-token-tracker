#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, hostname, userInfo } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { inspect } from "../app/backup.mjs";
import { DATA_DIR, SERVER_DIR, ServerError, call, listen } from "../app/control.mjs";
import { REGISTRY, latestVersion, newer, noteUpdate, updateState, usualPath } from "../app/update.mjs";
import { lastStart, loginEntry, pauseService, removeService, startService } from "./service.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { name: NAME, version } = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));
/** Where npx got this from, as it noted it; null when npx did not start it. */
const FROM = (() => {
  try {
    const all = JSON.parse(readFileSync(join(PKG, "..", ".package-lock.json"), "utf8")).packages;
    return Object.entries(all).find(([k]) => k.endsWith(`node_modules/${NAME}`))[1].resolved;
  } catch { return null; }
})();
/** The package file this was started from (npx -p FILE agents-token-tracker). */
const FILE = FROM?.startsWith("file:") ? resolve(PKG, "..", "..", decodeURIComponent(FROM.slice(5))) : null;
const FROM_NPM = !!FROM?.startsWith(`${REGISTRY}/`); // only then does it update itself from there
/** What to type to run this again. Never the bare name when it came as a file: on npm that name could be someone else's. */
const fromFile = (file) => `npx -y -p "${file}" ${NAME}`; // npx "FILE" alone fails: it takes a path for a program, and a bare file name for one in another folder
const RUN = FILE ? fromFile(FILE) : `npx ${NAME}`;
const versionRun = (v) => (FILE ? `the same with the file of version ${v}` : `${RUN}@${v}`);
const HELP = `Agent Token Tracker ${version}: your own dashboard of Claude Code and Codex usage, stored on this computer

Run it like this:  ${RUN} [command]

Commands:
  (nothing)               set up, update or repair it, then open the dashboard
  open                    open the dashboard
  status                  what is running, how much is stored, whether there is an update
  summary [file]          one page with your Codex use per month, model, project and day, to send to someone
                          (no chats, emails or keys; --no-projects leaves the project names out)
  backup [file]           save everything to one file
  restore <file>          replace everything with a backup, then add what is newer from this computer's logs
                          (--pc NAME: the name this computer has in the backup)
  stop | start            until the next login, or now
  uninstall               put Claude Code back as it was; your data stays unless you add --delete-data

Several computers, one dashboard:
  share [address]         on the main one: let the others send to it, over Tailscale unless you give an https address
                          (--off ends that, with a new key)
  join <address>          on each other one: send to the main one (asks for the key)

Setup options: --yes (no questions), --port N (also later, to move it), --pc NAME, --no-tray, --no-statusline, --no-open,
  --keep-logs (keep Claude Code's own logs longer than its default 30 days),
  --no-auto-update (stay on this version until you run this again; --auto-update turns updates on again)
`;

const SETTINGS = join(SERVER_DIR, "settings.json"), PLUGIN_CONFIG = join(DATA_DIR, "config.json"), DB = join(SERVER_DIR, "db");
const BACKUPS = join(SERVER_DIR, "backups"), COPY = `${DB}-before-repair`;
const TRACKER = join(DATA_DIR, "marketplace", "plugin", "scripts", "tracker.py");
const JOINED = join(DATA_DIR, "joined.json"); // on a computer without its own dashboard: what uninstall puts back
const CLAUDE_SETTINGS = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json");
const LOG_DAYS = 3650;

class Stop extends Error {}
/** The dashboard itself failed: it does not start, or cannot save. `why` is the message without the advice, for a command that has another way. */
class Failed extends Stop { constructor(why, advice) { super(`${why}\n${advice}`); this.why = why; } }
const read = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
/** The file a link points to, also when it is not there yet: a settings.json kept with someone's dotfiles has to stay linked. */
function linked(p) {
  for (let i = 0; i < 40 && lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink(); i++) {
    const to = readlinkSync(p);
    p = isAbsolute(to) ? to : `${dirname(p)}/${to}`;
  }
  return p;
}
/** Without a mode the file keeps the one it has: ~/.claude/settings.json may hold keys. */
function write(p, data, mode) {
  p = linked(p);
  mkdirSync(dirname(p), { recursive: true });
  if (!mode && existsSync(p)) mode = statSync(p).mode & 0o777;
  try {
    writeFileSync(p + ".tmp", JSON.stringify(data, null, 2) + "\n", { mode });
    if (mode && process.platform !== "win32") chmodSync(p + ".tmp", mode);
    renameSync(p + ".tmp", p);
  } catch (e) {
    try { rmSync(p + ".tmp", { force: true }); } catch { /* not a file of ours */ }
    throw e;
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const url = (s) => `http://127.0.0.1:${s.port}`;
/** Never one that starts with "-": as a value on a command line it would be read as an option. */
function newKey() {
  let key;
  do key = randomBytes(24).toString("base64url"); while (key.startsWith("-"));
  return key;
}
/** This computer's own dashboard, or null; a file without a key is not one. */
const ownSettings = () => { const s = read(SETTINGS); return s?.key ? s : null; };
const settingsOrStop = () => ownSettings() ?? (() => { throw new Stop(`It is not set up on this computer. Run: ${RUN}`); })();

const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries([
  ...["yes", "no-tray", "no-statusline", "no-open", "keep-logs", "off", "delete-data", "no-projects", "auto-update", "no-auto-update", "help", "version"].map((k) => [k, { type: "boolean", default: false }]),
  ...["port", "pc"].map((k) => [k, { type: "string" }]),
]) });

async function ask(question, hidden = false) {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  if (hidden) { rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); }; }
  try { return (await rl.question(question)).trim(); } finally { rl.close(); if (hidden) console.log(); }
}
const yes = async (question) => /^y(es)?$/i.test(await ask(`${question} [y/N] `));

function findPython() {
  // On a Mac without Apple's developer tools, /usr/bin/python3 only opens an install window.
  const noTools = process.platform === "darwin" && spawnSync("xcode-select", ["-p"], { stdio: "ignore" }).status !== 0;
  // The hooks and the login entry keep this path, so not the one of a project's virtual environment, which goes with the project.
  const venv = process.env.VIRTUAL_ENV, rest = Object.entries(process.env).filter(([k]) => !/^(path|virtual_env)$/i.test(k)); // Windows writes it Path
  const outside = venv && { ...Object.fromEntries(rest), PATH: (process.env.PATH ?? "").split(delimiter).filter((d) => !d.startsWith(venv)).join(delimiter) };
  for (const e of outside ? [outside, process.env] : [process.env]) for (const [cmd, ...pre] of [["python3"], ["python"], ["py", "-3"]]) {
    if (noTools && spawnSync("which", [cmd], { encoding: "utf8", env: e }).stdout?.trim() === `/usr/bin/${cmd}`) continue;
    const r = spawnSync(cmd, [...pre, "-c", "import sys; print(sys.executable); sys.exit(sys.version_info < (3, 8))"], { encoding: "utf8", windowsHide: true, env: e });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split(/\r?\n/).pop();
  }
  throw new Stop(`Python 3.8 or newer is needed and was not found. Install it from https://www.python.org/downloads/${process.platform === "win32" ? ' (tick "Add python.exe to PATH")' : ""}, then run this again.`);
}

const has = (cmd) => spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" }).status === 0;
/** One of the two is enough. Logs that are still here count too: someone who stopped using a tool can still see what it used. */
function needAgent() {
  const claude = has("claude"), logs = existsSync(join(dirname(CLAUDE_SETTINGS), "projects"));
  if (!claude && !logs && !has("codex") && !existsSync(process.env.CODEX_HOME || join(homedir(), ".codex"))) throw new Stop("Neither Claude Code nor Codex was found on this computer. Use one of them here once, then run this again.");
  if (!claude && opt["no-tray"]) throw new Stop("On this computer the tray icon is what sends the usage. Run this again without --no-tray.");
}

/** Runs the plugin's own installer; the key goes through the environment, never the command line. */
function installer(python, args, env = {}) {
  const e = { ...process.env, ...env };
  delete e.CTT_ENDPOINT;
  if (spawnSync(python, [join(PKG, "install.py"), ...args], { stdio: "inherit", env: e }).status !== 0) throw new Stop("The part that reads your usage was not installed; see the message above.");
}
const pluginArgs = () => [...(opt.pc ? ["--pc", opt.pc] : []), ...(opt["no-tray"] ? ["--no-tray"] : []), ...(opt["no-statusline"] ? ["--no-statusline"] : [])];

const portFree = (port) => new Promise((r) => { const s = createServer(); s.once("error", () => r(false)); s.listen(port, "127.0.0.1", () => s.close(() => r(true))); });
/** Asks for a second: a server that just ended may let go of its port a moment later. */
async function portTaken(port) {
  for (let i = 0; i < 4; i++) { if (await portFree(port)) return false; await wait(250); }
  return true;
}

const REPAIR = `Nothing was deleted. To repair the app, run: ${RUN}
If that was just done, the database may be damaged. Load a backup into a new one: ${RUN} restore <file>
The automatic backups are in ${BACKUPS}. Without any, rename the folder ${DB} and run ${RUN}: it begins with an empty one and imports what Claude Code and Codex still have on this computer.`;

const portOption = () => {
  if (opt.port === undefined) return undefined;
  const port = Number(opt.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Stop("--port must be a number from 1024 to 65535");
  return port;
};

async function stopServer() {
  const alive = () => call("ping").catch(() => ({})); // {}: it is there, but too busy to answer
  if (!(await alive())) return false;
  await call("stop", {}, { timeout: 60_000 }).catch(() => {}); // whether it worked shows below
  for (const end = Date.now() + 10_000; Date.now() < end; await wait(100)) if (!(await alive())) return true;
  throw new Stop("The dashboard does not answer and could not be stopped. Restart this computer, then run this again.");
}
async function startServer(python) {
  const { port, databaseUrl } = settingsOrStop(), log = join(SERVER_DIR, "server.log");
  if (!existsSync(join(SERVER_DIR, "app", "server.mjs"))) throw new Stop(`The app is not installed here. Run: ${RUN}`);
  const now = await call("ping").catch(() => ({}));
  if (now?.ready && existsSync(loginEntry)) { keepCopy(); return now; } // a new start would end what brings this one back after a crash
  if (!now && (await portTaken(port))) {
    let free = port;
    do free = free < 65535 ? free + 1 : 1024; while (!(await portFree(free)));
    throw new Stop(`Another program uses port ${port}, so the dashboard cannot start. Give it another one: ${RUN} --port ${free}`);
  }
  if (existsSync(log) && statSync(log).size > 1_000_000) renameSync(log, log + ".old");
  startService(python);
  let up = false, ends = 0;
  for (const end = Date.now() + 120_000; Date.now() < end && ends < 2; await wait(25)) { // one that crashes may be there for 50 ms only
    const p = await call("ping").catch(() => ({}));
    if (p?.ready) { keepCopy(); return p; }
    if (up && !p) ends++; // it came up and ended; after the second time it will not get further
    up = !!p;
  }
  throw new Failed(`The dashboard did not start. The reason is at the end of ${log}`, databaseUrl ? `Check that the database in ${SETTINGS} can be reached.` : REPAIR);
}

const stamp = () => new Date().toISOString().slice(0, 19).replaceAll(":", "-");
const newBackup = (name = "backup") => join(BACKUPS, `${name}-${stamp()}.jsonl.gz`);
async function takeBackup(file) {
  const r = await call("backup", { file }, { timeout: 0 }).catch((e) => ({ problem: e.message }));
  if (r?.file) return r;
  const why = `The backup could not be saved to ${file}: ${r?.problem ?? "the dashboard stopped in the meantime"}`;
  if (/^E[A-Z]+:/.test(r?.problem)) throw new Stop(`${why}\nYour data was not changed. Free some disk space or choose another place, then run this again.`);
  throw /still starting/.test(r?.problem) ? new Stop(why) : new Failed(why, REPAIR);
}
/** Saves what the dashboard has, starting it when needed. Null when it cannot do that any more. */
async function tryBackup(python, name) {
  try {
    if (!(await call("ping").catch(() => null))?.ready) {
      console.log("Starting the dashboard first, which can take up to 2 minutes...");
      await startServer(python);
    }
    return (await takeBackup(newBackup(name))).file;
  } catch (e) {
    if (!(e instanceof Failed)) throw e;
    console.log(e.why);
    return null;
  }
}

/** Runs fn while no server can open the database: this process holds the channel, so a server the login entry starts ends at once. */
async function withoutServer(fn) {
  for (let i = 0; i < 20; i++) {
    await stopServer();
    const channel = await listen(() => ({ command: true }));
    if (!channel) continue;
    try { return fn(); } finally { await new Promise((done) => channel.close(done)); }
  }
  throw new Stop("Another program keeps starting the dashboard. Restart this computer, then run this again.");
}
/** In place of a backup: the database folder as it is. */
function copyDb() {
  if (existsSync(COPY)) {
    if (Date.now() - statSync(COPY).mtimeMs < 24 * 3_600_000) return; // from a try just before this one, which did not help
    renameSync(COPY, `${COPY}-${stamp()}`);
  }
  const part = COPY + ".part";
  try {
    rmSync(part, { recursive: true, force: true });
    cpSync(DB, part, { recursive: true });
    renameSync(part, COPY);
  } catch (e) {
    rmSync(part, { recursive: true, force: true });
    throw new Stop(`The database could not be copied to ${COPY}: ${e.message}\nYour data was not changed. Free some disk space, then run this again.`);
  }
}
function keepCopy() {
  if (!existsSync(COPY)) return;
  let to = `${COPY}-${stamp()}`;
  try { renameSync(COPY, to); } catch { to = COPY; } // not worth stopping for
  console.log(`The dashboard runs again. The database as it was before the repair is kept in ${to}; delete that folder once the dashboard shows all you expect.`);
}

/** Copies the app out of npx's temporary folder, beside the one that runs. On a full disk that one goes on, and nothing of the copy stays. */
function copyApp() {
  const next = join(SERVER_DIR, "app.new");
  rmSync(next, { recursive: true, force: true });
  try {
    cpSync(join(PKG, "app"), next, { recursive: true });
    for (const rel of [...read(join(next, "modules.json"))].reverse()) renameSync(join(next, rel, "_modules"), join(next, rel, "node_modules"));
  } catch (e) { rmSync(next, { recursive: true, force: true }); throw e; }
}
const APP = join(SERVER_DIR, "app"), OLD_APP = `${APP}.old`;
/** The old one stays beside it until setup has seen the new one run. */
function placeApp() {
  rmSync(OLD_APP, { recursive: true, force: true });
  if (existsSync(APP)) renameSync(APP, OLD_APP);
  renameSync(`${APP}.new`, APP);
}

function openBrowser(target) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [target]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", target]] : ["xdg-open", [target]];
  if (spawnSync(cmd, args, { stdio: "ignore" }).status !== 0) console.log(`Open ${target}`);
}

const claudeSettings = () => (existsSync(CLAUDE_SETTINGS) ? read(CLAUDE_SETTINGS) : {}); // null: it is there and cannot be read
/** Claude Code deletes its logs after 30 days; what was not sent by then is lost. Changed only when the person says so. */
async function wantsLogs(s) {
  const claude = claudeSettings();
  if (!claude || s.logDays !== undefined || (claude.cleanupPeriodDays ?? 30) >= 365) return false;
  return opt["keep-logs"] || (!opt.yes && has("claude") && (await yes("Claude Code deletes its own logs after 30 days. Keep them, so usage is not lost if this tracker is off for long?")));
}
function keepLogs(s) {
  const claude = claudeSettings();
  if (!claude) return;
  const save = () => (s.key ? write(SETTINGS, s, 0o600) : write(JOINED, s));
  s.logDays = claude.cleanupPeriodDays ?? null; // what uninstall puts back
  save();
  try { write(CLAUDE_SETTINGS, { ...claude, cleanupPeriodDays: LOG_DAYS }); } catch (e) { // for example a link into a read-only store
    delete s.logDays;
    save();
    console.log(`Claude Code still deletes its logs after ${claude.cleanupPeriodDays ?? 30} days: could not write ${CLAUDE_SETTINGS} (${e.message}). Nothing was changed. To keep them, set "cleanupPeriodDays": ${LOG_DAYS} there yourself.`);
  }
}

/** Removes what the installer leaves behind: our retention setting, and the empty plugin lists that were not there before. */
function restoreClaudeSettings(s) {
  const claude = read(CLAUDE_SETTINGS);
  if (!claude) return;
  const before = JSON.stringify(claude), days = claude.cleanupPeriodDays === LOG_DAYS ? s?.logDays : undefined;
  if (days === null) delete claude.cleanupPeriodDays;
  else if (days !== undefined) claude.cleanupPeriodDays = days;
  for (const k of s?.absent ?? []) if (claude[k] && !Object.keys(claude[k]).length) delete claude[k];
  if (JSON.stringify(claude) === before) return;
  try { write(CLAUDE_SETTINGS, claude); } catch (e) {
    console.log(`Could not update ${CLAUDE_SETTINGS} (${e.message}).${days === undefined ? "" : ` Set its cleanupPeriodDays back yourself; before it was ${days ?? "not there"}.`}`);
  }
}
const absentLists = () => ["enabledPlugins", "extraKnownMarketplaces"].filter((k) => !(k in (read(CLAUDE_SETTINGS) ?? {})));

/** `auto`: nobody is there. `undo` gets what a way back needs. */
async function setup({ auto = false, undo = {} } = {}) {
  const python = findPython();
  needAgent();
  let s = ownSettings();
  const cfg = read(PLUGIN_CONFIG), used = cfg?.key && cfg.endpoint; // an uninstalled plugin has no key
  if (used && !(s && used === url(s))) {
    console.log(`This computer sends its usage to ${used}. After this it goes to your own dashboard on this computer instead; nothing is deleted there.`);
    if (!opt.yes && !(await yes("Continue?"))) throw new Stop("Nothing was changed. (Add --yes to skip the question.)");
  }
  const target = read(join(PKG, "app", "version.json"));
  const pg = !s?.databaseUrl && existsSync(join(DB, "PG_VERSION")) ? readFileSync(join(DB, "PG_VERSION"), "utf8").trim() : null;
  const installed = existsSync(join(SERVER_DIR, "app", "server.mjs")), had = installed ? read(join(SERVER_DIR, "app", "version.json")) : null;
  // Only the version that is here can save this data for the new one, and without settings.json it cannot either.
  if (pg && pg !== target.postgres && !(s && pg === had?.postgres)) throw new Stop(`The data here is from PostgreSQL ${pg}, which this version cannot open. Set up the version you had before${pg === had?.postgres ? ` (${versionRun(had.version)})` : ""}, then update from it.`);
  let convert = null, port = portOption();
  if (s) {
    const running = await call("ping").catch(() => ({}));
    if (port && port !== s.port) {
      if (!(await portFree(port))) throw new Stop(`Port ${port} is in use, so nothing was changed. Choose another one.`);
      if (!running) write(SETTINGS, { ...s, port }, 0o600); // now, as the old port may be why it does not run
    }
    if (pg && installed && (running?.version !== version || pg !== target.postgres)) {
      console.log("Saving a backup before the update...");
      const file = await tryBackup(python, auto ? AUTO_BACKUP : "before-update");
      if (pg !== target.postgres) {
        if (!file) throw new Stop(`Your data is from PostgreSQL ${pg}. Only the version you have can save it for this one, which needs ${target.postgres}. Your data was not changed.\nRepair that version first: ${versionRun(had.version)}\nThen update again.`);
        convert = { file, pg };
      } else if (!file) {
        if (auto) throw new Stop("Not updated: no backup could be made first.");
        console.log("So the database folder is copied as it is...");
        await withoutServer(copyDb);
      }
    }
    copyApp();
    await stopServer();
    s.port = port ?? s.port;
    s.absent ??= absentLists();
    if (!auto) updates(s, python);
    write(SETTINGS, s, 0o600);
  } else {
    await stopServer(); // one that still runs lost its settings.json, and has the port
    port ??= 47654;
    while (!(await portFree(port))) { if (opt.port) throw new Stop(`Port ${port} is in use. Choose another one.`); port++; }
    const owner = userInfo().username.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "owner";
    mkdirSync(SERVER_DIR, { recursive: true, mode: 0o700 }); // not readable by this computer's other users
    s = { absent: absentLists(), ...read(JOINED), port, owner, key: newKey() };
    updates(s, python);
    write(SETTINGS, s, 0o600);
    copyApp();
  }
  console.log("Setting up the dashboard...");
  placeApp();
  const lost = !s.databaseUrl && !existsSync(DB) && cfg?.endpoint === url(s); // a new database, which the plugin takes for the old one
  const old = convert && `${DB}-postgres${convert.pg}-${stamp()}`;
  if (convert) { renameSync(DB, old); undo.db = old; }
  await startServer(python);
  if (convert) await load(convert.file, `All of it is still in ${old} and in the backup. To try again: ${RUN} restore "${convert.file}"`);
  rmSync(OLD_APP, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  if (await wantsLogs(s)) keepLogs(s);
  // Moving to another address turns chat upload off; here it stays on this computer, so it stays as it was.
  installer(python, ["--endpoint", url(s), "--no-auto-update", ...(cfg?.share_chats === true ? ["--share-chats"] : []), ...(auto ? ["--tray-background"] : []), ...pluginArgs()], { CTT_KEY: s.key });
  console.log(`\nYour dashboard: ${url(s)}\nIt starts by itself when you log in${s.auto ? " and keeps itself up to date." : `. To update it later, run: ${FILE ? "the same with the newer file" : `${RUN}@latest`}`}`);
  if (s.shared && (opt.port || cfg?.endpoint !== url(s))) console.log(`\nWhat carries ${s.shared} to this dashboard has to point to port ${s.port}, for example Tailscale:\n\n  ${tailscale(s)}`);
  if (convert || lost || s.resend) sendAgain(python);
  await showFound(url(s), s.key);
  if (!opt["no-open"]) await open(s);
}

/** Whether it updates itself, and what that needs later, when no terminal is open. */
function updates(s, python) {
  s.auto = FROM_NPM && !opt["no-auto-update"] && (opt["auto-update"] || s.auto !== false);
  if (!FROM_NPM) delete s.auto; // not a choice of the person: the next one from npm may
  Object.assign(s, { path: usualPath(), python });
}

const AUTO_BACKUP = "before-auto-update";
/** Run by the dashboard, through npx, in the new version. What was there comes back when the new one does not start. */
async function autoUpdate() {
  const s = ownSettings(), cfg = read(PLUGIN_CONFIG), had = read(join(APP, "version.json"))?.version;
  if (!s?.auto || !FROM_NPM) throw new Stop("This dashboard does not update itself.");
  if (!newer(version, had) && updateState().pending !== version) throw new Stop(`It already has version ${had}.`);
  if (!(await call("ping").catch(() => null))?.ready || !cfg?.key || cfg.endpoint !== url(s)) throw new Stop("Not updated: this computer does not use its own dashboard now.");
  const undo = {};
  opt.yes = opt["no-open"] = true;
  rmSync(OLD_APP, { recursive: true, force: true });
  noteUpdate({ pending: version });
  try {
    await setup({ auto: true, undo });
  } catch (e) {
    if (!existsSync(OLD_APP)) { noteUpdate({ began: undefined, error: e.message }); throw e; } // nothing was replaced yet, or the new one runs
    console.log(`${e.message}\nPutting version ${had} back...`);
    pauseService();
    await withoutServer(() => {
      if (undo.db) { if (existsSync(DB)) renameSync(DB, `${DB}-failed-${stamp()}`); renameSync(undo.db, DB); }
      rmSync(APP, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
      renameSync(OLD_APP, APP);
    });
    noteUpdate({ began: undefined, pending: undefined, failed: version, error: `version ${version} did not start here, so ${had} was put back` });
    await startServer(findPython());
    throw new Stop(`Version ${had} runs again.`);
  }
  noteUpdate({ began: undefined, pending: undefined, error: undefined, ...(had === version ? {} : { updated: { from: had, to: version, at: Date.now() } }) });
  // The newest three are enough; the ones a person asked for are never touched.
  for (const f of readdirSync(BACKUPS).filter((n) => n.startsWith(`${AUTO_BACKUP}-`)).sort().slice(0, -3)) rmSync(join(BACKUPS, f), { force: true });
}

async function open(s = settingsOrStop()) {
  let path = "/";
  if (s.shared) {
    const r = await fetch(`${url(s)}/api/open-link`, { method: "POST", headers: { authorization: `Bearer ${s.key}` } }).catch(() => null);
    if (!r?.ok) throw new Stop(`The dashboard is not running. Run: ${RUN} start`);
    path = (await r.json()).path;
  }
  openBrowser(url(s) + path);
}

function address(text) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(text ?? "") ? text : `https://${text}`); } catch { /* below */ }
  if (!text || !u?.hostname) throw new Stop("Give the main computer's address, like https://my-pc.tail1234.ts.net");
  if (u.protocol === "http:" && !["127.0.0.1", "localhost"].includes(u.hostname)) throw new Stop("Use an https address: over http anyone on the network could read your key.");
  return u.origin;
}

const httpsPort = (shared) => (shared && new URL(shared).port) || 443;
const tailscale = (s) => `tailscale serve --bg --https=${httpsPort(s.shared)} http://127.0.0.1:${s.port}`;

/** Runs Tailscale's own command; null when it is not installed. */
function tailscaleRun(...args) {
  const cmd = has("tailscale") ? "tailscale" : ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "C:\\Program Files\\Tailscale\\tailscale.exe"].find((p) => existsSync(p));
  if (!cmd) return null;
  const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return { ok: r.status === 0, out: r.stdout ?? "", all: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}
/** This computer's own address in Tailscale, on the dashboard's port, so that nothing else that is served there changes. */
function tailscaleAddress(s) {
  const r = tailscaleRun("status", "--json");
  if (!r) throw new Stop("Tailscale was not found. Install it from https://tailscale.com/download on each computer, sign in to the same account, then run this again.");
  let me; try { me = JSON.parse(r.out); } catch { /* below */ }
  const name = me?.BackendState === "Running" && me.Self?.DNSName?.replace(/\.$/, "");
  if (!name) throw new Stop("Tailscale is not connected. Open it, sign in, then run this again.");
  return `https://${name}:${s.port}`;
}
/** An address that share made itself: this dashboard's port on Tailscale. */
const ours = (s, shared) => !!shared && new URL(shared).hostname.endsWith(".ts.net") && httpsPort(shared) === String(s.port);
async function reaches(address_, key, tries) {
  for (let i = 0; i < tries; i++) { // the first call waits for the certificate
    if (i) await wait(3000);
    if ((await fetch(`${address_}/api/whoami`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) }).catch(() => null))?.ok) return true;
  }
  return false;
}

async function share(to) {
  const s = settingsOrStop(), old = s.shared, python = findPython();
  // Closed before the key is no longer asked for, and opened only once it is.
  const closed = opt.off && ours(s, old) && tailscaleRun("serve", `--https=${httpsPort(old)}`, "off")?.ok;
  if (opt.off) {
    delete s.shared;
    if (!s.databaseUrl) s.key = newKey(); // the server ends every other one when it starts
  } else s.shared = to ? address(to) : tailscaleAddress(s);
  write(SETTINGS, s, 0o600);
  const cfg = read(PLUGIN_CONFIG);
  if (opt.off && cfg?.key && cfg.endpoint === url(s)) write(PLUGIN_CONFIG, { ...cfg, key: s.key }, 0o600);
  await stopServer();
  await startServer(python);
  if (opt.off) return console.log(`Sharing is off: the dashboard needs no sign-in on this computer again.
${s.databaseUrl
    ? "The key stays the same, because this dashboard uses a database of your own: computers that joined can use it as long as they reach this one."
    : "It has a new key and the old one no longer works. Computers that joined keep their usage until you share again and run join there with the new key."}
${closed ? `Tailscale no longer carries ${old} to this computer.` : `If Tailscale still carries ${old ?? "an address"} to this computer, end that too:

  tailscale serve --https=${httpsPort(old)} off`}`);
  if (!to) {
    const r = tailscaleRun("serve", "--bg", `--https=${s.port}`, `http://127.0.0.1:${s.port}`);
    if (!r?.ok) throw new Stop(`Tailscale could not open the way to this computer:\n${r?.all}\nIf it shows a link, open it and turn on HTTPS there, then run this again. Until then no other computer can reach this one.`);
  }
  const carried = to ? `The dashboard still only listens on this computer, so something has to carry ${s.shared} to it, for example Tailscale:

  ${tailscale(s)}` : (await reaches(s.shared, s.key, 10)) ? `Your devices on Tailscale can open ${s.shared}` : `Tailscale is set, but ${s.shared} does not answer yet. Try that address in a minute.`;
  console.log(`Sharing is on. ${carried}

On each other computer run this, and paste the key when it asks:

  ${FILE ? `Mac:                      ${fromFile(`$HOME/Downloads/${basename(FILE)}`)} join ${s.shared}
  Windows, Command Prompt:  ${fromFile(`%USERPROFILE%\\Downloads\\${basename(FILE)}`)} join ${s.shared}

The same file has to be in the Downloads folder there.` : `${RUN} join ${s.shared}`}

Key (keep it private, it opens your dashboard): ${s.key}`);
}

async function join_(to) {
  const endpoint = address(to), python = findPython(), s = ownSettings();
  needAgent();
  console.log(`This sends the whole usage history of this computer to ${endpoint}: token counts, models, tools, project names, git branches, the GitHub issues that first prompts name, times, the programs that use the most power here, and the email, name and plan of its Claude and ChatGPT accounts. Chats are not sent unless you turn on "Upload chats" for it.`);
  const key = process.env.CTT_KEY || (await ask("Key from the main computer: ", true));
  const shown = `when you run this there: ${RUN} share ${endpoint}`;
  if (!key) throw new Stop(`No key given. The main computer shows it ${shown}`);
  const r = await fetch(`${endpoint}/api/whoami`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!r) throw new Stop(`${endpoint} does not answer. Is the main computer on, and are both on the same Tailscale network?`);
  if (!r.ok) throw new Stop(`The main computer did not accept that key. It shows the right one ${shown}`);
  if (key === s?.key && [url(s), s.shared].includes(endpoint)) throw new Stop("That is this computer's own dashboard. Run join on the other computers.");
  if (s && !opt.yes && !(await yes("This computer has its own dashboard. Stop it and send to the main one instead? What it has stored stays here as well."))) throw new Stop("Nothing was changed.");
  const joined = read(JOINED), old = read(PLUGIN_CONFIG), next = s ?? joined ?? { absent: absentLists() }, logs = await wantsLogs(next);
  if (!s) write(JOINED, next);
  try { installer(python, ["--endpoint", endpoint, "--no-backfill", ...pluginArgs()], { CTT_KEY: key }); } catch (e) {
    const cfg = read(PLUGIN_CONFIG);
    if (cfg?.key === key && cfg.endpoint === endpoint) throw new Stop(`This computer sends its usage to ${endpoint} now, but the rest did not finish; see the message above. Run the same command again.`);
    if (!s && !joined) rmSync(JOINED, { force: true });
    throw new Stop(`${e.message}\nThis computer did not join: it ${old?.key && old.endpoint ? `still sends its usage to ${old.endpoint}` : "sends its usage nowhere, as before"}${s ? ", and its own dashboard is as it was" : ""}.`);
  }
  if (s) { // not before the move: when that fails, this computer still needs its dashboard
    await stopServer();
    removeService();
  }
  if (logs) keepLogs(next);
  console.log("Uploading existing history (the first run can take a few minutes)...");
  spawnSync(python, [TRACKER, "sync", "--all"], { stdio: "inherit", windowsHide: true });
  await showFound(endpoint, key);
  console.log(`\nThis computer now sends its usage to ${endpoint}. While that one is off, usage waits here and is sent later.`);
}

async function status() {
  const s = ownSettings(), cfg = read(PLUGIN_CONFIG);
  const p = s ? await call("ping").catch((e) => ({ problem: e.message })) : null;
  const size = p?.ready ? (await call("size", {}, { timeout: 30_000 }).catch(() => ({}))).mb : null;
  const latest = FILE ? null : await latestVersion().catch(() => null);
  const installed = read(join(SERVER_DIR, "app", "version.json"))?.version;
  const line = (k, v) => console.log(`${k.padEnd(16)}${v}`);
  if (s) {
    line("Dashboard", p?.ready ? `running at ${url(s)} (${p.memoryMB} MB of memory)` : p ? `starting, or stuck: see ${join(SERVER_DIR, "server.log")}` : `stopped (${RUN} start)`);
    if (size != null) line("Stored", `${size} MB in ${SERVER_DIR}`);
    line("Start at login", existsSync(loginEntry) ? "on" : "off");
    line("Other computers", s.shared ? `can send to ${s.shared}` : "none");
  }
  line("Sending to", (cfg?.key && cfg.endpoint) || "nothing: this computer is not set up");
  const last = read(join(DATA_DIR, "uploaded.json"))?.at;
  line("Last upload", last ? new Date(last * 1000).toLocaleString() : "never");
  const waiting = read(join(DATA_DIR, "codex.json"))?.waiting;
  if (waiting) line("Codex logs", `${waiting} compressed ones not read yet; the tray icon reads them within a few minutes`);
  if (s) {
    const u = updateState();
    line("Updates", s.auto ? `by itself${u.checked ? `, last looked ${new Date(u.checked).toLocaleString()}` : ""}${u.error ? `; ${u.error}` : ""}` : "off");
  }
  line("Version", `${installed ?? version}${latest && installed && newer(latest, installed) ? `; ${latest} is out: ${RUN}@latest` : ""}`);
}

const builtIn = (s) => { if (s.databaseUrl) throw new Stop("This dashboard uses a database of your own: save and restore it with that database's tools."); return s; };

/** Written to a file that the person can read before it goes anywhere: nothing is sent. */
async function summaryCommand(file) {
  if (!ownSettings() && read(JOINED)) throw new Stop("This computer sends its usage to the main one. Run this there.");
  const s = settingsOrStop(), downloads = join(homedir(), "Downloads");
  const q = new URLSearchParams({ projects: opt["no-projects"] ? "0" : "1", tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
  const r = await fetch(`${url(s)}/api/summary?${q}`, { headers: { authorization: `Bearer ${s.key}` }, signal: AbortSignal.timeout(120_000) }).catch(() => null);
  if (!r) throw new Stop(`The dashboard is not running. Run: ${RUN} start`);
  if (!r.ok) throw new Stop(`The dashboard could not make the summary (error ${r.status}). Update it first: run ${RUN}`);
  const to = resolve(file ?? join(existsSync(downloads) ? downloads : homedir(), "codex-usage-summary.html"));
  writeFileSync(to, await r.text());
  console.log(`Saved ${to}\nNothing was sent. Open it in a browser and read it before you give it to anyone.${opt["no-projects"] ? "" : " To leave out the project names, run this again with --no-projects."}`);
}

async function backupCommand(file) {
  builtIn(settingsOrStop());
  if (!(await call("ping"))) throw new Stop(`The dashboard is stopped. Run: ${RUN} start`);
  const r = await takeBackup(file ? resolve(file) : newBackup());
  console.log(`Saved ${r.rows} rows to ${r.file} (${(statSync(r.file).size / 1048576).toFixed(1)} MB). It holds your usage history: keep it private.`);
}

/** Loads a backup into the running dashboard; `kept` says where everything is when that fails. */
async function load(file, kept) {
  const r = await call("restore", { file }, { timeout: 0 }).catch((e) => ({ problem: e.message }));
  if (r?.owner) return r;
  throw new Stop(`The backup could not be loaded: ${r?.problem ?? "the dashboard stopped in the meantime"}\n${kept}`);
}

/** The database that cannot be saved goes aside, whole, and an empty one takes its place. Returns where the old one is. */
async function newDatabase(python) {
  const aside = `${DB}-broken-${stamp()}`;
  await withoutServer(() => { if (existsSync(DB)) renameSync(DB, aside); });
  try { await startServer(python); } catch (e) {
    await withoutServer(() => { rmSync(DB, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); if (existsSync(aside)) renameSync(aside, DB); });
    throw e instanceof Failed ? new Stop(`${e.why}\nIt does not start with a new database either, so the app itself is damaged. Your database is back where it was. Repair the app first: ${RUN}`) : e;
  }
  return aside;
}

/** The plugin remembers what it sent and does not send it twice, so a database that lacks some of it has to be filled by hand. */
function sendAgain(python) {
  console.log("Sending this computer's usage again, which can take a few minutes...");
  const args = [TRACKER, "sync", "--all", "--force"], end = Date.now() + 120_000;
  for (;;) {
    const r = spawnSync(python, args, { encoding: "utf8", windowsHide: true }), busy = r.stdout?.includes('"skipped": true'); // another upload is running
    if (r.status === 0 && !busy) {
      const { resend, ...s } = settingsOrStop();
      if (resend) write(SETTINGS, s, 0o600);
      return;
    }
    if (!busy || Date.now() > end) return console.log(`That did not work${busy ? ": another upload is still running" : `: ${(r.stderr || r.stdout || String(r.error ?? "")).trim()}`}\nRun this later: ${python.includes(" ") ? `"${python}"` : python} "${TRACKER}" sync --all --force`); // PowerShell takes a quoted program for text
  }
}

/** The name this computer has in the backup, or its own. Under a second name the logs on it would be counted twice. */
async function nameIn(pcs, own) {
  if (opt.pc && !pcs.includes(opt.pc)) throw new Stop(`The backup has no computer called ${opt.pc}. It has: ${pcs.join(", ") || "none"}\nNothing was changed.`);
  if (opt.pc || opt.yes || !pcs.length || pcs.includes(own)) return opt.pc ?? own;
  console.log(`The backup has usage from: ${pcs.join(", ")}. This computer is called ${own}.`);
  for (;;) {
    const name = await ask("If it is one of those under a new name, or has the Claude Code logs of one, type that name: nothing is counted twice then. If not, press Enter: ");
    if (!name || pcs.includes(name)) return name || own;
    console.log(`The backup has no computer called ${name}.`);
  }
}

async function restoreCommand(file) {
  const s = builtIn(settingsOrStop()), python = findPython(), cfg = read(PLUGIN_CONFIG);
  if (!file || !existsSync(file)) throw new Stop(`Give the backup file: ${RUN} restore <file>`);
  const { pcs } = await inspect(resolve(file)).catch((e) => { throw new Stop(`This backup cannot be loaded: ${e.message}\nNothing was changed.`); });
  const sends = cfg?.key && cfg.endpoint === url(s), own = cfg?.pc_name || hostname(), name = sends ? await nameIn(pcs, own) : own;
  if (!opt.yes && !(await yes("This replaces everything in the dashboard with the backup (what is there now is saved first). Continue?"))) throw new Stop("Nothing was changed.");
  // Before the restore: an upload that waits for it is stored right after it, and has to go under the right name.
  const nameIt = (pc) => name === own || spawnSync(python, [TRACKER, "configure", `--pc=${pc}`], { stdio: ["ignore", "ignore", "inherit"], windowsHide: true }).status === 0;
  if (!nameIt(name)) throw new Stop(`This computer could not be named ${name}; see the message above. Nothing was changed.`);
  let kept, r;
  try {
    kept = await tryBackup(python, "before-restore");
    if (!kept) {
      if (!opt.yes && !(await yes("So its database folder is kept under another name, and the backup goes into a new database. Continue?"))) throw new Stop("Nothing was changed.");
      kept = await newDatabase(python);
    }
    if (sends) write(SETTINGS, { ...s, resend: true }, 0o600); // the dashboard goes on when this command is cut off, and then setup has to send it
    r = await load(resolve(file), `What was there before is in ${kept}`);
  } catch (e) { nameIt(own); throw e; }
  write(SETTINGS, { ...settingsOrStop(), owner: r.owner }, 0o600);
  await stopServer();
  await startServer(python);
  console.log(`Restored ${r.rows} rows. What was there before is in ${kept}`);
  if (sends) {
    sendAgain(python); // what is newer than the backup is still in this computer's logs
    if (opt.yes && !opt.pc && pcs.length && !pcs.includes(own)) console.log(`This computer is not in the backup, so its usage goes in as ${own}. If it is ${pcs.join(" or ")} under a new name, some of it counts twice now: run the same restore again with --pc <that name>.`);
  }
  if (s.shared || pcs.some((pc) => pc !== name)) console.log(`
Other computers that send to this one believe that all of theirs has arrived. Run this on each, so that what is newer than the backup comes back (on Windows in PowerShell, with python):

  python3 "$HOME/.claude-token-tracker/marketplace/plugin/scripts/tracker.py" sync --all --force`);
}

function folderMB(dir) {
  let n = 0;
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) n += statSync(join(e.parentPath ?? e.path, e.name)).size;
  return Math.round(n / 1048576);
}

async function uninstall() {
  const s = ownSettings(), joined = read(JOINED);
  if (!existsSync(DATA_DIR)) throw new Stop("It is not set up on this computer.");
  if (opt["delete-data"]) {
    console.log(`This also deletes ${DATA_DIR} (${folderMB(DATA_DIR)} MB): your usage history, its backups and your key. It cannot be undone.`);
    if (!opt.yes && !(await yes("Delete it?"))) throw new Stop("Nothing was changed.");
  }
  const python = findPython();
  await stopServer(); // also one whose settings.json is lost: it would go on, and start again at every login
  removeService();
  installer(python, ["--uninstall"]);
  restoreClaudeSettings(s ?? joined);
  if (opt["delete-data"]) {
    rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    return console.log("Removed, with all its data.");
  }
  for (const n of ["app", "app.old", "update-cache"]) rmSync(join(SERVER_DIR, n), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  if (s) { delete s.logDays; delete s.absent; write(SETTINGS, s, 0o600); }
  rmSync(JOINED, { force: true });
  console.log(`Removed. Your data is still in ${DATA_DIR}; setting it up again brings it back.`);
}

const day = (at) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
/** What the dashboard now has from this computer. An older main computer cannot say it, and then nothing is shown. */
async function showFound(endpoint, key) {
  const pc = read(PLUGIN_CONFIG)?.pc_name ?? hostname();
  const r = await fetch(`${endpoint}/api/found?pc=${encodeURIComponent(pc)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(60_000) }).then((x) => (x.ok ? x.json() : null), () => null);
  if (!r?.found) return;
  console.log(`\nFound on this computer (${pc}), each answer counted once:`);
  const tools = Object.entries(r.found).filter(([, f]) => f?.answers); // a tool that is not used here is not mentioned
  if (!tools.length) console.log("  nothing yet");
  for (const [tool, f] of tools) {
    console.log(`  ${(f.name ?? { claude: "Claude Code", codex: "Codex" }[tool] ?? tool).padEnd(13)}${f.answers.toLocaleString("en-US")} answers in ${f.sessions.toLocaleString("en-US")} sessions, ${(f.tokens / 1e6).toLocaleString("en-US", { maximumFractionDigits: 1 })} million tokens, ${day(f.first)} to ${day(f.last)}`);
  }
}

/** Two commands at once would mix: the plugin gets the key of one, the dashboard that of the other. The lock ends with this process. */
async function alone(name) {
  if (!existsSync(DATA_DIR) && !["setup", "join"].includes(name)) return; // it says itself that nothing is set up
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const lock = await listen(() => ({}), DATA_DIR);
  if (!lock) throw new Stop("Another Agent Token Tracker command is still running. Wait until it is done, then run this again.");
  lock.unref();
}

const commands = {
  setup: () => setup(), "auto-update": autoUpdate, open: () => open(), status, share, join: join_, uninstall, summary: summaryCommand, backup: backupCommand, restore: restoreCommand,
  stop: async () => {
    settingsOrStop();
    const since = lastStart();
    let ran = await stopServer();
    if (pauseService(since)) ran = (await stopServer()) || ran; // one that came up in between
    console.log(ran ? "Stopped until you start it or log in again." : "It was not running.");
  },
  start: async () => { const s = settingsOrStop(); await startServer(findPython()); console.log(`Running at ${url(s)}`); },
};

try {
  const [name = "setup", ...rest] = positionals;
  if (opt.version) console.log(version);
  else if (opt.help || !Object.hasOwn(commands, name)) { console.log(HELP); process.exitCode = opt.help || name === "help" ? 0 : 2; }
  else {
    if (["setup", "auto-update", "share", "join", "restore", "uninstall"].includes(name)) await alone(name);
    await commands[name](...rest);
  }
} catch (e) {
  if (!(e instanceof Stop || e instanceof ServerError || e.syscall)) throw e;
  console.error(e.syscall ? `It stopped halfway: ${e.message}\nCheck that the disk has space left and that ${DATA_DIR} can be written, then run the same command again.` : e.message);
  process.exitCode = 1;
}
