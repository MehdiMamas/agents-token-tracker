"""Power collector: samples per-process CPU (and GPU, smart plug, Mac battery) once a minute,
turns it into watts, rolls it up into 15-minute buckets on disk and uploads the closed ones.
Standard library only (Python 3.8+); works on Windows, macOS, Linux and WSL."""
import contextlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone

from statusline import private_opener

SAMPLE_EVERY = 60
BUCKET_S = 15 * 60
MAX_GAP_S = 5 * 60  # a longer gap between samples means the PC slept: not counted
KEEP_S = 7 * 24 * 3600
TOP_ROWS = 20
LOCK_WAIT_S = 10
ONCE_LOCK_WAIT_S = 60
MAX_UPLOAD_ROWS = 500
LOOP_LOCK_RETRY_S = 60
MAX_KEYS = 1000  # distinct rows kept per open bucket; the rest fold into OTHER_ROW (bounds memory and file size)
IDLE_ROW, OTHER_ROW, UNKNOWN_ROW = "(idle)", "(other)", "(unknown)"
SOURCES = ("estimate", "gpu", "plug")
DEFAULT_MODEL = (30.0, 65.0)
# (regex, (idle W, CPU W)); the first match wins
CPU_TABLE = [
    (r"-\d{4,5}[UP]\b|Ryzen \d \d{4}U", (8.0, 28.0)),
    (r"-\d{4,5}(?:H|HS|HX)\b|Ryzen \d \d{4}(?:H|HS|HX)\b", (12.0, 45.0)),
    (r"i9|Ryzen 9|Threadripper", (45.0, 125.0)),
    (r"i7|Ryzen 7", (35.0, 95.0)),
    (r"i5|Ryzen 5", (30.0, 65.0)),
    (r"i3|Ryzen 3|Celeron|Pentium", (20.0, 45.0)),
    (r"Apple M\d+ (?:Max|Ultra)", (8.0, 60.0)),
    (r"Apple M\d+ Pro", (6.0, 30.0)),
    (r"Apple M\d+", (3.0, 15.0)),
]


class Rejected(Exception):
    """The server will never accept this chunk: drop it instead of retrying."""


class LockTimeout(Exception):
    pass


def warn(msg):
    try:
        sys.stderr.write("%s\n" % msg)
        sys.stderr.flush()
    except Exception:  # pythonw has no stderr
        pass


# ------------------------------------------------------------------ model and maths

