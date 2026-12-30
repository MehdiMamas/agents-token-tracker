"""The tray's login entries, private venv and first-run setup, per OS. User scope only: nothing here needs admin.

Windows: a Startup shortcut (start at login) and a Start Menu shortcut. macOS: a LaunchAgent and ~/Applications/Agent Token
Tracker.app. Linux: an XDG autostart entry and an applications entry.
"""
import json
import os
import plistlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

HOME = os.path.expanduser("~")
DATA_DIR = os.environ.get("CLAUDE_TOKEN_TRACKER_DIR") or os.path.join(HOME, ".claude-token-tracker")
APP_NAME = "Agent Token Tracker"
OLD_NAME = "Claude Token Tracker"  # until 1.22: its shortcuts and Mac app are replaced by ones with the new name
LABEL = "com.mehdimamas.claude-token-tracker.tray"  # released: with another id it is a new login item and a new app to macOS
BUNDLE_ID = "com.mehdimamas.claude-token-tracker.app"
BUNDLE_EXE = "claude-token-tracker-tray"
SETUP_VERSION = 1
PACKAGES = ["pystray>=0.19.5", "Pillow>=10.0", "backports.zstd>=1.0; python_version >= '3.9' and python_version < '3.14'"]
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
SETUP_LOCK_STALE = 15 * 60
TRAY_PORT = int(os.environ.get("CTT_TRAY_PORT") or 47653)  # loopback only
HELLO = "ctt-tray/1"
SIGN_FIX = ("Allow codesign to use the Developer ID key: run \"codesign -s '<identity>' <any file>\" "
            "once in Terminal and click Always Allow")


# ------------------------------------------------------------------ test guard

def _real_home():
    try:
        import pwd
        return pwd.getpwuid(os.getuid()).pw_dir
    except (ImportError, KeyError):
        return os.path.expanduser("~")


_REAL_HOME = _real_home()


def _under(path, root):
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def _guard(path):
    """Under CTT_TESTING=1, refuses to touch the real home; a HOME moved elsewhere on purpose (a fake home) is allowed."""
    if os.environ.get("CTT_TESTING") != "1":
        return
    real, home = os.path.realpath(path), os.path.realpath(_REAL_HOME)
    if not _under(real, home) or _under(real, os.path.realpath(tempfile.gettempdir())):
        return
    fake = os.path.realpath(HOME)
    if fake != home and _under(real, fake):
        return
    raise RuntimeError("test touched the real install: %s (patch HOME and the paths to a temp dir)" % path)


def _write_text(path, text, mode=None):
    _guard(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    if mode:
        os.chmod(path, mode)


def _remove(path):
    """Removes a file or folder; a missing path is fine and one that cannot be removed is reported, not fatal."""
    _guard(path)
    try:
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path, ignore_errors=True)
        elif os.path.lexists(path):
            os.remove(path)
    except OSError as e:
        sys.stderr.write("could not remove %s: %s\n" % (path, e))


# ------------------------------------------------------------------ paths

def platform_name():
    return "windows" if os.name == "nt" else "macos" if sys.platform == "darwin" else "linux"


def venv_dir():
    return DATA_DIR + os.sep + "venv"


def venv_python(console=False):
    sub, exe = ("Scripts", "python.exe" if console else "pythonw.exe") if os.name == "nt" else ("bin", "python")
    return os.sep.join([venv_dir(), sub, exe])


def venv_ready():
    return os.path.isfile(venv_python(console=True))


def tray_script():
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.join(here, "tray.py")


def launch_argv():
    return [venv_python(), tray_script()]


def startup_dir():
    base = os.environ.get("APPDATA") or os.path.join(HOME, "AppData", "Roaming")
    return os.path.join(base, "Microsoft", "Windows", "Start Menu", "Programs", "Startup")


def xdg_autostart_path():
    return os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.join(HOME, ".config"), "autostart", "claude-token-tracker.desktop")


def xdg_launcher_path():
    return os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.join(HOME, ".local", "share"), "applications", "claude-token-tracker.desktop")


def launch_agent_path():
    return os.path.join(HOME, "Library", "LaunchAgents", "%s.plist" % LABEL)


