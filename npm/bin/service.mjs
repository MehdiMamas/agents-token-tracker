// Runs the server in the background and at login, per OS, for this user only (no admin rights).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { SERVER_DIR } from "../app/control.mjs";

const LABEL = "claude-token-tracker.server";
const entry = join(SERVER_DIR, "app", "server.mjs"), logFile = join(SERVER_DIR, "server.log"), runner = join(SERVER_DIR, "run.pyw");
const plist = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const roaming = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
const shortcut = join(roaming, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Agent Token Tracker Server.lnk");
const desktopFile = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart", "claude-token-tracker-server.desktop");
export const loginEntry = { darwin: plist, win32: shortcut }[process.platform] ?? desktopFile;

/** `node` as found on PATH: the resolved path of a Homebrew or nvm install disappears with its next update. */
export function stableNode() {
  const exe = process.platform === "win32" ? "node.exe" : "node";
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, exe);
    try { if (dir && !/[\\/](_npx|fnm_multishells)[\\/]/.test(p) && realpathSync(p) === realpathSync(process.execPath)) return p; } catch { /* next */ }
  }
  return process.execPath;
}

// Without V8's optimizing compiler the database takes about 150 MB of memory instead of 700. The option is V8's, not Node's,
// so each start first checks that this Node still knows it.
const FLAG = "--liftoff-only";

const xml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const plistText = () => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>${xml(`"$0" ${FLAG} -e 0 2>/dev/null && exec "$0" ${FLAG} "$1"; exec "$0" "$1"`)}</string><string>${xml(stableNode())}</string><string>${xml(entry)}</string></array>
<key>EnvironmentVariables</key><dict><key>HOME</key><string>${xml(homedir())}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>30</integer>
<key>WorkingDirectory</key><string>${xml(SERVER_DIR)}</string>
<key>StandardOutPath</key><string>${xml(logFile)}</string>
<key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict></plist>
`;

// Python is needed anyway, and pythonw is the one way to run Node on Windows without a console window.
const runnerText = () => `# Written by Agent Token Tracker: keeps the dashboard server running, without a window.
import os, subprocess, time
NODE, SERVER, LOG = ${[stableNode(), entry, logFile].map((s) => JSON.stringify(s)).join(", ")}
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
written = os.path.getmtime(__file__)
os.environ["CTT_RUN"] = str(os.stat(__file__).st_mtime_ns)  # server.mjs compares it, for a stop that comes before it can answer
while True:
    began = time.time()
    small = subprocess.call([NODE, "${FLAG}", "-e", "0"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=FLAGS) == 0
    with open(LOG, "ab") as log:
        code = subprocess.call([NODE] + (["${FLAG}"] if small else []) + [SERVER], stdin=subprocess.DEVNULL, stdout=log, stderr=log, creationflags=FLAGS)
    if code == 0 or not os.path.exists(SERVER):
        break
    time.sleep(5 if time.time() - began > 60 else 30)
    if not os.path.exists(__file__) or os.path.getmtime(__file__) != written:  # stopped, or started anew
        break
`;

const launchctl = (...args) => { try { execFileSync("launchctl", args, { stdio: "pipe" }); return true; } catch { return false; } };
const domain = () => `gui/${process.getuid()}`;

export function startService(python) {
  mkdirSync(dirname(loginEntry), { recursive: true });
  if (process.platform === "darwin") {
    writeFileSync(plist, plistText());
    launchctl("bootout", `${domain()}/${LABEL}`);
    for (let i = 0; i < 20; i++) { // bootout finishes a moment after it returns
      if (launchctl("bootstrap", domain(), plist)) return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
    // No desktop session (ssh only): run it now, launchd takes over at the next login.
    spawn(stableNode(), [entry], { detached: true, stdio: "ignore", cwd: SERVER_DIR }).unref();
    return;
  }
  writeFileSync(runner, runnerText());
  const pythonw = join(dirname(python), "pythonw.exe");
  const exe = process.platform === "win32" && existsSync(pythonw) ? pythonw : python;
  if (process.platform === "win32") {
    const script = "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CTT_LNK);$s.TargetPath=$env:CTT_EXE;$s.Arguments='\"'+$env:CTT_RUN+'\"';$s.WorkingDirectory=$env:CTT_CWD;$s.Description='Claude Token Tracker dashboard';$s.Save()";
    execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, CTT_LNK: shortcut, CTT_EXE: exe, CTT_RUN: runner, CTT_CWD: SERVER_DIR }, stdio: "pipe", windowsHide: true });
  } else writeFileSync(desktopFile, `[Desktop Entry]\nType=Application\nName=Agent Token Tracker server\nExec="${exe}" "${runner}"\nTerminal=false\n`);
  spawn(exe, [runner], { detached: true, stdio: "ignore", cwd: SERVER_DIR, windowsHide: true }).unref();
}

/** In place of a stop request, for a server that runner has begun to start but that does not answer yet. */
const PAUSED = "# stopped\n";
/** Which start is the last one: each writes its own runner. */
export const lastStart = () => statSync(runner, { bigint: true, throwIfNoEntry: false })?.mtimeNs;
/** Until the next login: nothing starts the server again, also when it was still starting, or between two tries. With `since`, a start
 *  that another command made after that one goes on: it came later. True when a server may still come up, and has to be asked again. */
export function pauseService(since) {
  if (process.platform === "darwin") { launchctl("bootout", `${domain()}/${LABEL}`); return false; }
  const last = lastStart();
  if (last === undefined || (since !== undefined && last !== since)) return false;
  writeFileSync(runner, runnerText() + PAUSED);
  return true;
}

/** Only the login entry and launchd's job; the server itself is asked to stop first (control.mjs). */
export function removeService() {
  if (process.platform === "darwin") launchctl("bootout", `${domain()}/${LABEL}`);
  for (const f of [loginEntry, runner]) rmSync(f, { force: true });
}
