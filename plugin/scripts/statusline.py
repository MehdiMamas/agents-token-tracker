"""Claude Code status line: prints the 5-hour and 7-day limits, saves them to limits.json and, when
something is new, starts a background upload. Runs on every prompt refresh, so the hot path stays small:
no network, no heavy imports (subprocess, hashlib and shutil load only when a branch needs them).
Standard library only (Python 3.8+). Also holds the small shared helpers the tracker and tray import."""
import json
import os
import sys
import time

DATA_DIR = os.environ.get("CLAUDE_TOKEN_TRACKER_DIR") or os.path.join(os.path.expanduser("~"), ".claude-token-tracker")
CONFIG_PATH = os.path.join(DATA_DIR, "config.json")
STATE_PATH = os.path.join(DATA_DIR, "state.json")  # older versions kept the update stamp here
UPDATE_PATH = os.path.join(DATA_DIR, "update.json")
LIMITS_PATH = os.path.join(DATA_DIR, "limits.json")
LIVE_PATH = os.path.join(DATA_DIR, "live.json")
PAUSE_PATH = os.path.join(DATA_DIR, "paused")
PREV_PATH = os.path.join(DATA_DIR, "statusline-prev.json")
LIVE_EVERY = 120  # one live upload per 120 s, shared with the Stop hook
CHECK_EVERY = 300  # an unchanged limit can be rechecked on every status line refresh
UPDATE_EVERY = 1800
CHAIN_TIMEOUT = 5
REPLACE_TRIES = 6
ACCOUNT_SALT = "claude-token-tracker/account/v1:"
WINDOWS = (("five_hour", "5h"), ("seven_day", "7d"))


def load_json(path, default):
    """The parsed file, or default when it is missing, broken or of another type."""
    try:
        with open(path, encoding="utf-8") as f:
            value = json.load(f)
    except (OSError, ValueError):
        return default
    return value if isinstance(value, type(default)) else default


def private_opener(path, flags):
    """For open(): a file only this user can read, also when an older version left it readable for everyone."""
    fd = os.open(path, flags, 0o600)
    try:
        os.fchmod(fd, 0o600)
    except (AttributeError, OSError):  # Windows has no fchmod before Python 3.13
        pass
    return fd


def save_json(path, data):
    """Atomic write (temp file, then replace); a locked target (Windows) is retried with a doubling pause."""
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    tmp = "%s.%d.tmp" % (path, os.getpid())
    try:
        with open(tmp, "w", encoding="utf-8", opener=private_opener) as f:  # config.json holds the key, state.json names projects
            json.dump(data, f, separators=(",", ":"))
        pause = 0.1
        for attempt in range(REPLACE_TRIES):
            try:
                return os.replace(tmp, path)
            except PermissionError:
                if attempt == REPLACE_TRIES - 1:
                    raise
                time.sleep(pause)
                pause *= 2
    except BaseException:  # also a full disk: half a file must not keep the space, nor the key in config.json
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def claude_json_paths():
    home = os.path.join(os.path.expanduser("~"), ".claude.json")
    cfg = os.environ.get("CLAUDE_CONFIG_DIR")
    return [os.path.join(cfg, ".claude.json"), home] if cfg else [home]


def _text(v):
    return v.strip()[:200] or None if isinstance(v, str) else None


def plan_from_tier(tier, org_type=None):
    import re
    text = ("%s %s" % (tier or "", org_type or "")).lower()
    m = re.search(r"max[_\s-]*(\d+)x", text)
    if m:
        return "Ultra" if m.group(1) == "20" else "Max %sx" % m.group(1)
    if "ultra" in text:
        return "Ultra"
    if "max" in text:
        return "Max"
    return "Pro" if re.search(r"(^|[_\s-])pro($|[_\s-])", text) else None


_account_cache = {}


def _account_in(path):
    try:
        st = os.stat(path)
    except OSError:
        return None
    sig = (st.st_mtime_ns, st.st_size)
    hit = _account_cache.get(path)
    if hit and hit[0] == sig:
        return hit[1]
    acct = load_json(path, {}).get("oauthAccount")
    uid = _text(acct.get("accountUuid")) if isinstance(acct, dict) else None
    result = None
    if uid:
        import hashlib
        result = {
            "hash": hashlib.sha256((ACCOUNT_SALT + uid.lower()).encode("utf-8")).hexdigest()[:32],
            "email": _text(acct.get("emailAddress")), "name": _text(acct.get("displayName")),
            "org": _text(acct.get("organizationName")),
            "plan": plan_from_tier(acct.get("organizationRateLimitTier") or acct.get("userRateLimitTier"),
                                   acct.get("organizationType")),
        }
    _account_cache[path] = (sig, result)
    return result


