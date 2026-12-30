#!/usr/bin/env python3
"""Installs the Agent Token Tracker uploader, as a user-scope Claude Code plugin where Claude Code is.

  python3 install.py --key KEY [--endpoint URL] [--pc NAME] [--no-backfill] [--no-statusline]
                     [--no-auto-update] [--no-tray] [--share-chats]
  python3 install.py --uninstall

Run beside a checkout it copies the plugin from there; downloaded alone from the dashboard
it fetches the files from the server with your key. Python 3.8+, standard library, user scope."""

import argparse
import getpass
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser("~")
CONFIG_DIR = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude")
SETTINGS_PATH = os.path.join(CONFIG_DIR, "settings.json")
DATA_DIR = os.path.join(HOME, ".claude-token-tracker")
PREV_PATH = os.path.join(DATA_DIR, "statusline-prev.json")
TARGET = os.path.join(DATA_DIR, "marketplace")
LAUNCHER = os.path.join(DATA_DIR, "statusline.sh")
PLUGIN, MARKETPLACE = "token-tracker", "claude-token-tracker"
# The npm package on this PC; the server that hands out this file puts its own address here.
DEFAULT_ENDPOINT = "http://127.0.0.1:47654"
SPEC = "%s@%s" % (PLUGIN, MARKETPLACE)
# One string for every computer so a synced settings.json works on all of them.
_SH = "$HOME/.claude-token-tracker/statusline.sh"
_HINT = "token tracker: not set up on this PC (python3 install.py --key ...)"
STATUS_COMMAND = "sh -c '[ -f \"%s\" ] && exec sh \"%s\"; echo \"%s\"; exit 0'" % (_SH, _SH, _HINT)


def fwd(path):
    return path.replace("\\", "/")


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def private_opener(path, flags):
    """For open(): a file only this user can read. The same as in plugin/scripts/statusline.py; this file runs alone."""
    fd = os.open(path, flags, 0o600)
    try:
        os.fchmod(fd, 0o600)
    except (AttributeError, OSError):
        pass
    return fd