def _run(argv, timeout=20):
    """Output of an external command, or "" on any failure. Never blocks past `timeout`."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        r = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           timeout=timeout, creationflags=flags)
    except (OSError, subprocess.SubprocessError, ValueError):
        return ""
    return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else ""


def cpu_model():
    try:
        with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as f:
            for line in f:
                if line.startswith("model name"):
                    return line.split(":", 1)[1].strip()
    except OSError:
        pass
    if sys.platform == "darwin":
        out = _run(["sysctl", "-n", "machdep.cpu.brand_string"], timeout=5).strip()
        if out:
            return out
    if os.name == "nt":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
                return str(winreg.QueryValueEx(k, "ProcessorNameString")[0]).strip()
        except (OSError, ImportError):
            pass
    return ""


def model_defaults(name):
    for pattern, vals in CPU_TABLE:
        if re.search(pattern, name or ""):
            return vals
    return DEFAULT_MODEL


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def load_power_config(data_dir, model=None):
    idle, tdp = model_defaults(cpu_model() if model is None else model)
    cfg = {"idle_w": float(idle), "cpu_tdp_w": float(tdp), "plug_ip": None}
    try:
        with open(os.path.join(data_dir, "power.json"), encoding="utf-8") as f:
            o = json.load(f)
    except (OSError, ValueError):
        return cfg
    if not isinstance(o, dict):
        return cfg
    for k in ("idle_w", "cpu_tdp_w"):
        if _num(o.get(k)) and o[k] >= 0:
            cfg[k] = float(o[k])
    ip = o.get("plug_ip")
    if isinstance(ip, str) and re.match(r"^[A-Za-z0-9.\-]{1,100}$", ip):
        cfg["plug_ip"] = ip
    return cfg


def estimate(cpu_share, gpu_w, cfg):
    share = min(max(cpu_share, 0.0), 1.0)
    return cfg["idle_w"] + share * cfg["cpu_tdp_w"] + max(gpu_w or 0.0, 0.0)


def cpu_deltas(prev, cur):
    """CPU seconds used between two snapshots; new pids and counters that went down give nothing."""
    return {k: v - prev[k] for k, v in cur.items() if k in prev and v >= prev[k]}


def split_vmmem(win, wsl):
    """Windows shares by process name; the vmmem share is handed to the WSL processes inside it (never added twice)."""
    out = {}
    vm = 0.0
    for name, share in win.items():
        if name.lower().startswith("vmmem"):
            vm += share
        else:
            out[(name, None)] = out.get((name, None), 0.0) + share
    if vm <= 0:
        return out
    total = sum(wsl.values())
    if total <= 0:
        out[("vmmem", None)] = vm
        return out
    for k, share in wsl.items():
        out[k] = out.get(k, 0.0) + share * vm / total
    return out


def department_for(cwd, home):
    """Repo name for a cwd under <home>/work/<repo>, else None."""
    if not cwd or not home:
        return None
    base = home.replace("\\", "/").rstrip("/") + "/work/"
    path = cwd.replace("\\", "/")
    if not path.startswith(base):
        return None
    repo = path[len(base):].split("/", 1)[0]
    return repo if re.match(r"^[A-Za-z0-9._-]{1,100}$", repo) else None


def attribute(shares, gpu_fracs, gpu_w, cfg, plug_w=None):
    """{(process, department, source): watts}. shares: {(process, department): cpu share}."""
    rows = {}

    def add(key, w):
        rows[key] = rows.get(key, 0.0) + w
    add((IDLE_ROW, None, "estimate"), cfg["idle_w"])
    for (name, dept), share in shares.items():
        add((name, dept, "estimate"), max(share, 0.0) * cfg["cpu_tdp_w"])
    if gpu_w and gpu_w > 0:
        dept_of = {}
        for (name, dept) in shares:
            dept_of.setdefault(name, dept)
        used = 0.0
        for name, frac in gpu_fracs.items():
            used += frac
            add((name, dept_of.get(name), "gpu"), gpu_w * frac)
        add((IDLE_ROW, None, "gpu"), gpu_w * max(1.0 - used, 0.0))
    if plug_w is None:
        return rows
    total = sum(rows.values())
    scale = max(plug_w, 0.0) / total if total else 1.0
    out = {}
    for (name, dept, _src), w in rows.items():
        out[(name, dept, "plug")] = out.get((name, dept, "plug"), 0.0) + w * scale
    return out


# ------------------------------------------------------------------ buckets

def bucket_start(ts):
    return int(ts // BUCKET_S * BUCKET_S)


def _clean(s):
    return re.sub(r"[\t\r\n]", " ", s) if s else ""


def add_sample(buckets, ts, dt, rows):
    """Adds `dt` seconds of the given watts to the bucket holding `ts`."""
    b = buckets.setdefault(str(bucket_start(ts)), {"covered": 0.0, "rows": {}})
    b["covered"] = b.get("covered", 0.0) + dt
    store = b.setdefault("rows", {})
    for (name, dept, src), w in rows.items():
        key = "%s\t%s\t%s" % (_clean(name), _clean(dept), src)
        if key not in store and len(store) >= MAX_KEYS:
            key = "%s\t\t%s" % (OTHER_ROW, src)
        store[key] = store.get(key, 0.0) + w * dt


def _start(k):
    try:
        return int(k)
    except (TypeError, ValueError):
        return None


def prune(buckets, now):
    for k in list(buckets):
        s = _start(k)
        if s is None or s < now - KEEP_S:
            del buckets[k]


def closed(buckets, now):
    return sorted((k for k in buckets if _start(k) is not None and _start(k) + BUCKET_S <= now), key=_start)


def bucket_rows(start, bucket):
    covered = bucket.get("covered", 0) or 0
    if covered <= 0:
        return []
    iso = datetime.fromtimestamp(int(start), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    by_src = {}
    for key, ws in (bucket.get("rows") or {}).items():
        parts = key.split("\t")
        if len(parts) != 3:
            continue
        by_src.setdefault(parts[2], []).append((parts[0].strip() or UNKNOWN_ROW, parts[1], ws))
    out = []

    def row(src, name, dept, ws):
        out.append({"bucket_start": iso, "process": name, "department": dept, "source": src,
                    "watts_avg": round(ws / covered, 3), "wh": round(ws / 3600.0, 4)})
    for src in SOURCES:
        items = sorted(by_src.get(src, []), key=lambda r: -r[2])
        for name, dept, ws in items[:TOP_ROWS]:
            row(src, name, dept, ws)
        rest = items[TOP_ROWS:]
        if rest:
            row(src, OTHER_ROW, "", sum(r[2] for r in rest))
    return out


def load_buckets(path):
    try:
        with open(path, encoding="utf-8") as f:
            o = json.load(f)
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in o.items() if isinstance(v, dict)} if isinstance(o, dict) else {}


def save_buckets(path, buckets):
    tmp = "%s.%d.tmp" % (path, os.getpid())
    try:
        with open(tmp, "w", encoding="utf-8", opener=private_opener) as f:  # names processes and projects
            json.dump(buckets, f, separators=(",", ":"))
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def upload(buckets, now, send):
    """Sends closed buckets in chunks of at most MAX_UPLOAD_ROWS rows; returns rows sent.
    A chunk the server refuses is dropped; any other error leaves the unsent buckets queued and is raised."""
    sent = 0
    keys, rows = [], []

    def flush():
        nonlocal sent, keys, rows
        if rows:
            try:
                send(rows)
                sent += len(rows)
            except Rejected as e:
                warn("power: server refused %d rows, dropped: %s" % (len(rows), e))
        for k in keys:
            buckets.pop(k, None)
        keys, rows = [], []
    for k in closed(buckets, now):
        r = bucket_rows(k, buckets[k])
        if keys and len(rows) + len(r) > MAX_UPLOAD_ROWS:
            flush()
        keys.append(k)
        rows.extend(r)
    flush()
    return sent


# ------------------------------------------------------------------ sampling per OS

def is_wsl():
    try:
        with open("/proc/version", encoding="utf-8", errors="replace") as f:
            return "microsoft" in f.read().lower()
    except OSError:
        return False


def powershell_path():
    return shutil.which("powershell.exe") or shutil.which("powershell")


def windows_snapshot():
    ps = powershell_path()
    if not ps:
        return None
    return parse_windows(_run([ps, "-NoProfile", "-NonInteractive", "-Command",
                               "Get-Process | Select-Object Name,Id,CPU | ConvertTo-Json -Compress"]))


def parse_windows(text):
    try:
        o = json.loads(text)
    except (TypeError, ValueError):
        return None
    if isinstance(o, dict):
        o = [o]
    if not isinstance(o, list):
        return None
    snap = {}
    for p in o:
        if isinstance(p, dict) and _num(p.get("CPU")) and isinstance(p.get("Name"), str) and p.get("Id") is not None:
            snap[(p["Name"], p["Id"])] = p["CPU"]
    return snap


def linux_snapshot(home, proc="/proc"):
    """({(name, pid): cpu seconds}, {pid: department}) from /proc."""
    try:
        ticks = float(os.sysconf("SC_CLK_TCK"))
    except (AttributeError, ValueError, OSError):
        ticks = 100.0
    snap, dept = {}, {}
    try:
        pids = [p for p in os.listdir(proc) if p.isdigit()]
    except OSError:
        return snap, dept
    for pid in pids:
        try:
            with open(os.path.join(proc, pid, "stat"), encoding="utf-8", errors="replace") as f:
                stat = f.read()
            name = stat[stat.index("(") + 1:stat.rindex(")")]
            f = stat[stat.rindex(")") + 2:].split()
            secs = (int(f[11]) + int(f[12])) / ticks
        except (OSError, ValueError, IndexError):
            continue
        snap[(name, int(pid))] = secs
        try:
            d = department_for(os.readlink(os.path.join(proc, pid, "cwd")), home)
        except OSError:
            d = None
        if d:
            dept[int(pid)] = d
    return snap, dept


def parse_cpu_time(s):
    """ps TIME column [[d-]h:]m:s[.cc] in seconds, or None."""
    try:
        days = 0
        if "-" in s:
            d, s = s.split("-", 1)
            days = int(d)
        p = s.split(":")
        if len(p) == 2:
            t = int(p[0]) * 60 + float(p[1])
        elif len(p) == 3:
            t = (int(p[0]) * 60 + int(p[1])) * 60 + float(p[2])
        else:
            return None
        return days * 86400 + t
    except ValueError:
        return None


def parse_mac_ps(text):
    snap = {}
    for line in text.splitlines():
        p = line.split(None, 2)
        if len(p) < 3 or not p[0].isdigit():
            continue
        t = parse_cpu_time(p[1])
        if t is not None:
            snap[(p[2].strip(), int(p[0]))] = t
    return snap


def mac_snapshot():
    return parse_mac_ps(_run(["ps", "-A", "-c", "-o", "pid=,time=,comm="])), {}


def _signed64(n):
    return n - 2 ** 64 if n >= 2 ** 63 else n


def parse_mac_battery(text):
    """Whole-Mac watts from `ioreg -rn AppleSmartBattery`, or None."""
    def field(name):
        m = re.search(r'"%s"\s*=\s*(\d+)' % name, text)
        return _signed64(int(m.group(1))) if m else None
    load = field("SystemLoad")
    if load and load > 0:
        return load / 1000.0
    amps, volts = field("InstantAmperage"), field("Voltage")
    if amps is not None and amps < 0 and volts:
        return abs(amps * volts) / 1e6
    pin = field("SystemPowerIn")
    if pin and pin > 0:
        return pin / 1000.0
    return None


def mac_watts():
    return parse_mac_battery(_run(["ioreg", "-rn", "AppleSmartBattery"], timeout=10))


def _nvidia_exe():
    return shutil.which("nvidia-smi") or (shutil.which("nvidia-smi.exe") if is_wsl() else None)


def nvidia_watts():
    exe = _nvidia_exe()
    if not exe:
        return None
    total, seen = 0.0, False
    for line in _run([exe, "--query-gpu=power.draw", "--format=csv,noheader,nounits"], timeout=10).splitlines():
        try:
            total += float(line.strip())
            seen = True
        except ValueError:
            pass
    return total if seen else None


def parse_pmon(text):
    """{process name: share of GPU compute}, shares summing to 1."""
    use = {}
    for line in text.splitlines():
        p = line.split()
        if not p or line.lstrip().startswith("#") or len(p) < 4:
            continue
        try:
            sm = float(p[3])
        except ValueError:
            continue
        if sm > 0:
            name = re.sub(r"\.exe$", "", p[-1], flags=re.I)
            use[name] = use.get(name, 0.0) + sm
    total = sum(use.values())
    return {k: v / total for k, v in use.items()} if total > 0 else {}


def nvidia_fracs():
    exe = _nvidia_exe()
    return parse_pmon(_run([exe, "pmon", "-c", "1", "-s", "u"], timeout=10)) if exe else {}


def plug_watts(ip):
    """Watts from a Shelly-style smart plug on the LAN, or None."""
    try:
        with urllib.request.urlopen("http://%s/rpc/Switch.GetStatus?id=0" % ip, timeout=3) as r:
            w = json.loads(r.read(65536).decode("utf-8", "replace")).get("apower")
    except (OSError, ValueError, AttributeError):
        return None
    return float(w) if _num(w) else None


class Sampler(object):
    """sample() -> (seconds covered, {(process, department, source): watts}), or None when there is nothing to count."""

    def __init__(self, cfg, home=None, now=time.time):
        self.cfg = cfg
        self.home = home or os.path.expanduser("~")
        self.now = now
        self.ncpu = os.cpu_count() or 1
        self.prev_t = None
        self.prev = None  # main snapshot
        self.prev_win = None  # Windows side when running in WSL

    def _snapshots(self):
        """(main snapshot, pid -> department, Windows snapshot or None); main is empty when unreadable."""
        if sys.platform == "darwin":
            snap, dept = mac_snapshot()
            return snap, dept, None
        if os.name == "nt":
            return windows_snapshot() or {}, {}, None
        snap, dept = linux_snapshot(self.home)
        return snap, dept, (windows_snapshot() if is_wsl() else None)

    def sample(self):
        t = self.now()
        snap, dept, win = self._snapshots()
        prev, prev_t, prev_win = self.prev, self.prev_t, self.prev_win
        if not snap:
            return None
        self.prev, self.prev_t, self.prev_win = snap, t, win
        dt = t - prev_t if prev_t is not None else 0
        if prev is None or dt <= 0 or dt > MAX_GAP_S:
            return None
        per = {}
        for (name, pid), secs in cpu_deltas(prev, snap).items():
            k = (name, dept.get(pid))
            per[k] = per.get(k, 0.0) + secs / (dt * self.ncpu)
        if os.name == "nt":
            shares = split_vmmem({n: s for (n, _d), s in per.items()}, {})
        elif win and prev_win:
            wsum = {}
            for (name, _pid), secs in cpu_deltas(prev_win, win).items():
                wsum[name] = wsum.get(name, 0.0) + secs / (dt * self.ncpu)
            shares = split_vmmem(wsum, per)
        else:
            shares = per
        gpu_w = nvidia_watts()
        fracs = nvidia_fracs() if gpu_w else {}
        plug_w = plug_watts(self.cfg["plug_ip"]) if self.cfg.get("plug_ip") else None
        if plug_w is None and sys.platform == "darwin":
            plug_w = mac_watts()
        return dt, attribute(shares, fracs, gpu_w, self.cfg, plug_w)


# ------------------------------------------------------------------ locks

def _try_lock(fh):
    try:
        if os.name == "nt":
            import msvcrt
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except (OSError, ImportError):
        return False


def _unlock(fh):
    try:
        if os.name == "nt":
            import msvcrt
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    except (OSError, ImportError) as e:
        warn("power: unlock failed: %s" % e)


@contextlib.contextmanager
def buckets_lock(path, wait=LOCK_WAIT_S, sleep=time.sleep, now=time.monotonic):
    """Exclusive lock on the buckets file's writers; raises LockTimeout after `wait` seconds."""
    with open(path + ".lock", "a") as fh:
        deadline = now() + wait
        while not _try_lock(fh):
            if now() >= deadline:
                raise LockTimeout("buckets file is locked by another writer")
            sleep(0.2)
        try:
            yield
        finally:
            _unlock(fh)