def read_account(paths=None):
    """The signed-in account ({hash, email, name, org, plan}) from the first file that has one, else None."""
    for path in paths or claude_json_paths():
        acct = _account_in(path)
        if acct:
            return acct
    return None


def limits_for(snap, account):
    return snap if isinstance(snap, dict) and snap.get("account") == account else {}


def num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if f != f else f


def read_windows(data):
    """{five_hour|seven_day: {used_pct 0..100, resets_at}} from the status line input; incomplete windows skipped."""
    limits = data.get("rate_limits") if isinstance(data, dict) else None
    out = {}
    for name, _ in WINDOWS:
        w = limits.get(name) if isinstance(limits, dict) else None
        if not isinstance(w, dict):
            continue
        pct, reset = num(w.get("used_percentage")), num(w.get("resets_at"))
        if pct is not None and reset is not None:
            out[name] = {"used_pct": min(100.0, max(0.0, pct)), "resets_at": int(reset)}
    return out


def merge_snapshot(old, fresh, now, pc, account=None):
    """The old snapshot minus expired windows (or another account's), plus the fresh readings."""
    snap = dict(old) if isinstance(old, dict) else {}
    if snap.get("account") != account:
        for k in ("windows", "captured_at", "uploaded_sig", "uploaded_pct", "checks_pushed_at"):
            snap.pop(k, None)
    kept = snap.get("windows")
    kept = kept if isinstance(kept, dict) else {}
    windows = {k: w for k, w in kept.items() if isinstance(w, dict) and w.get("resets_at") and w["resets_at"] > now}
    # Older snapshots kept just a signature. Preserve the matching values before a new read replaces them.
    if "uploaded_pct" not in snap and snap.get("uploaded_sig") and windows_sig(windows) == snap["uploaded_sig"]:
        snap["uploaded_pct"] = {k: w.get("used_pct") for k, w in windows.items()}
    for k, w in fresh.items():
        windows[k] = dict(w, captured_at=int(now))
    if fresh:
        snap["captured_at"] = int(now)
    snap.update(windows=windows, pc=pc, account=account)
    return snap


def windows_sig(windows):
    """Short fingerprint of the readings (percent to 0.1), to tell whether anything new needs uploading."""
    import hashlib
    core = {k: [round(w.get("used_pct") or 0, 1), w.get("resets_at")] for k, w in windows.items()}
    return hashlib.sha1(json.dumps(core, sort_keys=True).encode()).hexdigest()[:16]


def limit_checks(snap, now):
    """Only windows actually read again. A sync, a failed poll or a retained sibling is not a check."""
    last = max(snap.get("limits_pushed_at") or 0, snap.get("checks_pushed_at") or 0)
    windows = snap.get("windows") or {}
    if not snap.get("account") or now - last < CHECK_EVERY or windows_sig(windows) != snap.get("uploaded_sig"):
        return []
    # The signature rounds to tenths, but the server matches the original sample exactly.
    uploaded = snap.get("uploaded_pct") or {}
    return [{"window": name, "used_pct": uploaded.get(name, w["used_pct"]),
             "resets_at": w["resets_at"], "captured_at": w["captured_at"]}
            for name, w in windows.items() if name in ("five_hour", "seven_day")
            and last < (w.get("captured_at") or 0) <= now < w["resets_at"]]


def fmt_reset(epoch, now):
    return time.strftime("%H:%M" if epoch - now < 72000 else "%a %H:%M", time.localtime(epoch))


def render(data, windows, now):
    parts = []
    for name, label in WINDOWS:
        w = windows.get(name)
        if w and w.get("resets_at", 0) > now:
            parts.append("%s %d%% (resets %s)" % (label, round(w["used_pct"]), fmt_reset(w["resets_at"], now)))
    model = data.get("model") if isinstance(data, dict) else None
    shown = model.get("display_name") if isinstance(model, dict) else None
    if shown:
        parts.append(str(shown)[:40])
    return " · ".join(parts) or "tokens"


def spawn_detached(args):
    import subprocess
    cmd = [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "tracker.py")] + list(args)
    kw = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "close_fds": True}
    if os.name != "nt":
        subprocess.Popen(cmd, start_new_session=True, **kw)
        return
    flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    try:
        subprocess.Popen(cmd, creationflags=flags | 0x01000000, **kw)  # + CREATE_BREAKAWAY_FROM_JOB
    except OSError:
        subprocess.Popen(cmd, creationflags=flags, **kw)