def write_json(path, data, indent=None):
    """Atomic: a crash leaves the old file, never half of the new one. The file keeps its mode; a new one is private.
    A link (settings.json kept with someone's dotfiles) stays one: the file it points to is written, also when it is not there yet."""
    if os.path.islink(path):
        path = os.path.realpath(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".ctt.tmp"
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n", opener=private_opener) as f:
            json.dump(data, f, indent=indent, ensure_ascii=False, separators=None if indent else (",", ":"))
            if indent:
                f.write("\n")
        try:
            os.chmod(tmp, os.stat(path).st_mode & 0o777)
        except OSError:
            pass
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib hands the key on to whatever address a redirect names, so no request that carries one follows any."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "sent on to %s, not followed; if that is your dashboard, use its address" % newurl, headers, fp)


def get_json(url, key):
    headers = {"User-Agent": "claude-token-tracker-installer", "Authorization": "Bearer " + key}
    # Unlike a browser, urllib sends 127.0.0.1 through a web proxy too; a dashboard on this PC is asked directly.
    local = urllib.parse.urlsplit(url).hostname in ("127.0.0.1", "localhost")
    opener = urllib.request.build_opener(_NoRedirect(), *([urllib.request.ProxyHandler({})] if local else []))
    with opener.open(urllib.request.Request(url, headers=headers), timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def files_hash(files):
    """Equals hashFiles in scripts/gen-bundle.mjs, i.e. what /api/plugin-version reports."""
    h = hashlib.sha256()
    for name in sorted(files):
        h.update(("%s\0%s\0" % (name, files[name])).encode("utf-8"))
    return h.hexdigest()


def record_installed_hash(digest):
    """Lets `tracker.py update` do nothing until the server has a newer bundle."""
    path = os.path.join(DATA_DIR, "state.json")
    state = read_json(path, {})
    state = state if isinstance(state, dict) else {}
    state["installed_hash"] = digest
    write_json(path, state)


def local_bundle():
    files = {}
    for top in (".claude-plugin", "plugin"):
        for root, dirs, names in os.walk(os.path.join(HERE, top)):
            dirs[:] = [d for d in dirs if d != "__pycache__"]
            for name in names:
                full = os.path.join(root, name)
                with open(full, encoding="utf-8") as f:
                    files[fwd(os.path.relpath(full, HERE))] = f.read()
    return files


def runs_powershell(scripts):
    """Windows without Git Bash: Claude Code runs hooks and the status line in PowerShell."""
    if os.name != "nt":
        return False
    sys.path.insert(0, scripts)
    from statusline import git_bash
    return not git_bash()


def write_files(files):
    """Replaces TARGET with the bundle; returns the installed tracker.py path."""
    shutil.rmtree(TARGET, ignore_errors=True)  # a folder another process holds must not stop the install (#245)
    py = fwd(sys.executable)
    tracker = fwd(os.path.join(TARGET, "plugin", "scripts", "tracker.py"))
    for rel, text in sorted(files.items(), key=lambda file: file[0] == "plugin/hooks/hooks.json"):  # last: it needs statusline.py
        if rel == "plugin/hooks/hooks.json":  # Windows "python3" can be the Store stub; PowerShell runs a quoted path only after &
            start = '\\"%s\\"' % py
            if os.name != "nt":
                start = 'py=%s; [ -x \\"$py\\" ] || py=python3; \\"$py\\"' % start  # Homebrew removes this one after an upgrade
            elif re.fullmatch(r"[\w:./+-]+", py):
                start = py
            elif runs_powershell(os.path.dirname(tracker)):
                start = "& " + start
            text = text.replace('"command": "python3 ', '"command": "%s ' % start)
        elif rel.startswith("plugin/commands/"):
            text = text.replace("__PYTHON__", py).replace("__TRACKER__", tracker)
        dest = os.path.join(TARGET, *rel.split("/"))
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    return tracker


# ---- settings.json and the status line

def is_ours(status_line):
    return isinstance(status_line, dict) and ".claude-token-tracker" in str(status_line.get("command") or "")


def with_statusline(settings, prev_saved, command):
    """(new settings, record of the status line to restore); a foreign one is kept for chaining."""
    current = settings.get("statusLine")
    keep = is_ours(current)
    prev = (prev_saved if isinstance(prev_saved, dict) else {"statusLine": None}) if keep else {"statusLine": current}
    mine = {"type": "command", "command": command}
    before = prev.get("statusLine")
    if isinstance(before, dict):
        mine.update({k: before[k] for k in ("padding", "refreshInterval") if k in before})
    return {**settings, "statusLine": mine}, prev


def without_statusline(settings, prev_saved):
    """Restores the previous status line; one the user changed since is left alone."""
    if not is_ours(settings.get("statusLine")):
        return settings
    out = {k: v for k, v in settings.items() if k != "statusLine"}
    before = (prev_saved or {}).get("statusLine")
    if before:
        out["statusLine"] = before
    return out


def read_settings():
    if not os.path.exists(SETTINGS_PATH):
        return {}
    with open(SETTINGS_PATH, encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, dict):
        return data
    raise ValueError("not a JSON object")


def write_settings(data):
    if os.path.exists(SETTINGS_PATH):
        os.makedirs(DATA_DIR, exist_ok=True)
        # Private, as the original can be: people keep API keys in it.
        with open(SETTINGS_PATH, "rb") as f, open(os.path.join(DATA_DIR, "settings.json.bak"), "wb", opener=private_opener) as bak:
            shutil.copyfileobj(f, bak)
    write_json(SETTINGS_PATH, data, indent=2)


def repair_marketplace_entry(settings_path=None):
    """Claude Code wants extraKnownMarketplaces[name] = {source: {source: directory, path}}; fixes only that."""
    settings_path = settings_path or SETTINGS_PATH
    data = read_json(settings_path)
    known = data.get("extraKnownMarketplaces") if isinstance(data, dict) else None
    if not isinstance(known, dict) or MARKETPLACE not in known:
        return False
    entry = known[MARKETPLACE]
    src = entry.get("source") if isinstance(entry, dict) else None
    if isinstance(src, dict) and src.get("source") == "directory":
        return False
    known[MARKETPLACE] = {"source": {"source": "directory", "path": fwd(TARGET)}}
    try:
        write_json(settings_path, data, indent=2)
    except OSError as e:
        print("Marketplace entry not repaired: could not write %s (%s). Nothing was changed." % (settings_path, e))
        return False
    print("Marketplace entry in %s repaired." % settings_path)
    return True


def status_command(script):
    """The shared sh launcher, or the interpreter directly on Windows without Git Bash."""
    if runs_powershell(os.path.dirname(script)):
        py, sc = fwd(sys.executable), fwd(script)
        if " " not in py + sc:
            return "%s %s" % (py, sc)
        return "powershell -NoProfile -Command \"& '%s' '%s'\"" % (py, sc)
    return STATUS_COMMAND


def install_statusline():
    script = os.path.join(TARGET, "plugin", "scripts", "statusline.py")
    os.makedirs(DATA_DIR, exist_ok=True)
    launcher = "#!/bin/sh\n# claude-token-tracker status line for this computer (written by install.py).\n"
    launcher += 'py="%s"\n[ -x "$py" ] || py=python3\nexec "$py" "%s"\n' % (fwd(sys.executable), fwd(script))
    with open(LAUNCHER, "w", encoding="utf-8", newline="\n") as f:
        f.write(launcher)
    try:
        settings = read_settings()
    except (OSError, ValueError) as e:
        print("Status line not set: could not read %s (%s). Nothing was changed." % (SETTINGS_PATH, e))
        return
    new, prev = with_statusline(settings, read_json(PREV_PATH), status_command(script))
    try:
        write_json(PREV_PATH, prev, indent=2)
        if new != settings:
            write_settings(new)
    except (OSError, ValueError) as e:
        print("Status line not set: could not write %s (%s). Nothing was changed." % (SETTINGS_PATH, e))
        return
    print("Status line set in %s%s." % (SETTINGS_PATH, "; your previous one still runs after it (saved in %s)" % PREV_PATH
                                       if prev.get("statusLine") else ""))


# ---- claude CLI, tray, uninstall

def close_old_files():
    """Older versions left these readable for every account on the PC, and it can take months until they are rewritten."""
    for name in ("settings.json.bak", "tracker.log.1"):
        try:
            os.chmod(os.path.join(DATA_DIR, name), 0o600)
        except OSError:
            pass


def claude(*args):
    """Runs the claude CLI and echoes it; None when it is not installed."""
    exe = shutil.which("claude")
    if exe is None:
        return None
    done = subprocess.run([exe, *args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    print("$ claude %s\n%s" % (" ".join(args), done.stdout.decode("utf-8", "replace").strip()))
    return done.returncode


def setup_tray(tracker, args):
    """Never fails the install: the tray is optional. An earlier --no-tray stays; tray-setup then says how to turn it on."""
    mode = ["--no-tray"] if args.no_tray else ["--background"] if args.tray_background else ["--finish"]
    try:
        subprocess.call([sys.executable, tracker, "tray-setup"] + mode, timeout=1200)
    except (OSError, subprocess.SubprocessError) as e:
        print("Tray icon is off: %s" % e)


def changed_meanwhile(endpoint, key):
    """Whether this PC moved or was uninstalled since an automatic update began, which must not undo that."""
    cfg = read_json(os.path.join(DATA_DIR, "config.json"), {})
    return (str(cfg.get("endpoint") or "").rstrip("/"), cfg.get("key")) != (endpoint, key)


def forget_key():
    """A collector that still runs uploads nothing without it. The endpoint stays: configure tells a new server by it."""
    path = os.path.join(DATA_DIR, "config.json")
    cfg = read_json(path)
    if not isinstance(cfg, dict) or not cfg.pop("key", None):
        return
    try:
        write_json(path, cfg)
        print("Key removed from %s." % path)
    except OSError as e:
        print("Your key is still in %s (%s); delete that file yourself." % (path, e))


def uninstall():
    """Removes what install added, and the key; config, state and logs stay in DATA_DIR."""
    forget_key()
    tracker = os.path.join(TARGET, "plugin", "scripts", "tracker.py")
    if os.path.isfile(tracker):
        try:
            subprocess.call([sys.executable, tracker, "tray-setup", "--uninstall"], timeout=120)
        except (OSError, subprocess.SubprocessError) as e:
            print("Tray not removed: %s" % e)
    try:
        settings = read_settings()
        restored = without_statusline(settings, read_json(PREV_PATH))
        if restored != settings:
            write_settings(restored)
            print("Status line restored in %s." % SETTINGS_PATH)
        if os.path.exists(PREV_PATH):
            os.remove(PREV_PATH)
    except (OSError, ValueError) as e:
        # statusline-prev.json stays: it is the only copy of the previous status line.
        print("Could not update %s (%s); set its statusLine back yourself (the previous one is in %s)."
              % (SETTINGS_PATH, e, PREV_PATH))
    if os.path.exists(LAUNCHER):
        os.remove(LAUNCHER)
    if claude("plugin", "uninstall", SPEC) is not None:
        claude("plugin", "marketplace", "remove", MARKETPLACE)
    print("Uninstalled. Your settings, the list of what was uploaded and the log stay in %s." % DATA_DIR)


def register_plugin():
    if claude("plugin", "marketplace", "add", TARGET) is None:
        print("The tray or menu bar icon sends the usage every 2 minutes.")
        if os.path.isdir(CONFIG_DIR):  # no word about it to someone who does not use it
            print("Claude Code's logs were found but not its claude command. If you install it again, run this setup once more.")
        return
    claude("plugin", "marketplace", "update", MARKETPLACE)
    claude("plugin", "install", SPEC, "--scope", "user")
    claude("plugin", "update", SPEC, "--scope", "user")  # install is a no-op when already installed
    repair_marketplace_entry()


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="Install the Agent Token Tracker uploader for this user.")
    ap.add_argument("--key", default=os.environ.get("CTT_KEY"))
    ap.add_argument("--endpoint", default=os.environ.get("CTT_ENDPOINT", DEFAULT_ENDPOINT))
    ap.add_argument("--pc", help="name for this computer (default: hostname)")
    ap.add_argument("--no-backfill", action="store_true")
    ap.add_argument("--no-statusline", action="store_true", help="leave settings.json alone")
    ap.add_argument("--no-auto-update", action="store_true", help="auto_update=false in config.json")
    ap.add_argument("--no-tray", action="store_true", help="no tray icon, venv, shortcuts or start at login")
    ap.add_argument("--share-chats", action="store_true", help="upload chat text for the dashboard (only you see it)")
    ap.add_argument("--tray-background", action="store_true", help=argparse.SUPPRESS)  # set by auto-update
    ap.add_argument("--uninstall", action="store_true")
    return ap.parse_args(argv)


def main():
    for stream in (sys.stdout, sys.stderr):  # a cp1252 console must not crash the output
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    args = parse_args()
    if args.uninstall:
        return uninstall()
    key = (args.key or getpass.getpass("Tracker key: ")).strip()
    endpoint = args.endpoint.rstrip("/")
    print("Key accepted for %s at %s" % (get_json(endpoint + "/api/whoami", key).get("person"), endpoint))

    local = os.path.isdir(os.path.join(HERE, "plugin"))
    files = local_bundle() if local else get_json(endpoint + "/api/plugin-bundle", key)["files"]
    if args.tray_background and changed_meanwhile(endpoint, key):
        sys.exit("Not updated: this PC moved to another server or was uninstalled meanwhile.")
    tracker = write_files(files)
    print("Plugin files written to %s" % TARGET)

    # --pc omitted: configure keeps the saved name (hostname on a first install).
    cmd = [sys.executable, tracker, "configure", "--endpoint", endpoint]
    for on, flag in ((args.pc, ["--pc", args.pc]), (args.no_auto_update, ["--auto-update", "off"]),
                     (args.no_statusline, ["--statusline", "off"]), (args.share_chats, ["--share-chats", "on"])):
        if on:
            cmd += flag
    if subprocess.call(cmd, env=dict(os.environ, CTT_KEY=key)):  # other users of this computer can read a command line
        sys.exit(1)  # configure said why
    close_old_files()

    register_plugin()
    if args.tray_background and not read_json(os.path.join(DATA_DIR, "config.json"), {}).get("key"):
        return uninstall()  # it ran while Claude Code took the plugin in, which brought the plugin back
    if args.no_statusline or read_json(os.path.join(DATA_DIR, "config.json"), {}).get("statusline") is False:
        print("Status line left alone (--no-statusline). To set it: tracker.py configure --statusline on, then install again.")
    elif shutil.which("claude") or os.path.exists(SETTINGS_PATH):  # an update from the tray may not have it on its PATH
        install_statusline()
    if not local:
        record_installed_hash(files_hash(files))
    setup_tray(tracker, args)
    if not args.no_backfill:
        print("Uploading existing history (the first run can take a few minutes)...")
        subprocess.call([sys.executable, tracker, "sync", "--all"])
    print("Done." + (" New Claude Code sessions load the hooks; in open sessions run /reload-plugins." if shutil.which("claude") else ""))

if __name__ == "__main__":
    main()