@contextlib.contextmanager
def loop_lock(data_dir):
    """Yields True when taken, False when another collector holds it, None when the lock file cannot be opened."""
    try:
        fh = open(os.path.join(data_dir, "power-loop.lock"), "a")
    except OSError:
        yield None
        return
    try:
        if _try_lock(fh):
            try:
                yield True
            finally:
                _unlock(fh)
        else:
            yield False
    finally:
        fh.close()


def loop_lock_free(data_dir):
    with loop_lock(data_dir) as got:
        return got is True


# ------------------------------------------------------------------ rounds and loop

def tick(sampler, buckets, t):
    """One sample into the buckets, then drop the old ones."""
    try:
        s = sampler.sample()
    except Exception as e:  # a failed read must not stop the collector
        warn("power: sample failed: %s" % e)
        s = None
    if s:
        add_sample(buckets, t, s[0], s[1])
    prune(buckets, t)


def run_once(sampler, path, send=None, now=time.time, lock_wait=LOCK_WAIT_S):
    """One round on the buckets file; returns rows uploaded."""
    try:
        with buckets_lock(path, wait=lock_wait):
            t = now()
            buckets = load_buckets(path)
            tick(sampler, buckets, t)
            n = 0
            if send:
                try:
                    n = upload(buckets, t, send)
                except Exception as e:
                    warn("power upload failed: %s" % e)
            save_buckets(path, buckets)
            return n
    except LockTimeout as e:
        warn("power: %s, round skipped" % e)
        return 0


