"""The tray icon (Windows, macOS, Linux): colour follows the 5-hour limit, the menu opens the dashboard, syncs, pauses.

Where Claude Code is connected, its hooks send too and quitting the tray stops nothing; elsewhere the tray is what sends. One tray per PC (a loopback port), and an
idle tray only wakes every REFRESH_EVERY seconds.
"""
import argparse
import json
import os
import selectors
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ctt_autostart  # noqa: E402
import power  # noqa: E402
import statusline  # noqa: E402
import tracker  # noqa: E402

SYNC_EVERY = 120
REFRESH_EVERY = 5
SELF_CHECK_EVERY = 300
UPDATE_AFTER = 180
GREEN, AMBER, ORANGE, GREY = "#1baf7a", "#f0a020", "#eb6834", "#8a8f98"
SAFE_COMMANDS = ("ping", "open", "quit")
DEFAULT_ENDPOINT = "http://127.0.0.1:47654"
ACCOUNT_TTL = 60  # ~/.claude.json can be large: the account is read once a minute, not every refresh


# ------------------------------------------------------------------ pure helpers

def limit_pct(limits, window, now):
    """Used percent of a live window, None when missing, unreadable or already reset."""
    w = ((limits or {}).get("windows") or {}).get(window)
    if not isinstance(w, dict):
        return None
    used, resets = w.get("used_pct"), w.get("resets_at")
    if isinstance(used, bool) or not isinstance(used, (int, float)) or isinstance(resets, bool) or not isinstance(resets, (int, float)):
        return None
    return used if resets > now else None


def icon_color(pct, paused):
    if paused:
        return GREY
    if pct is None or pct < 70:
        return GREEN
    return AMBER if pct <= 90 else ORANGE


def ago(seconds):
    s = max(0, int(seconds))
    return "%ds ago" % s if s < 90 else "%dm ago" % (s // 60) if s < 5400 else "%dh ago" % (s // 3600)


def tool_limits(tools):
    """One part per tool that has a live limit, each counted the way its own app does; the tool is named only when there are several."""
    parts = []
    shown = [t for t in tools if t["pct"]]
    for t in shown:
        numbers = ["%s %d%%%s" % (label, round(100 - t["pct"][window] if t["counts_down"] else t["pct"][window]), " left" if t["counts_down"] else "")
                   for label, window in (("5h", "five_hour"), ("week", "seven_day")) if window in t["pct"]]
        parts += ["%s %s" % (t["name"], " ".join(numbers))] if len(shown) > 1 else numbers
    return parts


def status_text(tools, last_sync, paused, now):
    """Windows cuts a tray text at 127 characters: two tools with both limits stay under it."""
    parts = ["Agent Token Tracker"] + (["paused"] if paused else []) + tool_limits(tools)
    parts.append("synced " + ago(now - last_sync) if last_sync else "not synced yet")
    return " · ".join(parts)[:127]


def make_image(color, size=64):
    from PIL import Image, ImageDraw
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    pad = size // 16
    ImageDraw.Draw(img).ellipse((pad, pad, size - pad - 1, size - pad - 1), fill=color)
    return img


def write_icon(path):
    img = make_image(GREEN, 256)
    if path.lower().endswith(".ico"):
        img.save(path, sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (256, 256)])
    else:
        img.save(path)


def fetch_open_code(endpoint, key):
    """A one-time code for the dashboard sign-in, so the key never goes in an address bar. None when the answer has none."""
    req = urllib.request.Request(endpoint + "/api/open-link", data=b"", method="POST", headers={
        "Authorization": "Bearer " + key, "User-Agent": "claude-token-tracker-tray/" + tracker.CLIENT_VERSION})
    with tracker.open_url(req, 8) as r:
        code = json.loads(r.read().decode("utf-8")).get("code")
    return code if isinstance(code, str) and code else None


def open_dashboard(cfg=None, open_url=webbrowser.open, post=None):
    cfg = tracker.load_config() if cfg is None else cfg
    endpoint = str(cfg.get("endpoint") or DEFAULT_ENDPOINT).rstrip("/")
    if not endpoint.lower().startswith(("http://", "https://")):
        endpoint = DEFAULT_ENDPOINT
    url = endpoint + "/"
    if cfg.get("key"):
        try:
            code = (post or fetch_open_code)(endpoint, cfg["key"])
            if code:
                url = "%s/auth/open?code=%s" % (endpoint, urllib.parse.quote(code))
        except Exception as e:
            tracker.log("tray: open-link failed: %s" % type(e).__name__)
    open_url(url)
    return url


