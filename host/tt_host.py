#!/usr/bin/env python3
"""Runs the token tracker on this PC: PostgreSQL and the dashboard, both on 127.0.0.1 only, plus nightly backups.

  python tt_host.py init       create the database folder and its password (keeps what exists)
  python tt_host.py run        start both, restart what crashes, back up once a day (one copy at a time)
  python tt_host.py stop       stop a running host cleanly
  python tt_host.py status     what is running
  python tt_host.py backup     one backup now
  python tt_host.py autostart on|off   start at sign-in (user scope, no admin)
  python tt_host.py expose on|off      open it to this person's own Tailscale devices (tailscale serve, never funnel)

Python 3.8+ standard library only. Everything lives in one folder, TT_HOST_DIR or the per-user data folder:
pg/ (PostgreSQL), app/ (the built dashboard), node/ (optional), data/, backups/, host.json, pg.pw.
"""
import argparse
import datetime
import http.client
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import sys
import time

WIN = os.name == "nt"
EXE = ".exe" if WIN else ""
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if WIN else 0
DEFAULTS = {"pg_port": 47331, "app_port": 47330, "control_port": 47332, "serve_port": 47330, "keep_backups": 7, "backup_copy_to": None}
HELLO = b"tt-host/1"
BACKUP_EVERY = 24 * 3600
LOG_MAX = 2_000_000
NAME = "Token Tracker Host"


def default_root():
    if os.environ.get("TT_HOST_DIR"):
        return os.environ["TT_HOST_DIR"]
    if WIN:
        return os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~\\AppData\\Local"), "TokenTrackerHost")
    if sys.platform == "darwin":
        return os.path.expanduser("~/Library/Application Support/TokenTrackerHost")
    return os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"), "token-tracker-host")


class HostError(Exception):
    pass