def _loop_rounds(data_dir, send, log, stop, sleep, now, paused, code_changed, each_round=None):
    path = os.path.join(data_dir, "power-buckets.json")
    sampler = Sampler(load_power_config(data_dir))
    last_up = 0
    while not stop():
        if code_changed and code_changed():
            log("power: plugin code changed, collector exits")
            return "code_changed"
        t = now()
        if paused and paused():
            sleep(SAMPLE_EVERY)
            continue
        if each_round:
            each_round(t)
        try:
            with buckets_lock(path):
                buckets = load_buckets(path)
                tick(sampler, buckets, t)
                if t - last_up >= BUCKET_S:
                    last_up = t  # a failed upload waits a full bucket before the next try
                    try:
                        n = upload(buckets, t, send)
                        if n:
                            log("power: uploaded %d rows" % n)
                    except Exception as e:
                        log("power upload failed: %s" % e)
                try:
                    save_buckets(path, buckets)
                except OSError:
                    pass
        except LockTimeout as e:
            log("power: %s, round skipped" % e)
        except OSError as e:
            log("power: buckets lock failed (%s), round skipped" % e)
        sleep(max(1.0, SAMPLE_EVERY - (now() - t)))
    return "stopped"


def run_loop(data_dir, send, log=warn, stop=lambda: False, sleep=time.sleep, now=time.time, paused=None,
             code_changed=None, wait_for_lock=False, require_lock=False, each_round=None):
    """Runs the collector until stop() or a code change; only one loop per data dir. Returns why it ended."""
    told = False
    while True:
        with loop_lock(data_dir) as got:
            if got is None:
                if require_lock:
                    log("power: loop lock cannot be opened, not starting")
                    return "busy"
                return _loop_rounds(data_dir, send, log, stop, sleep, now, paused, code_changed, each_round)
            if got:
                return _loop_rounds(data_dir, send, log, stop, sleep, now, paused, code_changed, each_round)
        if not wait_for_lock:
            log("power: held by another collector, not starting")
            return "busy"
        if not told:
            log("power: held by another collector, retrying every %d s" % LOOP_LOCK_RETRY_S)
            told = True
        sleep(LOOP_LOCK_RETRY_S)
        if stop():
            return "stopped"