def app_bundle_path():
    return os.path.join(HOME, "Applications", "%s.app" % APP_NAME)


def tray_shim_path():
    return os.path.join(DATA_DIR, "tray-launch.sh")


def icon_path():
    return os.path.join(DATA_DIR, "tray.ico" if os.name == "nt" else "tray.icns" if sys.platform == "darwin" else "tray.png")


def autostart_paths():
    plat = platform_name()
    return [os.path.join(startup_dir(), APP_NAME + ".lnk")] if plat == "windows" else [launch_agent_path()] if plat == "macos" else [xdg_autostart_path()]


def manual_launcher_paths():
    plat = platform_name()
    return [os.path.join(os.path.dirname(startup_dir()), APP_NAME + ".lnk")] if plat == "windows" else [app_bundle_path()] if plat == "macos" else [xdg_launcher_path()]


def _old(paths):
    """The same entries under the old name, as far as they are there. Files whose name never changed are not among them."""
    was = [os.path.join(os.path.dirname(p), os.path.basename(p).replace(APP_NAME, OLD_NAME)) for p in paths]
    return [w for w, p in zip(was, paths) if w != p and os.path.lexists(w)]


def _drop_old(paths):
    """Two entries would start the tray twice at login, so the old one goes, but only once the new one is there."""
    if all(os.path.exists(p) for p in paths):
        for p in _old(paths):
            _remove(p)


# ------------------------------------------------------------------ Windows shortcuts

LNK_WRITE = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CTT_LNK);"
             "$s.TargetPath=$env:CTT_TARGET;$s.Arguments=$env:CTT_ARGS;$s.WorkingDirectory=$env:CTT_CWD;$s.Description=$env:CTT_DESC;"
             "if($env:CTT_ICON){$s.IconLocation=$env:CTT_ICON};$s.Save()")
LNK_READ = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CTT_LNK);"
            "@{target=$s.TargetPath;args=$s.Arguments;cwd=$s.WorkingDirectory}|ConvertTo-Json -Compress")


def _powershell(script, env):
    return subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], env=dict(os.environ, **env),
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60,
                          creationflags=NO_WINDOW)