def file_stamp(path):
    try:
        st = os.stat(path)
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _run_tracker(args, timeout=300):
    try:
        r = subprocess.run([sys.executable, tracker.__file__] + list(args), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, timeout=timeout, cwd=tracker.DATA_DIR if os.path.isdir(tracker.DATA_DIR) else None,
                           universal_newlines=True, errors="replace", creationflags=ctt_autostart.NO_WINDOW)
    except subprocess.TimeoutExpired:
        return 1, "timed out after %ds" % timeout
    except OSError as e:
        return 1, str(e)
    return r.returncode, (r.stdout or "").strip()


def _spawn(argv):
    if os.environ.get("CTT_TESTING") == "1":
        raise RuntimeError("real spawn in tests: %s" % argv)
    kw = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "close_fds": True, "cwd": tracker.DATA_DIR}
    if os.name == "nt":
        kw["creationflags"] = 0x00000008 | 0x00000200 | ctt_autostart.NO_WINDOW
    else:
        kw["start_new_session"] = True
    subprocess.Popen(argv, **kw)


# ------------------------------------------------------------------ one tray per PC

class Instance(object):
    """Holds the loopback port; a second tray finds the port taken and asks the first to open the dashboard instead."""

    def __init__(self, port=None):
        self.port = ctt_autostart.TRAY_PORT if port is None else port
        self.sock = None
        self._wake = None
        self._idle = threading.Event()
        self._idle.set()

    def acquire(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            if os.name != "nt":  # on Windows SO_REUSEADDR would let a second tray bind the same port
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind(("127.0.0.1", self.port))
            s.listen(5)
        except OSError:
            s.close()
            return False
        self.port = s.getsockname()[1]
        self.sock = s
        self._wake = socket.socketpair()
        return True

    def serve(self, handler):
        """Answers one-line commands until release(); the wake pipe ends the wait at once, with no polling."""
        sock, wake = self.sock, self._wake
        if sock is None:
            return
        self._idle.clear()
        sel = selectors.DefaultSelector()
        try:
            sel.register(sock, selectors.EVENT_READ)
            sel.register(wake[0], selectors.EVENT_READ)
            while True:
                if any(k.fileobj is wake[0] for k, _ in sel.select()):
                    return
                conn, _ = sock.accept()
                self._answer(conn, handler)
        except (OSError, ValueError):
            return
        finally:
            sel.close()
            self._idle.set()

    @staticmethod
    def _answer(conn, handler):
        with conn:
            try:
                conn.settimeout(3)
                line = b""
                while b"\n" not in line and len(line) < 1024:
                    chunk = conn.recv(256)
                    if not chunk:
                        break
                    line += chunk
                text = line.split(b"\n")[0].decode("utf-8", "replace")
                if text.startswith(ctt_autostart.HELLO + " "):
                    try:
                        reply = str(handler(text[len(ctt_autostart.HELLO) + 1:].strip()))
                    except Exception as e:
                        tracker.log("tray: command failed: %s" % type(e).__name__)
                        reply = "error"
                else:
                    reply = "bad hello"
                conn.sendall((reply.replace("\n", " ") + "\n").encode("utf-8"))
            except OSError:
                pass

    def release(self):
        sock, wake, self.sock, self._wake = self.sock, self._wake, None, None
        if wake:
            try:
                wake[1].send(b"x")
            except OSError:
                pass
            self._idle.wait(2)  # the serving thread leaves select() before the port closes
        for s in (sock,) + tuple(wake or ()):
            if s:
                try:
                    s.close()
                except OSError:
                    pass


# ------------------------------------------------------------------ the app

class TrayApp(object):
    def __init__(self, pystray=None, instance=None, make_img=None, self_path=None, on_main=None, run_cmd=None, debug_ipc=False):
        self.pystray = pystray
        self.instance = instance or Instance()
        self.make_img = make_img or make_image
        self.self_path = self_path or os.path.abspath(__file__)
        self.on_main = on_main or self._on_main
        self.run_cmd = run_cmd or _run_tracker
        self.debug_ipc = debug_ipc
        self.icon = None
        self.stopping = threading.Event()
        self.syncing = threading.Lock()
        self.last_sync = 0
        self.last_title = self.last_color = self.menu_key = None
        self.restarting = False
        self.stamp = file_stamp(self.self_path)
        self._acct = (0, None)
        self._logs = (0, [])

    # state read from the files the other parts write
    def now(self):
        return time.time()

    def paused(self):
        return statusline.is_paused()

    def account(self):
        t = time.monotonic()
        if not self._acct[0] or t - self._acct[0] > ACCOUNT_TTL:
            self._acct = (t, tracker.account_hash())
        return self._acct[1]

    def limits(self):
        return statusline.limits_for(statusline.load_json(statusline.LIMITS_PATH, {}), self.account())

    def log_tools(self):
        """The limits of the tools other than Claude Code; their files are read once a minute."""
        t = time.monotonic()
        if not self._logs[0] or t - self._logs[0] > ACCOUNT_TTL:
            now = self.now()
            self._logs = (t, [{"name": r.name.split(" ")[0], "counts_down": r.counts_down, "pct": tracker.reader_limits(r, now)}
                              for r in tracker.found_readers(tracker.load_config()) if not r.by_row])
        return self._logs[1]

    def tools(self):
        limits, now = self.limits(), self.now()
        pct = {w: p for w, p in ((w, limit_pct(limits, w, now)) for w in ("five_hour", "seven_day")) if p is not None}
        return [{"name": "Claude", "counts_down": False, "pct": pct}] + self.log_tools()

    def hooks_run(self):
        """True when Claude Code is connected here: its hooks then go on sending without the tray."""
        plugins = statusline.load_json(os.path.join(tracker.claude_dir(), "settings.json"), {}).get("enabledPlugins")
        return isinstance(plugins, dict) and any(k.startswith("token-tracker@") and v for k, v in plugins.items())

    def quit_label(self):
        return "Quit tray (tracking goes on)" if self.hooks_run() else "Quit tray (tracking waits until it runs again)"

    def synced_at(self):
        at = statusline.load_json(tracker.UPLOADED_PATH, {}).get("at")
        return max(at if isinstance(at, (int, float)) else 0, self.last_sync)

    def title(self):
        return status_text(self.tools(), self.synced_at(), self.paused(), self.now())

    def color(self):
        """Follows the tool nearest to its limit: the 5-hour one, or the weekly one on a plan without it."""
        used = [t["pct"].get("five_hour", t["pct"].get("seven_day")) for t in self.tools() if t["pct"]]
        return icon_color(max(used) if used else None, self.paused())

    def autostart_on(self):
        return ctt_autostart.autostart_enabled()

    def share_chats_on(self):
        return tracker.load_config().get("share_chats") is True

    # the icon is only touched on the main thread (macOS needs it)
    def _on_main(self, fn):
        if sys.platform == "darwin" and threading.current_thread() is not threading.main_thread():
            from PyObjCTools import AppHelper
            AppHelper.callAfter(fn)
        else:
            fn()

    def refresh(self):
        if self.icon is None:
            return

        def apply():
            try:
                title, color = self.title(), self.color()
                if title != self.last_title:
                    self.icon.title, self.last_title = title, title
                if color != self.last_color:
                    self.icon.icon, self.last_color = self.make_img(color), color
                key = (title, self.paused(), self.autostart_on(), self.share_chats_on())
                if key != self.menu_key:  # rebuilding the menu is the costly part: only when a label or tick changed
                    self.menu_key = key
                    self.icon.update_menu()
            except Exception as e:
                tracker.log("tray: refresh failed: %s" % type(e).__name__)
        self.on_main(apply)

    def tell(self, text):
        if self.icon is None:
            return

        def show():
            try:
                self.icon.notify(text, "Agent Token Tracker")
            except Exception:
                pass
        self.on_main(show)

    # menu actions
    def do_sync(self, explicit=False):
        if not self.syncing.acquire(False):
            return False
        try:
            code, out = self.run_cmd(["sync" if explicit else "live", "--all", "--quiet"])
            if code == 0:
                self.last_sync = self.now()
            elif explicit:
                self.tell("Sync failed: " + out[-120:])
            return code == 0
        finally:
            self.syncing.release()
            self.refresh()

    def _thread(self, fn):
        threading.Thread(target=fn, daemon=True).start()

    def do_sync_now(self):
        self._thread(lambda: self.do_sync(explicit=True))

    def open_dash(self):
        self._thread(open_dashboard)

    def toggle_pause(self):
        try:
            if self.paused():
                os.remove(statusline.PAUSE_PATH)
            else:
                os.makedirs(os.path.dirname(statusline.PAUSE_PATH), exist_ok=True)
                with open(statusline.PAUSE_PATH, "w") as f:
                    f.write(str(int(self.now())))
        except OSError as e:
            if not isinstance(e, FileNotFoundError):
                self.tell("Could not change pause: %s" % str(e)[:100])
        self.refresh()

    def toggle_autostart(self):
        want = not self.autostart_on()
        try:
            ctt_autostart.set_autostart(want)
        except Exception as e:
            self.tell("Could not change start at login: %s" % str(e)[:100])
            return
        cfg = tracker.load_config()
        cfg["tray_autostart"] = want
        tracker.save_json(tracker.CONFIG_PATH, cfg)
        self.refresh()

    def toggle_share_chats(self):
        cfg = tracker.load_config()
        on = cfg.get("share_chats") is not True
        cfg["share_chats"] = on
        tracker.save_json(tracker.CONFIG_PATH, cfg)
        self.tell("Chats will be uploaded from the next sync (only you can read them)" if on else "Chats are no longer uploaded")
        self.refresh()

    def auto_update(self):
        """For a computer without Claude Code, whose session hook is what looks for updates otherwise."""
        cfg, last = tracker.load_config(), tracker.load_update_state().get("last_update_check")
        if cfg.get("auto_update") is False or not (cfg.get("endpoint") and cfg.get("key")):
            return
        if isinstance(last, (int, float)) and 0 <= self.now() - last < tracker.UPDATE_EVERY:
            return
        self.run_cmd(["update", "--quiet"], timeout=360)

    def do_update(self):
        def run():
            _, out = self.run_cmd(["update"], timeout=360)
            self.tell(out.splitlines()[-1][:200] if out else "Update finished")
        self._thread(run)

    def quit(self):
        self.stopping.set()
        self.instance.release()
        if self.icon is not None:
            self.on_main(self.icon.stop)

    def menu_spec(self):
        """(label or label function, action, options) per row."""
        return [
            (self.title, lambda: None, {"enabled": False}),
            ("Open dashboard", self.open_dash, {"default": True}),
            ("Sync now", self.do_sync_now, {}),
            (lambda: "Resume tracking" if self.paused() else "Pause tracking", self.toggle_pause, {}),
            ("Start at login", self.toggle_autostart, {"checked": self.autostart_on}),
            ("Upload chats", self.toggle_share_chats, {"checked": self.share_chats_on}),
            ("Check for updates", self.do_update, {}),
            (self.quit_label, self.quit, {}),
        ]

    def build_menu(self):
        # pystray counts callback arguments, so each callback is wrapped to the exact shape it expects
        def text(f):
            return lambda item: f()

        def act(f):
            return lambda: f()
        items = []
        for label, action, opts in self.menu_spec():
            items.append(self.pystray.MenuItem(text(label) if callable(label) else label, act(action), default=opts.get("default", False),
                                               enabled=opts.get("enabled", True), checked=text(opts["checked"]) if "checked" in opts else None))
        return self.pystray.Menu(*items)

    # commands from another tray launch (and, with the debug flag, from a test)
    def handle_command(self, cmd):
        cmd = cmd.strip()
        if cmd not in SAFE_COMMANDS and not self.debug_ipc:
            return "denied"
        if cmd == "ping":
            return "pong"
        if cmd == "open":
            self.open_dash()
            return "opened"  # never the address: it holds a one-time sign-in code, and anyone on this PC can ask
        if cmd == "quit":
            self._thread(self.quit)
            return "bye"
        if cmd == "sync":
            return "ok" if self.do_sync(explicit=True) else "failed"
        if cmd == "pause":
            self.toggle_pause()
            return "paused" if self.paused() else "resumed"
        if cmd == "autostart":
            self.toggle_autostart()
            return "on" if self.autostart_on() else "off"
        if cmd == "update":
            self.do_update()
            return "started"
        if cmd == "status":
            return json.dumps({"title": self.title(), "color": self.color(), "paused": self.paused(), "autostart": self.autostart_on(),
                               "pid": os.getpid(), "menu": [l() if callable(l) else l for l, _, _ in self.menu_spec()]})
        return "unknown"

    # restart on a plugin update
    def code_changed(self):
        now = file_stamp(self.self_path)
        return now is not None and self.stamp is not None and now != self.stamp

    def restart(self, spawn=None):
        if self.restarting:
            return
        self.restarting = True
        tracker.log("tray: code changed, restarting")
        self.instance.release()  # the new tray needs the port
        argv = ctt_autostart.launch_argv()
        if not os.path.isfile(argv[0]):
            argv = [sys.executable, self.self_path]
        argv = [argv[0], self.self_path] + (["--debug-ipc"] if self.debug_ipc else [])
        (spawn or _spawn)(argv)
        self.stopping.set()
        if self.icon is not None:
            self.on_main(self.icon.stop)

    def loop(self):
        """Every REFRESH_EVERY seconds: refresh the icon; every SYNC_EVERY a background sync; every SELF_CHECK_EVERY a code check."""
        start = time.monotonic()
        next_sync, next_check, next_update = start, start + SELF_CHECK_EVERY, start + UPDATE_AFTER
        while not self.stopping.wait(REFRESH_EVERY):
            t = time.monotonic()
            if t >= next_sync and not self.paused():
                next_sync = t + SYNC_EVERY
                self._thread(self.do_sync)
            if t >= next_update and not self.paused():
                next_update = t + tracker.UPDATE_EVERY
                self._thread(self.auto_update)
            if t >= next_check:
                next_check = t + SELF_CHECK_EVERY
                if self.code_changed():
                    self.restart()
                    return
            self.refresh()

    def start_power(self):
        """The power collector runs inside the tray (a headless PC runs it from the hooks); one loop per PC through its lock."""
        try:
            cfg = tracker.load_config()
            if not (cfg.get("endpoint") and cfg.get("key")):
                return None
            th = threading.Thread(target=power.run_loop, args=(tracker.DATA_DIR, tracker.power_sender(cfg)), daemon=True, kwargs={
                "log": tracker.log, "stop": self.stopping.is_set, "sleep": self.stopping.wait, "wait_for_lock": True})
            th.start()
            return th
        except Exception as e:
            tracker.log("power collector not started: %s" % e)
            return None

    def run(self):
        ps = self.pystray
        if ps is None:
            import pystray as ps
            self.pystray = ps
        self._thread(lambda: self.instance.serve(self.handle_command))
        self.icon = ps.Icon("claude-token-tracker", self.make_img(self.color()), self.title(), self.build_menu())

        def setup(icon):
            icon.visible = True
            self.refresh()
            self._thread(self.loop)
            self.start_power()
        try:
            self.icon.run(setup=setup)
        finally:
            self.stopping.set()
            self.instance.release()


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--write-icon", metavar="PATH")
    ap.add_argument("--debug-ipc", action="store_true")
    args = ap.parse_args(argv)
    if args.write_icon:
        write_icon(args.write_icon)
        return 0
    inst = Instance()
    for _ in range(10):
        if inst.acquire():
            break
        if ctt_autostart.send_command("open"):
            return 0
        time.sleep(1)
    else:
        tracker.log("tray: port %s is busy and nothing answers; running without a single-instance lock" % inst.port)
    try:
        TrayApp(instance=inst, debug_ipc=args.debug_ipc or os.environ.get("CTT_TRAY_DEBUG") == "1").run()
    except ImportError as e:
        tracker.log("tray: pystray is not installed: %s" % e)
        return 1
    except Exception as e:
        tracker.log("tray: could not start: %s: %s" % (type(e).__name__, str(e)[:200]))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
