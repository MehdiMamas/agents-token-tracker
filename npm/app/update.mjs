// Finds a newer version on npm and has npx set it up, so that the dashboard stays current by itself.
// Only for a copy that came from npm (settings.auto): for one from a file, that name on npm could be someone else's.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { SERVER_DIR } from "./control.mjs";

const NAME = "agents-token-tracker", STATE = join(SERVER_DIR, "update.json"), CACHE = join(SERVER_DIR, "update-cache");
export const UPDATE_LOG = join(SERVER_DIR, "update.log");
export const REGISTRY = process.env.CTT_REGISTRY || "https://registry.npmjs.org"; // another one only in tests
const EVERY = 6 * 3_600_000, LIMIT = 30 * 60_000;

/** checked, latest; began and pending while one runs or was cut off; failed: the version that did not start here; error; updated: { from, to, at } */
export const updateState = () => { try { return JSON.parse(readFileSync(STATE, "utf8")) ?? {}; } catch { return {}; } };
export function noteUpdate(change) {
  writeFileSync(STATE + ".tmp", JSON.stringify({ ...updateState(), ...change }, null, 2) + "\n");
  renameSync(STATE + ".tmp", STATE);
}

const parts = (v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "")?.slice(1).map(Number);
/** Only finished versions count: never a beta, and never an older one. */
export function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}
export const latestVersion = async () => {
  const r = await fetch(`${REGISTRY}/${NAME}/latest`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`npm answered ${r.status}`);
  return (await r.json()).version;
};

/** The PATH of the person's own terminal: at login there is a much shorter one, without node, python or claude. */
export const usualPath = () => (process.env.PATH ?? "").split(delimiter).filter((d) => d && !/[\\/](_npx|node-gyp-bin)([\\/]|$)|[\\/]node_modules[\\/]\.bin/.test(d)).join(delimiter);

/** npx as the JavaScript file it is, so that no shell is needed to run it. */
function findNpx(path) {
  for (const dir of [dirname(process.execPath), ...path.split(delimiter)]) {
    const beside = join(dir, "node_modules", "npm", "bin", "npx-cli.js"); // Windows
    if (existsSync(beside)) return beside;
    if (process.platform !== "win32") try { const p = realpathSync(join(dir, "npx")); if (p.endsWith("npx-cli.js")) return p; } catch { /* next */ }
  }
  return null;
}

/** Starts the new version's own setup, which outlives this server: it stops it and puts the new one in its place. */
function install(version, { path = "", python }, env) {
  const npx = findNpx(path);
  if (!npx) throw new Error("npx was not found, which comes with Node.js");
  rmSync(CACHE, { recursive: true, force: true });
  let line = [process.execPath, npx, "-y", `--registry=${REGISTRY}/`, "--ignore-scripts", `${NAME}@${version}`, "auto-update"];
  // A detached program has no console on Windows, and each one it starts would open a window. Python's CREATE_NO_WINDOW gives them a hidden one.
  if (process.platform === "win32") {
    const pythonw = join(dirname(python), "pythonw.exe");
    line = [existsSync(pythonw) ? pythonw : python, "-c", "import subprocess, sys; sys.exit(subprocess.call(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=sys.stdout, stderr=sys.stderr, creationflags=0x08000000))", ...line];
  }
  // Its own cache, deleted afterwards: npx keeps every version it ever ran.
  const e = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(path|npm_.*)$/i.test(k)));
  const log = openSync(UPDATE_LOG, "w");
  try {
    const p = spawn(line[0], line.slice(1), { detached: true, windowsHide: true, cwd: SERVER_DIR, stdio: ["ignore", log, log], env: { ...e, PATH: path, npm_config_cache: CACHE, npm_config_update_notifier: "false" } });
    p.on("error", (err) => noteUpdate({ began: undefined, error: err.message }));
    p.unref();
  } finally { closeSync(log); }
}

/** `env`: what this process was started with. Looks every 6 hours by the clock, as a timer stands still while the computer sleeps. */
export function keepUpdated(version, settings, env, log) {
  const tick = async () => {
    const st = updateState(), now = Date.now();
    if (st.began && now - st.began < LIMIT) return;
    if (existsSync(CACHE)) rmSync(CACHE, { recursive: true, force: true, maxRetries: 3 });
    if (st.checked && now >= st.checked && now - st.checked < EVERY) return;
    try {
      const latest = await latestVersion();
      noteUpdate({ checked: now, latest, began: undefined, error: undefined });
      // `pending` again: the last one was cut off after the dashboard and before the part that reads the usage.
      if (latest === st.failed || !(newer(latest, version) || (latest === version && st.pending === latest))) return;
      noteUpdate({ began: now });
      log(`updating to ${latest}`);
      install(latest, settings, env);
    } catch (e) { // no network, most of the time
      noteUpdate({ checked: now, began: undefined, error: e.message });
      log("looking for an update failed:", e.message);
    }
  };
  const run = () => tick().catch((e) => log("update:", e.message));
  setTimeout(run, Number(process.env.CTT_UPDATE_AFTER) || 5 * 60_000).unref();
  setInterval(run, 15 * 60_000).unref();
}