def write_lnk(path, target, args, cwd, desc=None, icon=None):
    _guard(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    r = _powershell(LNK_WRITE, {"CTT_LNK": path, "CTT_TARGET": target, "CTT_ARGS": args, "CTT_CWD": cwd,
                                "CTT_DESC": desc or APP_NAME, "CTT_ICON": icon or ""})
    if r.returncode != 0 or not os.path.exists(path):
        reason = r.stderr.decode("utf-8", "replace").strip()[:200]
        raise RuntimeError("could not create %s: %s" % (path, reason))


def read_lnk(path):
    out = _powershell(LNK_READ, {"CTT_LNK": path}).stdout
    return json.loads(out.decode("utf-8", "replace"))


def quote_arg(s):
    return '"' + s + '"'


def _lnk(path):
    icon = icon_path()
    write_lnk(path, venv_python(), quote_arg(tray_script()), DATA_DIR, icon=icon if os.path.isfile(icon) else None)


# ------------------------------------------------------------------ macOS: LaunchAgent, tray shim, signed app bundle

def launch_agent_plist():
    log = os.path.join(DATA_DIR, "tray.log")
    return {"Label": LABEL, "ProgramArguments": launch_argv(), "RunAtLoad": True,
            "KeepAlive": {"SuccessfulExit": False},  # restart after a crash or kill, not after Quit
            "ThrottleInterval": 60, "WorkingDirectory": DATA_DIR, "ProcessType": "Interactive",
            "LimitLoadToSessionType": "Aqua", "StandardOutPath": log, "StandardErrorPath": log}


def write_launch_agent():
    """Only writes the file: macOS loads it at the next login (loading it now would start a second tray)."""
    path = launch_agent_path()
    _guard(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = plistlib.dumps(launch_agent_plist())
    with open(path, "wb") as out:
        out.write(data)
    return path


def write_tray_shim():
    """The signed app only runs this script, so plugin updates change the script and never the signature."""
    path = tray_shim_path()
    _write_text(path + ".tmp", '#!/bin/sh\ncd "%s" 2>/dev/null\nexec "%s" "%s"\n' % (DATA_DIR, venv_python(), tray_script()), 0o755)
    os.replace(path + ".tmp", path)
    return path


def _bundle_files():
    """{path inside the .app: bytes} that a correct bundle holds."""
    info = {"CFBundleName": APP_NAME, "CFBundleDisplayName": APP_NAME, "CFBundleIdentifier": BUNDLE_ID,
            "CFBundleExecutable": BUNDLE_EXE, "CFBundlePackageType": "APPL", "CFBundleShortVersionString": "1.0",
            "CFBundleVersion": "1", "CFBundleIconFile": "tray", "LSUIElement": True, "LSMinimumSystemVersion": "10.13"}
    files = {os.path.join("Contents", "Info.plist"): plistlib.dumps(info),
             os.path.join("Contents", "MacOS", BUNDLE_EXE): ('#!/bin/sh\nexec "%s"\n' % tray_shim_path()).encode("utf-8")}
    if os.path.isfile(icon_path()):
        with open(icon_path(), "rb") as f:
            files[os.path.join("Contents", "Resources", "tray.icns")] = f.read()
    return files


def _build_bundle(app):
    for rel, data in _bundle_files().items():
        full = os.path.join(app, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as f:
            f.write(data)
    os.chmod(os.path.join(app, "Contents", "MacOS", BUNDLE_EXE), 0o755)


def _tool(runner, cmd):
    r = runner(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
    return r.returncode, (r.stdout or b"").decode("utf-8", "replace"), (r.stderr or b"").decode("utf-8", "replace")


def find_signing_identity(runner=subprocess.run):
    try:
        _, out, _ = _tool(runner, ["security", "find-identity", "-v", "-p", "codesigning"])
    except (OSError, subprocess.SubprocessError):
        return None
    for line in out.splitlines():
        if "Developer ID Application" in line and line.count('"') >= 2:
            return line.split('"')[1]
    return None


def identity_team(identity):
    m = re.search(r"\(([A-Z0-9]{10})\)\s*$", identity or "")
    return m.group(1) if m else None


def has_quarantine(path):
    if sys.platform != "darwin":
        return False
    return subprocess.run(["xattr", "-p", "com.apple.quarantine", path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def sign_app_bundle(app, runner=subprocess.run):
    """True when signed with Developer ID and checked, False when ad hoc or failed, None off macOS."""
    if sys.platform != "darwin":
        return None
    identity = find_signing_identity(runner)
    if identity is None:
        _tool(runner, ["codesign", "--force", "-s", "-", app])
        sys.stderr.write("signed ad-hoc: macOS permissions will not survive a rebuild (no Developer ID Application identity)\n")
        return False
    problem = None
    for cmd in (["codesign", "--force", "--options", "runtime", "--timestamp=none", "-s", identity, app],
                ["codesign", "--verify", "--strict", app]):
        code, out, err = _tool(runner, cmd)
        if code != 0:
            problem = "codesign %s failed: %s" % (cmd[1], (err or out).strip())
            break
    if problem is None:
        team = identity_team(identity)
        _, out, err = _tool(runner, ["codesign", "-dv", app])
        if team is None or "TeamIdentifier=" + team not in err + out:
            problem = "signed app does not show TeamIdentifier=%s: %s" % (team, (err + out).strip())
    if problem:
        sys.stderr.write("app not signed with Developer ID: %s. %s\n" % (problem.replace("\n", " "), SIGN_FIX))
        return False
    return True


def _bundle_unchanged_and_signed(app, runner):
    if sys.platform != "darwin" or not os.path.isdir(app):
        return False
    try:
        for rel, data in _bundle_files().items():
            with open(os.path.join(app, rel), "rb") as f:
                if f.read() != data:
                    return False
        if _tool(runner, ["codesign", "--verify", "--strict", app])[0] != 0:
            return False
        code, out, err = _tool(runner, ["codesign", "-dv", app])
    except (OSError, subprocess.SubprocessError):
        return False
    info = err + out
    return code == 0 and "TeamIdentifier=" in info and "TeamIdentifier=not set" not in info


def write_app_bundle(runner=subprocess.run):
    """Builds the signed app next to the old one and swaps it in; a failed signature keeps the old bundle. Never raises."""
    app = app_bundle_path()
    try:
        _guard(app)
        write_tray_shim()
        identity = find_signing_identity(runner) if sys.platform == "darwin" else None
        if identity is None:
            shutil.rmtree(app, ignore_errors=True)
            _build_bundle(app)
            sign_app_bundle(app, runner=runner)
            return app
        if _bundle_unchanged_and_signed(app, runner):
            return app
        new, old = app + ".new", app + ".old"
        for p in (new, old):
            shutil.rmtree(p, ignore_errors=True)
        try:
            _build_bundle(new)
            if sign_app_bundle(new, runner=runner) is not True:
                sys.stderr.write("kept the existing app bundle: the new one could not be signed\n")
                return app
            if os.path.exists(app):
                os.replace(app, old)
            os.replace(new, app)
            shutil.rmtree(old, ignore_errors=True)
        finally:
            shutil.rmtree(new, ignore_errors=True)
    except OSError as err:
        sys.stderr.write("app bundle not written: %s\n" % err)
    return app


# ------------------------------------------------------------------ Linux desktop entries

def desktop_entry(autostart):
    lines = ["[Desktop Entry]", "Type=Application", "Name=" + APP_NAME, "Comment=Agent Token Tracker tray icon",
             'Exec="%s" "%s"' % (venv_python(), tray_script()), "Terminal=false", "Categories=Utility;"]
    if autostart:
        lines.append("X-GNOME-Autostart-enabled=true")
    return "\n".join(lines) + "\n"


# ------------------------------------------------------------------ start at login, launcher, refresh, remove

def autostart_enabled():
    return all(os.path.exists(p) for p in autostart_paths())


def set_autostart(enabled):
    if not enabled:
        for p in autostart_paths() + _old(autostart_paths()):
            _remove(p)
        return
    writers = {"windows": lambda: _lnk(autostart_paths()[0]), "macos": write_launch_agent,
               "linux": lambda: _write_text(xdg_autostart_path(), desktop_entry(True))}
    writers[platform_name()]()
    _drop_old(autostart_paths())


def write_manual_launcher():
    writers = {"windows": lambda: _lnk(manual_launcher_paths()[0]), "macos": write_app_bundle,
               "linux": lambda: _write_text(xdg_launcher_path(), desktop_entry(False))}
    writers[platform_name()]()
    _drop_old(manual_launcher_paths())


def refresh_entries():
    """After a plugin update: rewrites what exists, adds nothing that a person removed."""
    if platform_name() == "macos":
        try:
            write_tray_shim()
        except OSError as err:
            sys.stderr.write("tray launcher not written: %s\n" % err)
    have_launcher = any(map(os.path.exists, manual_launcher_paths())) or bool(_old(manual_launcher_paths()))
    was_on = autostart_enabled() or bool(_old(autostart_paths()))
    if have_launcher:
        write_manual_launcher()
    if was_on:
        set_autostart(True)


def remove_entries():
    _remove(tray_shim_path())
    paths = autostart_paths() + manual_launcher_paths()
    for p in paths + _old(paths):
        _remove(p)


# ------------------------------------------------------------------ venv

def _run(argv, timeout):
    return subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout,
                          creationflags=NO_WINDOW)


def _tail(out, n):
    return (out or b"").decode("utf-8", "replace").strip()[-n:]


def install_packages():
    """Creates the venv and installs pystray and Pillow. Returns None, or one line saying what failed."""
    try:
        if not venv_ready():
            _guard(venv_dir())
            shutil.rmtree(venv_dir(), ignore_errors=True)
            r = _run([sys.executable, "-m", "venv", venv_dir()], 300)
            if r.returncode != 0 or not venv_ready():
                return "could not create the venv: " + _tail(r.stdout, 200)
        py = venv_python(console=True)
        if _run([py, "-m", "pip", "--version"], 60).returncode != 0:
            r = _run([py, "-m", "ensurepip", "--upgrade"], 300)
            if r.returncode != 0:
                lines = _tail(r.stdout, 4000).splitlines()
                return "the venv has no pip and ensurepip failed: " + " | ".join(lines[-3:])[-300:]
        r = _run([py, "-m", "pip", "install", "--disable-pip-version-check", "--quiet", "--prefer-binary"] + PACKAGES, 900)
        if r.returncode != 0:
            return "pip install failed: " + _tail(r.stdout, 200)
        r = _run([py, "-c", "import pystray, PIL"], 60)
        if r.returncode != 0:
            return "pystray did not import: " + _tail(r.stdout, 200)
    except (OSError, subprocess.SubprocessError) as e:
        return "%s: %s" % (type(e).__name__, str(e)[:200])
    return None


def write_icon_file():
    try:
        _run([venv_python(console=True), tray_script(), "--write-icon", icon_path()], 60)
    except (OSError, subprocess.SubprocessError):
        pass


# ------------------------------------------------------------------ talking to a running tray

def send_command(cmd, port=None, timeout=3):
    """One line to the tray on loopback; its reply, or None when nothing answers."""
    try:
        conn = socket.create_connection(("127.0.0.1", port or TRAY_PORT), timeout=timeout)
        with conn:
            conn.settimeout(timeout)
            conn.sendall("{} {}\n".format(HELLO, cmd).encode())
            parts = []
            while not (parts and parts[-1].endswith(b"\n")):
                data = conn.recv(4096)
                if not data:
                    break
                parts.append(data)
    except OSError:
        return None
    return b"".join(parts).decode("utf-8", "replace").strip() or None


def tray_running():
    return send_command("ping") == "pong"


def start_tray():
    """Starts the tray detached and returns at once; False when it already answers or the venv is missing."""
    if os.environ.get("CTT_TESTING") == "1":
        raise RuntimeError("real tray start in tests")
    if tray_running() or not os.path.isfile(venv_python()):
        return False
    os.makedirs(DATA_DIR, exist_ok=True)
    kw = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "close_fds": True, "cwd": DATA_DIR}
    if os.name == "nt":
        kw["creationflags"] = 0x00000008 | 0x00000200 | NO_WINDOW  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    else:
        kw["start_new_session"] = True
    subprocess.Popen(launch_argv(), **kw)
    return True


# ------------------------------------------------------------------ first-run setup

class SetupLock(object):
    """One setup at a time: a lock file that is stale after 15 minutes."""

    def __init__(self):
        self.held = False
        self.path = DATA_DIR + os.sep + "tray-setup.lock"

    def _take(self):
        try:
            os.close(os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
            return True
        except FileExistsError:
            return False

    def __enter__(self):
        os.makedirs(DATA_DIR, exist_ok=True)
        for _ in range(2):
            if self._take():
                self.held = True
                break
            try:
                if time.time() - os.stat(self.path).st_mtime < SETUP_LOCK_STALE:
                    break
                os.remove(self.path)  # stale: the earlier setup died
            except OSError:
                break
        return self

    def __exit__(self, *exc):
        if self.held:
            try:
                os.remove(self.path)
            except OSError:
                pass
        return False


def needs_first_setup(cfg):
    return cfg.get("tray") is not False and cfg.get("tray_setup") != SETUP_VERSION


def finish_setup(cfg, save_cfg, start):
    """The slow part: venv, packages, icon, launchers, start at login (unless turned off), then the tray. Returns (ok, line)."""
    with SetupLock() as lock:
        if lock.held is False:
            return True, "another tray setup is running"
        problem = install_packages()
        if problem:
            cfg["tray_error"] = problem
            save_cfg(cfg)
            return False, "tray is off: " + problem
        write_icon_file()
        write_manual_launcher()
        login = cfg.get("tray_autostart") is not False
        if login:
            set_autostart(True)
            cfg["tray_autostart"] = True
        cfg.pop("tray_error", None)
        cfg["tray_setup"] = SETUP_VERSION
        save_cfg(cfg)
        start()
        return True, "tray set up (venv, shortcuts, start at login %s)" % ("on" if login else "off")


def uninstall_tray(stop_tray):
    try:
        stop_tray()
    except Exception:
        pass
    remove_entries()
    for p in (venv_dir(), icon_path()):
        _remove(p)