def live_due(now, path=None):
    started = load_json(path or LIVE_PATH, {}).get("started_at")
    return not isinstance(started, (int, float)) or now - started >= LIVE_EVERY or now < started


def claim_live(now, path=None, force=False):
    """Take the shared 120 s live-upload slot; False when someone else has it."""
    path = path or LIVE_PATH
    if not force and not live_due(now, path):
        return False
    try:
        save_json(path, {"started_at": int(now)})
    except OSError:
        return False
    return True


def is_paused():
    return os.path.exists(PAUSE_PATH)


def _configured(cfg):
    return bool(cfg.get("endpoint") and cfg.get("key"))


def maybe_upload(snap, data, now, spawn=spawn_detached):
    if is_paused() or not _configured(load_json(CONFIG_PATH, {})):
        return False
    tp = data.get("transcript_path") if isinstance(data, dict) else None
    tp = tp if isinstance(tp, str) and tp else None
    if not tp and windows_sig(snap.get("windows") or {}) == snap.get("uploaded_sig") and not limit_checks(snap, now):
        return False
    if not claim_live(now):
        return False
    spawn(["live", "--quiet"] + (["--session", tp] if tp else []))
    return True


def maybe_update(now, spawn=spawn_detached, path=None, every=UPDATE_EVERY):
    """Start the update check at most every 30 minutes, unless config.json turns auto_update off."""
    if load_json(CONFIG_PATH, {}).get("auto_update") is False:
        return False
    path = path or UPDATE_PATH
    last = load_json(path, {}).get("last_update_check")
    if last is None:
        last = load_json(STATE_PATH, {}).get("last_update_check")
    if isinstance(last, (int, float)) and last <= now and now - last < every:
        return False
    try:
        save_json(path, dict(load_json(path, {}), last_update_check=now))
    except OSError:
        return False
    spawn(["update", "--quiet"])
    return True


def git_bash():
    """Windows: the Git Bash that Claude Code runs status line commands with, or None."""
    env = os.environ.get("CLAUDE_CODE_GIT_BASH_PATH")
    if env and os.path.isfile(env):
        return env
    import shutil
    git = shutil.which("git")
    if git:
        root = os.path.dirname(os.path.dirname(os.path.abspath(git)))
        for rel in ("bin", "usr/bin"):
            cand = os.path.join(root, rel, "bash.exe")
            if os.path.isfile(cand):
                return cand
    for var in ("ProgramFiles", "ProgramW6432", "LOCALAPPDATA"):
        base = os.environ.get(var)
        for rel in ("Git/bin/bash.exe", "Programs/Git/bin/bash.exe"):
            cand = base and os.path.join(base, rel)
            if cand and os.path.isfile(cand):
                return cand
    return None


def shell_argv(cmd):
    if os.name != "nt":
        return ["/bin/sh", "-c", cmd]
    bash = git_bash()
    return [bash, "-c", cmd] if bash else ["powershell", "-NoProfile", "-Command", cmd]


def run_previous(raw):
    """Output of the status line the user had before ours (saved by install.py), fed the same input."""
    saved = load_json(PREV_PATH, {}).get("statusLine")
    cmd = saved.get("command") if isinstance(saved, dict) else None
    if not cmd or ".claude-token-tracker" in cmd:  # empty, or us: no loop
        return ""
    import subprocess
    try:
        r = subprocess.run(shell_argv(cmd), input=raw, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           timeout=CHAIN_TIMEOUT)
    except (OSError, subprocess.SubprocessError):
        return ""
    return r.stdout.decode("utf-8", "replace").rstrip("\r\n")


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    try:
        raw = sys.stdin.buffer.read()
    except (OSError, ValueError):
        raw = b""
    try:
        data = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        data = None
    data = data if isinstance(data, dict) else {}
    line = "tokens"
    try:
        now = time.time()
        cfg = load_json(CONFIG_PATH, {})
        account = read_account()
        old = load_json(LIMITS_PATH, {})
        pc = cfg.get("pc_name") or (os.uname().nodename if hasattr(os, "uname") else os.environ.get("COMPUTERNAME"))
        snap = merge_snapshot(old, read_windows(data), now, pc, account["hash"] if account else None)
        if snap != old:
            save_json(LIMITS_PATH, snap)
        maybe_upload(snap, data, now)
        maybe_update(now)
        line = render(data, snap["windows"], now)
    except Exception:  # the status line must always print something and exit 0
        pass
    out = line
    prev = run_previous(raw)
    if prev:
        out += "\n" + prev
    sys.stdout.write(out + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