class Host:
    def __init__(self, root=None):
        self.root = os.path.abspath(root or default_root())
        self.cfg = dict(DEFAULTS, **self._read_json("host.json"))
        self.app = None

    # ---- files

    def path(self, *parts):
        return os.path.join(self.root, *parts)

    def _read_json(self, name):
        try:
            with open(self.path(name), encoding="utf-8") as f:
                value = json.load(f)
            return value if isinstance(value, dict) else {}
        except FileNotFoundError:
            return {}
        except ValueError as e:
            raise HostError("%s is not valid JSON: %s" % (self.path(name), e))

    def log(self, text):
        line = "%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), text)
        p = self.path("host.log")
        try:
            if os.path.exists(p) and os.path.getsize(p) > LOG_MAX:
                os.replace(p, p + ".1")
            with open(p, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except OSError:
            pass
        if sys.stdout:  # pythonw has none
            print(line, flush=True)

    # ---- PostgreSQL

    def pg(self, tool):
        for base in (self.path("pg", "pgsql", "bin"), self.path("pg", "bin")):
            p = os.path.join(base, tool + EXE)
            if os.path.isfile(p):
                return p
        raise HostError("PostgreSQL is not installed in %s" % self.path("pg"))

    def password(self):
        with open(self.path("pg.pw"), encoding="ascii") as f:
            return f.read().strip()

    def pg_env(self, db="tracker"):
        return dict(os.environ, PGHOST="127.0.0.1", PGPORT=str(self.cfg["pg_port"]), PGUSER="tracker", PGPASSWORD=self.password(),
                    PGDATABASE=db, PGCONNECT_TIMEOUT="10")

    def call(self, args, env=None, timeout=120):
        """Runs a command and returns (code, output). Output goes to a file: a server started by pg_ctl would keep a pipe open."""
        # a file of its own per call: two host commands at once must not read each other's answer
        with tempfile.TemporaryFile() as f:
            code = subprocess.run(args, env=env, stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, timeout=timeout,
                                  creationflags=NO_WINDOW).returncode
            f.seek(0)
            return code, f.read().decode("utf-8", "replace").strip()

    def sql(self, text, db="tracker"):
        code, out = self.call([self.pg("psql"), "-w", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", text], self.pg_env(db))
        if code:
            raise HostError("database command failed: %s" % out[-300:])
        return out

    def init(self):
        os.makedirs(self.root, exist_ok=True)
        if not WIN:
            os.chmod(self.root, 0o700)
        data = self.path("data")
        if not os.path.isfile(os.path.join(data, "PG_VERSION")):
            if not os.path.isfile(self.path("pg.pw")):
                fd = os.open(self.path("pg.pw"), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w") as f:
                    f.write(secrets.token_urlsafe(32))
            code, out = self.call([self.pg("initdb"), "-D", data, "-U", "tracker", "--pwfile=" + self.path("pg.pw"), "-A", "scram-sha-256",
                                   "-E", "UTF8", "--locale=C", "--no-instructions"], timeout=300)
            if code:
                raise HostError("could not create the database: %s" % out[-500:])
        self.start_pg()
        if self.sql("select count(*) from pg_database where datname = 'tracker'", "postgres") == "0":
            # Text sorts as in the hosted database (en_US); Windows has no such system locale, so ICU does it.
            self.sql("create database tracker template template0 locale_provider icu icu_locale 'en-US'", "postgres")

    def pg_running(self):
        code, _ = self.call([self.pg("pg_ctl"), "-D", self.path("data"), "status"])
        return code == 0

    def start_pg(self):
        if self.pg_running():
            return False
        # UTC as in the hosted database: some queries cut days in the server's zone.
        # Settings on the command line, so the port and the loopback-only address always follow host.json.
        opts = "-c listen_addresses=127.0.0.1 -c port=%d -c timezone=UTC -c log_timezone=UTC -c max_connections=30 -c shared_buffers=256MB -c work_mem=16MB" % self.cfg["pg_port"]
        if not WIN:
            opts += " -c unix_socket_directories=''"
        code, out = self.call([self.pg("pg_ctl"), "-D", self.path("data"), "-l", self.path("pg.log"), "-w", "-t", "90", "-o", opts, "start"], timeout=120)
        if code:
            raise HostError("PostgreSQL did not start: %s (see pg.log)" % out[-300:])
        return True

    def stop_pg(self):
        if self.pg_running():
            self.call([self.pg("pg_ctl"), "-D", self.path("data"), "-m", "fast", "-w", "-t", "60", "stop"], timeout=90)

    # ---- dashboard

    def node(self):
        for p in (self.path("node", "node.exe"), self.path("node", "bin", "node")):
            if os.path.isfile(p):
                return p
        found = shutil.which("node")
        if not found:
            raise HostError("Node.js is not installed")
        return found

    def app_env(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("PG", "POSTGRES", "VERCEL", "DATABASE_"))}
        env.update(NODE_ENV="production", HOSTNAME="127.0.0.1", PORT=str(self.cfg["app_port"]), TT_LOCAL_HOST="1",
                   DATABASE_URL="postgresql://tracker:%s@127.0.0.1:%d/tracker" % (self.password(), self.cfg["pg_port"]))
        env.pop("TRACKER_KEYS", None)  # logins are the people table's
        return env

    def start_app(self):
        server = self.path("app", "server.js")
        if not os.path.isfile(server):
            raise HostError("the dashboard is not installed in %s" % self.path("app"))
        p = self.path("app.log")
        if os.path.exists(p) and os.path.getsize(p) > LOG_MAX:
            os.replace(p, p + ".1")
        with open(p, "ab") as log:
            self.app = subprocess.Popen([self.node(), server], cwd=self.path("app"), env=self.app_env(), stdin=subprocess.DEVNULL,
                                        stdout=log, stderr=subprocess.STDOUT, creationflags=NO_WINDOW)

    def app_ok(self, timeout=10):
        """The sign-in page answers. 401 or 200 from whoami both mean the server is up."""
        c = http.client.HTTPConnection("127.0.0.1", self.cfg["app_port"], timeout=timeout)
        try:
            c.request("GET", "/api/whoami")
            return c.getresponse().status in (200, 401)
        except (OSError, http.client.HTTPException):
            return False
        finally:
            c.close()

    def stop_app(self):
        if self.app and self.app.poll() is None:
            self.app.terminate()
            try:
                self.app.wait(15)
            except subprocess.TimeoutExpired:
                self.app.kill()
                self.app.wait(5)
        self.app = None

    # ---- backups

    def backups(self):
        d = self.path("backups")
        return sorted(f for f in (os.listdir(d) if os.path.isdir(d) else []) if re.fullmatch(r"tracker-\d{8}-\d{6}\.dump", f))

    def backup_due(self, now=None):
        have = self.backups()
        return not have or (now or time.time()) - os.path.getmtime(self.path("backups", have[-1])) >= BACKUP_EVERY

    def backup(self):
        """One dump, checked for readability before older ones go. An unreadable dump never replaces a good one."""
        os.makedirs(self.path("backups"), exist_ok=True)
        name = "tracker-%s.dump" % datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        tmp, final = self.path("backups", name + ".part"), self.path("backups", name)
        try:
            # A restore must not bring back a revoked view key or its browser sessions.
            args = [self.pg("pg_dump"), "-w", "-Fc", "--no-owner", "--no-acl",
                    "--exclude-table-data=public.view_keys", "--exclude-table-data=public.view_sessions", "-f", tmp]
            code, out = self.call(args, self.pg_env(), timeout=1800)
            if not code:
                code, out = self.call([self.pg("pg_restore"), "-l", tmp], timeout=120)
            if code:
                raise HostError("backup failed: %s" % out[-300:])
            os.replace(tmp, final)
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
        for old in self.backups()[:-max(1, int(self.cfg["keep_backups"]))]:
            os.remove(self.path("backups", old))
        target = self.cfg.get("backup_copy_to")
        if target:
            try:
                os.makedirs(target, exist_ok=True)
                shutil.copyfile(final, os.path.join(target, name + ".part"))
                os.replace(os.path.join(target, name + ".part"), os.path.join(target, name))
            except OSError as e:
                self.log("backup kept here, but the second copy failed: %s" % e)
        return final

    # ---- run, stop, status

    def control(self, word):
        """Asks a running host; None when there is none."""
        try:
            with socket.create_connection(("127.0.0.1", self.cfg["control_port"]), timeout=3) as s:
                s.sendall(word + b" " + self.password().encode() + b"\n")
                s.settimeout(3)
                reply = s.recv(64)
        except OSError:
            return None
        return reply if reply.startswith(HELLO) else None

    def run(self):
        lock = socket.socket()
        if WIN:
            lock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            lock.bind(("127.0.0.1", self.cfg["control_port"]))
        except OSError:
            print("Already running." if self.control(b"ping") else "Port %d is in use by another program." % self.cfg["control_port"])
            return 0 if self.control(b"ping") else 1
        lock.listen(4)
        lock.settimeout(5)
        fails, next_try, next_check, next_backup, bad = 0, 0.0, 0.0, time.time() + 300, 0
        started = 0.0
        self.log("host started")
        try:
            while True:
                now = time.time()
                if now >= next_try:
                    try:
                        if self.start_pg():
                            self.log("PostgreSQL started on port %d" % self.cfg["pg_port"])
                        if self.app is None or self.app.poll() is not None:
                            if self.app is not None:
                                code, self.app = self.app.returncode, None
                                if now - started < 60:  # a crash loop slows down instead of spinning
                                    raise HostError("dashboard exited after %d s (exit %s), see app.log" % (now - started, code))
                                self.log("dashboard stopped by itself (exit %s), starting it again" % code)
                            self.start_app()
                            started = now
                            self.log("dashboard started on http://127.0.0.1:%d" % self.cfg["app_port"])
                            next_check, bad = now + 30, 0
                        elif now >= next_check:
                            next_check = now + 30
                            bad = 0 if self.app_ok() else bad + 1
                            if bad >= 4:
                                self.log("dashboard has not answered for 2 minutes, restarting it")
                                self.stop_app()
                                continue
                            if bad == 0:
                                fails = 0
                        next_try = now + 15
                    except (HostError, OSError, subprocess.SubprocessError) as e:
                        fails += 1
                        next_try = now + min(300, 5 * 2 ** min(fails, 6))
                        self.log("start failed (try %d): %s" % (fails, e))
                if now >= next_backup:
                    next_backup = now + 3600
                    if self.backup_due(now):
                        try:
                            self.log("backup written: %s" % os.path.basename(self.backup()))
                        except (HostError, OSError, subprocess.SubprocessError) as e:
                            self.log(str(e))
                try:
                    conn, _ = lock.accept()
                except socket.timeout:
                    continue
                with conn:
                    conn.settimeout(3)
                    try:
                        word, _, key = conn.recv(256).strip().partition(b" ")
                        if not secrets.compare_digest(key, self.password().encode()):
                            continue
                        conn.sendall(HELLO + b" ok\n")
                    except OSError:
                        continue
                if word == b"stop":
                    return 0
        except KeyboardInterrupt:
            return 0
        finally:
            self.stop_app()
            self.stop_pg()
            self.log("host stopped")
            lock.close()

    def status(self):
        have = self.backups()
        return {"folder": self.root, "running": bool(self.control(b"ping")), "database": self.pg_running(), "dashboard": self.app_ok(5),
                "address": "http://127.0.0.1:%d" % self.cfg["app_port"], "backups": len(have), "last_backup": have[-1] if have else None,
                "starts_at_sign_in": os.path.exists(self.autostart_path())}

    # ---- sign-in start and Tailscale

    def autostart_path(self):
        if WIN:
            return os.path.join(os.environ["APPDATA"], "Microsoft", "Windows", "Start Menu", "Programs", "Startup", NAME + ".lnk")
        if sys.platform == "darwin":
            return os.path.expanduser("~/Library/LaunchAgents/com.mehdimamas.token-tracker.host.plist")
        return os.path.expanduser("~/.config/autostart/token-tracker-host.desktop")

    def autostart(self, on):
        p, script = self.autostart_path(), os.path.abspath(__file__)
        if not on:
            if os.path.exists(p):
                os.remove(p)
            return
        os.makedirs(os.path.dirname(p), exist_ok=True)
        if WIN:
            pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
            env = dict(os.environ, TT_LNK=p, TT_EXE=pyw if os.path.isfile(pyw) else sys.executable, TT_ARGS='"%s" run' % script, TT_CWD=self.root)
            ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TT_LNK);$s.TargetPath=$env:TT_EXE;"
                  "$s.Arguments=$env:TT_ARGS;$s.WorkingDirectory=$env:TT_CWD;$s.Save()")
            code, out = self.call(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], env)
            if code or not os.path.exists(p):
                raise HostError("could not add the sign-in shortcut: %s" % out[-200:])
        elif sys.platform == "darwin":
            import plistlib
            with open(p, "wb") as f:
                plistlib.dump({"Label": "com.mehdimamas.token-tracker.host", "ProgramArguments": [sys.executable, script, "run"],
                               "RunAtLoad": True, "KeepAlive": {"SuccessfulExit": False}}, f)
        else:
            with open(p, "w", encoding="utf-8") as f:
                f.write('[Desktop Entry]\nType=Application\nName=%s\nExec="%s" "%s" run\n' % (NAME, sys.executable, script))

    def expose(self, on):
        ts = shutil.which("tailscale") or next((p for p in (r"C:\Program Files\Tailscale\tailscale.exe",
                                                            "/Applications/Tailscale.app/Contents/MacOS/Tailscale") if os.path.isfile(p)), None)
        if not ts:
            raise HostError("Tailscale is not installed")
        port = "--https=%d" % self.cfg["serve_port"]
        args = [ts, "serve", "--bg", port, "http://127.0.0.1:%d" % self.cfg["app_port"]] if on else [ts, "serve", port, "off"]
        code, out = self.call(args, timeout=60)
        if code:
            raise HostError("tailscale serve failed: %s" % out[-300:])
        return out


def main(argv=None):
    ap = argparse.ArgumentParser(prog="tt_host.py", description="Token tracker host")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for c in ("init", "run", "stop", "status", "backup"):
        sub.add_parser(c)
    for c in ("autostart", "expose"):
        sub.add_parser(c).add_argument("state", choices=("on", "off"))
    a = ap.parse_args(argv)
    try:
        h = Host()
        if a.cmd == "init":
            h.init()
            print("Database ready in %s" % h.root)
        elif a.cmd == "run":
            return h.run()
        elif a.cmd == "stop":
            if not h.control(b"stop"):
                print("Not running.")
                return 0
            for _ in range(90):
                time.sleep(1)
                if not h.control(b"ping") and not h.pg_running():
                    print("Stopped.")
                    return 0
            print("Still stopping, see host.log")
            return 1
        elif a.cmd == "status":
            print(json.dumps(h.status(), indent=2))
        elif a.cmd == "backup":
            print(h.backup())
        elif a.cmd == "autostart":
            h.autostart(a.state == "on")
            print("Start at sign-in: %s" % a.state)
        elif a.cmd == "expose":
            print(h.expose(a.state == "on"))
        return 0
    except (HostError, OSError, subprocess.SubprocessError) as e:
        print("Error: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
