import io
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401
sys.path.insert(0, os.path.join(HERE, "..", ".."))

import ctt_autostart  # noqa: E402
import install  # noqa: E402
import power  # noqa: E402
import statusline  # noqa: E402
import tracker  # noqa: E402
import tray  # noqa: E402


class FakeIcon(object):
    def __init__(self, name, image, title, menu):
        self.name, self.icon, self.title, self.menu = name, image, title, menu
        self.stopped = False
        self.notices = []
        self.menu_updates = 0

    def update_menu(self):
        self.menu_updates += 1

    def stop(self):
        self.stopped = True

    def notify(self, text, title=None):
        self.notices.append(text)


class FakePystray(object):
    class MenuItem(object):
        def __init__(self, text, action, default=False, enabled=True, checked=None):
            self.text, self.action, self.default, self.enabled, self.checked = text, action, default, enabled, checked
            # Real pystray counts a callback's arguments (defaults included) and raises ValueError on a mismatch.
            for fn, allowed in ((action, (0, 1, 2, 3)), (text, (0, 1)), (checked, (0, 1))):
                if callable(fn) and not isinstance(fn, type) and fn.__code__.co_argcount not in allowed:
                    raise ValueError(fn)
            if callable(action) and action.__code__.co_argcount == 3 and action.__defaults__:
                raise ValueError(action)

    class Menu(object):
        def __init__(self, *items):
            self.items = items

    Icon = FakeIcon


class TmpDirTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.home = os.path.join(self.dir, "home")
        os.makedirs(self.home)
        self.data = os.path.join(self.dir, "data")
        os.makedirs(self.data)
        patches = [
            (tracker, "DATA_DIR", self.data), (tracker, "CONFIG_PATH", os.path.join(self.data, "config.json")),
            (tracker, "STATE_PATH", os.path.join(self.data, "state.json")),
            (tracker, "UPDATE_PATH", os.path.join(self.data, "update.json")),
            (tracker, "LOG_PATH", os.path.join(self.data, "tracker.log")),
            (tracker, "UPLOADED_PATH", os.path.join(self.data, "uploaded.json")),
            (tracker, "LOCK_PATH", os.path.join(self.data, "sync.lock")),
            (tracker, "LIMITS_PATH", os.path.join(self.data, "limits.json")),
            (statusline, "DATA_DIR", self.data), (statusline, "LIMITS_PATH", os.path.join(self.data, "limits.json")),
            (statusline, "PAUSE_PATH", os.path.join(self.data, "paused")),
            (statusline, "LIVE_PATH", os.path.join(self.data, "live.json")),
            (statusline, "CONFIG_PATH", os.path.join(self.data, "config.json")),
            (statusline, "STATE_PATH", os.path.join(self.data, "state.json")),
            (ctt_autostart, "DATA_DIR", self.data), (ctt_autostart, "HOME", self.home),
            # signed out unless a test signs in: the PC's real ~/.claude.json is never read
            (tracker, "claude_json_paths", lambda: [os.path.join(self.home, ".claude.json")]),
            (statusline, "claude_json_paths", lambda: [os.path.join(self.home, ".claude.json")]),
        ]
        for obj, name, value in patches:
            p = mock.patch.object(obj, name, value)
            p.start()
            self.addCleanup(p.stop)
        env = mock.patch.dict(os.environ, {"APPDATA": os.path.join(self.home, "AppData", "Roaming"),
                                           "XDG_CONFIG_HOME": os.path.join(self.home, ".config"),
                                           "XDG_DATA_HOME": os.path.join(self.home, ".local", "share")})
        env.start()
        self.addCleanup(env.stop)
        tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "https://example.test", "key": "secret-key", "pc_name": "PC"})

    def pause(self):
        with open(statusline.PAUSE_PATH, "w") as f:
            f.write("1")

    def sign_in(self, uuid="u-1", email="alice@example.com"):
        tracker.save_json(os.path.join(self.home, ".claude.json"), {"oauthAccount": {"accountUuid": uuid, "emailAddress": email}})
        return tracker.account_hash()

    def limits(self, five=22.0, seven=40.0, now=None, account=None):
        now = now or time.time()
        tracker.save_json(statusline.LIMITS_PATH, {"account": account, "windows": {
            "five_hour": {"used_pct": five, "resets_at": int(now) + 3600},
            "seven_day": {"used_pct": seven, "resets_at": int(now) + 86400}}})


class StatusTest(unittest.TestCase):
    NOW = 1_000_000.0
    LIMITS = {"windows": {"five_hour": {"used_pct": 22.4, "resets_at": 1_003_600},
                          "seven_day": {"used_pct": 40.0, "resets_at": 1_050_000}}}

    def test_tooltip_text(self):
        claude = {"name": "Claude", "counts_down": False, "pct": {"five_hour": 22.4, "seven_day": 40.0}}
        codex = {"name": "Codex", "counts_down": True, "pct": {"five_hour": 19.0, "seven_day": 9.0}}
        none = {"name": "Claude", "counts_down": False, "pct": {}}
        text = lambda *tools: tray.status_text(list(tools), self.NOW - 12, False, self.NOW)  # noqa: E731
        self.assertEqual(text(claude), "Agent Token Tracker · 5h 22% · week 40% · synced 12s ago")
        self.assertEqual(text(none, codex), "Agent Token Tracker · 5h 81% left · week 91% left · synced 12s ago")
        both = text(claude, codex)
        self.assertEqual(both, "Agent Token Tracker · Claude 5h 22% week 40% · Codex 5h 81% left week 91% left · synced 12s ago")
        self.assertLess(len(both), 128)

    def test_paused_and_never_synced(self):
        self.assertEqual(tray.status_text([], 0, True, self.NOW), "Agent Token Tracker · paused · not synced yet")

    def test_expired_window_is_left_out(self):
        old = {"windows": {"five_hour": {"used_pct": 90, "resets_at": 999_000}}}
        self.assertIsNone(tray.limit_pct(old, "five_hour", self.NOW))
        self.assertEqual(tray.status_text([], self.NOW - 125, False, self.NOW), "Agent Token Tracker · synced 2m ago")

    def test_icon_colour_follows_five_hour_limit(self):
        self.assertEqual(tray.icon_color(None, False), "#1baf7a")
        self.assertEqual(tray.icon_color(69.9, False), "#1baf7a")
        self.assertEqual(tray.icon_color(70, False), tray.AMBER)
        self.assertEqual(tray.icon_color(90, False), tray.AMBER)
        self.assertEqual(tray.icon_color(90.1, False), "#eb6834")
        self.assertEqual(tray.icon_color(99, True), tray.GREY)

    def test_icon_colour_falls_back_to_weekly_without_five_hour(self):
        week = {"windows": {"seven_day": {"used_pct": 95.0, "resets_at": 1_050_000}}}
        p = tray.TrayApp.__new__(tray.TrayApp)
        p.limits = lambda: week
        p.now = lambda: self.NOW
        p.paused = lambda: False
        p.log_tools = lambda: []
        self.assertEqual(p.color(), "#eb6834")
        p.limits = lambda: self.LIMITS
        self.assertEqual(p.color(), "#1baf7a")
        p.log_tools = lambda: [{"name": "Codex", "counts_down": True, "pct": {"seven_day": 95.0}}]
        self.assertEqual(p.color(), "#eb6834")  # the tool nearest to its limit


class PauseFlagTest(TmpDirTest):
    def hook(self, event, tp="t.jsonl"):
        with mock.patch.object(tracker, "spawn_detached") as spawn, \
                mock.patch("sys.stdin", io.StringIO(json.dumps({"transcript_path": tp}))):
            tracker.run_hook(event)
        return spawn

    def test_hooks_spawn_when_not_paused(self):
        self.assertTrue(self.hook("session-end").called)
        self.assertTrue(self.hook("stop").called)

    def test_hook_input_is_utf8_where_python_reads_a_code_page(self):
        raw = json.dumps({"transcript_path": "C:/Users/Zo\u00eb/s.jsonl", "last_assistant_message": "\u201d"}, ensure_ascii=False)
        with mock.patch("sys.stdin", io.TextIOWrapper(io.BytesIO(raw.encode("utf-8")), encoding="cp1252")), \
                mock.patch.object(tracker, "spawn_detached") as spawn:
            tracker.run_hook("session-end")
        spawn.assert_called_once_with(["sync", "--session", "C:/Users/Zo\u00eb/s.jsonl", "--quiet"])

    def test_paused_hooks_upload_nothing(self):
        self.pause()
        self.assertFalse(self.hook("session-end").called)
        self.assertFalse(self.hook("stop").called)
        spawn = self.hook("session-start")  # the catch-up is skipped, the update check still runs
        self.assertEqual([c.args[0][0] for c in spawn.call_args_list], ["update"])

    def test_paused_status_line_does_not_upload(self):
        snap = {"windows": {"five_hour": {"used_pct": 5, "resets_at": 99999999999}}}
        spawn = mock.Mock()
        self.assertTrue(statusline.maybe_upload(snap, {"transcript_path": "x"}, 1000.0, spawn=spawn))
        os.remove(statusline.LIVE_PATH)
        self.pause()
        self.assertFalse(statusline.maybe_upload(snap, {"transcript_path": "x"}, 1000.0, spawn=spawn))
        self.assertEqual(spawn.call_count, 1)

    def test_paused_live_command_is_a_noop(self):
        self.pause()
        with mock.patch.object(tracker, "sync") as sync, mock.patch.object(tracker, "push_limits") as push:
            self.assertEqual(tracker.run_live(None, all_files=True), 0)
        self.assertFalse(sync.called or push.called)

    def test_live_all_syncs_every_transcript(self):
        with mock.patch.object(tracker, "all_transcripts", return_value=["a", "b"]), \
                mock.patch.object(tracker, "sync", return_value={}) as sync, \
                mock.patch.object(tracker, "push_limits", return_value=0):
            self.assertEqual(tracker.run_live(None, all_files=True), 0)
        self.assertEqual(sync.call_args.args[0], ["a", "b"])
        self.assertEqual(sync.call_args.kwargs["wait"], 0)

    def test_successful_upload_is_recorded(self):
        class Resp(object):
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def read(self):
                return b"{}"
        with mock.patch.object(tracker.urllib.request, "urlopen", return_value=Resp()):
            tracker.post(tracker.load_config(), {})
        self.assertGreater(tracker.load_json(tracker.UPLOADED_PATH, {})["at"], 0)


class HeadlessPowerStartTest(TmpDirTest):
    def start(self, free=True, platform="linux"):
        with mock.patch.object(tracker, "spawn_detached") as spawn, mock.patch("sys.stdin", io.StringIO("{}")), \
                mock.patch.object(sys, "platform", platform), \
                mock.patch.object(power, "loop_lock_free", return_value=free):
            tracker.run_hook("session-start")
        return [c.args[0] for c in spawn.call_args_list if c.args[0][0] == "power"]

    def test_spawns_when_the_lock_is_free(self):
        self.assertEqual(self.start(), [["power", "--loop", "--quiet"]])

    def test_nothing_when_the_lock_is_held(self):
        self.assertEqual(self.start(free=False), [])

    def test_spawns_on_macos_too(self):
        self.assertEqual(self.start(platform="darwin"), [["power", "--loop", "--quiet"]])

    def test_nothing_when_paused(self):
        self.pause()
        self.assertEqual(self.start(), [])

    def test_nothing_when_signed_out(self):
        tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "https://example.test", "pc_name": "PC"})
        self.assertEqual(self.start(), [])

    def test_a_probe_failure_never_fails_the_hook(self):
        with mock.patch.object(tracker, "spawn_detached"), mock.patch("sys.stdin", io.StringIO("{}")), \
                mock.patch.object(sys, "platform", "linux"), mock.patch.object(power, "loop_lock_free", side_effect=OSError("x")):
            self.assertEqual(tracker.run_hook("session-start"), 0)


HOLD_LOOP_LOCK = ("import sys; sys.path.insert(0, %r); import power\n"
                  "with power.loop_lock(sys.argv[1]) as got:\n"
                  "    print('held' if got else 'busy', flush=True)\n"
                  "    sys.stdin.readline()\n")


class HeadlessRespawnTest(TmpDirTest):
    def hook(self):
        with mock.patch.object(tracker, "spawn_detached") as spawn, mock.patch("sys.stdin", io.StringIO("{}")), \
                mock.patch.object(sys, "platform", "linux"):
            tracker.run_hook("session-start")
        return [c.args[0] for c in spawn.call_args_list if c.args[0][0] == "power"]

    def test_loop_lock_holder_exits_then_the_next_session_start_spawns_one_loop(self):
        proc = subprocess.Popen([sys.executable, "-c", HOLD_LOOP_LOCK % os.path.join(HERE, "..", "scripts"), self.data],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, universal_newlines=True)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.stdout.close)
        self.addCleanup(proc.stdin.close)
        self.assertEqual(proc.stdout.readline().strip(), "held")
        self.assertEqual(self.hook(), [])  # the old loop still holds the lock
        proc.stdin.close()
        proc.wait()
        self.assertEqual(self.hook(), [["power", "--loop", "--quiet"]])


class CodeChangedProbeTest(unittest.TestCase):
    def setUp(self):
        self.state = {"installed_hash": "h1"}
        self.new_script = ["/new/scripts/tracker.py"]
        for p in (mock.patch.object(tracker, "load_update_state", lambda: dict(self.state)),
                  mock.patch.object(tracker, "_new_version_script", lambda: self.new_script[0]),
                  mock.patch.object(tracker, "read_plugin_version", return_value="1.0.0")):
            p.start()
            self.addCleanup(p.stop)

    def stamps(self, values):
        """Makes os.stat give the next value for tracker.py and power.py (None: the file is missing)."""
        real = os.stat

        def stat(path, *a, **k):
            if os.path.basename(str(path)) in ("tracker.py", "power.py"):
                v = values["v"]
                if v is None:
                    raise FileNotFoundError(path)
                return types.SimpleNamespace(st_mtime_ns=v, st_size=1)
            return real(path, *a, **k)
        return mock.patch.object(tracker.os, "stat", stat)

    def test_true_once_the_version_changes(self):
        with mock.patch.object(tracker, "read_plugin_version", side_effect=["1.0.0", "1.0.0", "1.0.1"]):
            changed = tracker._code_changed_probe()
            self.assertFalse(changed())
            self.assertTrue(changed())

    def test_true_once_installed_hash_changes(self):
        changed = tracker._code_changed_probe()
        self.assertFalse(changed())  # the installer is running, nothing written yet
        self.state["installed_hash"] = "h2"
        self.assertTrue(changed())

    def test_installed_hash_change_waits_for_the_new_version_folder(self):
        changed = tracker._code_changed_probe()
        self.state["installed_hash"] = "h2"
        self.new_script[0] = None  # run_update wrote the hash, the folder is not there yet
        self.assertFalse(changed())
        self.assertFalse(changed())
        self.new_script[0] = "/new/scripts/tracker.py"
        self.assertTrue(changed())

    def test_installed_hash_from_none_is_a_change(self):
        self.state = {}
        changed = tracker._code_changed_probe()
        self.assertFalse(changed())
        self.state["installed_hash"] = "h1"
        self.assertTrue(changed())

    def test_installed_hash_to_none_is_not_a_change(self):
        changed = tracker._code_changed_probe()
        self.state = {}
        self.assertFalse(changed())

    def test_stamp_change_counts_only_when_stable_for_a_round(self):
        v = {"v": 1}
        with self.stamps(v):
            changed = tracker._code_changed_probe()
            self.assertFalse(changed())
            v["v"] = 2  # round N: the folder is being rewritten
            self.assertFalse(changed())
            v["v"] = 3  # round N+1: written again
            self.assertFalse(changed())
            self.assertTrue(changed())  # round N+2: same stamp as N+1

    def test_deleted_own_folder_is_not_a_change(self):
        v = {"v": 1}
        with self.stamps(v):
            changed = tracker._code_changed_probe()
            v["v"] = None
            self.assertFalse(changed())
            self.assertFalse(changed())
            self.state["installed_hash"] = "h2"
            self.assertTrue(changed())  # only the hash tells now


class RunPowerTest(TmpDirTest):
    def setUp(self):
        TmpDirTest.setUp(self)
        tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "https://example.test", "key": "k", "pc_name": "PC"})
        self.args = types.SimpleNamespace(quiet=True, once=False, loop=True)

    def run_power(self, why="code_changed"):
        with mock.patch.object(power, "run_loop", return_value=why) as loop, \
                mock.patch.object(tracker, "spawn_detached") as spawn:
            tracker.run_power(self.args)
        return loop, spawn

    def folders(self, new_exists, own_exists=False):
        root = os.path.join(self.dir, "cache")
        old = os.path.join(root, "1.0.0")
        os.makedirs(os.path.join(old, "scripts"))
        if new_exists:
            os.makedirs(os.path.join(root, "1.0.1", "scripts"))
            with open(os.path.join(root, "1.0.1", "scripts", "tracker.py"), "w") as f:
                f.write("")
        tracker.save_json(os.path.join(self.data, "marketplace", "plugin", ".claude-plugin", "plugin.json"), {"version": "1.0.1"})
        own = os.path.join(old, "scripts", "tracker.py")
        if own_exists:
            with open(own, "w") as f:
                f.write("")
        return root, own

    def test_code_change_spawns_one_loop_from_new_version_folder(self):
        root, own = self.folders(True)
        with mock.patch.object(tracker, "__file__", own):
            _, spawn = self.run_power()
        spawn.assert_called_once_with(["power", "--loop", "--quiet"], script=os.path.join(root, "1.0.1", "scripts", "tracker.py"))

    def test_code_change_spawns_from_own_file_without_new_folder(self):
        _, own = self.folders(False, True)
        with mock.patch.object(tracker, "__file__", own):
            _, spawn = self.run_power()
        spawn.assert_called_once_with(["power", "--loop", "--quiet"], script=None)

    def test_no_spawn_when_no_script_exists_to_start_from(self):
        _, own = self.folders(False)
        logged = []
        with mock.patch.object(tracker, "__file__", own), mock.patch.object(tracker, "log", logged.append):
            _, spawn = self.run_power()
        spawn.assert_not_called()
        self.assertEqual(logged, ["power collector not restarted: no script to start it from"])

    def test_no_spawn_when_the_loop_ends_for_another_reason(self):
        for why in ("stopped", "busy"):
            _, spawn = self.run_power(why)
            spawn.assert_not_called()

    def test_paused_callable_true_when_paused_or_key_removed(self):
        loop, _ = self.run_power("stopped")
        paused = loop.call_args.kwargs["paused"]
        self.assertFalse(paused())
        self.pause()
        self.assertTrue(paused())
        os.remove(statusline.PAUSE_PATH)
        self.assertFalse(paused())
        tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "https://example.test", "pc_name": "PC"})
        self.assertTrue(paused())  # key removed
        tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "https://example.test", "key": "k", "pc_name": "PC"})
        self.assertFalse(paused())  # key restored: sampling resumes without a restart

    def test_headless_passes_require_lock(self):
        loop, _ = self.run_power("stopped")
        self.assertIs(loop.call_args.kwargs["require_lock"], True)


class PowerSenderTest(TmpDirTest):
    def test_config_without_key_or_endpoint_keeps_the_chunk(self):
        send = tracker.power_sender({"endpoint": "https://x.test", "key": "k", "pc_name": "pc1"})
        for cfg in ({}, {"endpoint": "https://x.test"}, {"key": "k"}):
            tracker.save_json(tracker.CONFIG_PATH, cfg)
            with mock.patch.object(tracker, "post") as post:
                with self.assertRaises(RuntimeError) as cm:  # the loop logs it and keeps the buckets queued
                    send([{"a": 1}])
            self.assertNotIsInstance(cm.exception, KeyError)
            self.assertNotIsInstance(cm.exception, power.Rejected)
            post.assert_not_called()

    def test_rotated_key_is_used_on_next_send(self):
        tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "https://x.test", "key": "old", "pc_name": "pc1"})
        send = tracker.power_sender(tracker.load_config())

        class Resp(object):
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def read(self):
                return b"{}"
        with mock.patch.object(tracker.urllib.request, "urlopen", return_value=Resp()) as urlopen:
            send([{"a": 1}])
            tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "https://x.test", "key": "new", "pc_name": "pc1"})
            send([{"a": 1}])
        auth = [c.args[0].get_header("Authorization") for c in urlopen.call_args_list]
        self.assertEqual(auth, ["Bearer old", "Bearer new"])


class InstallPackagesPipTest(TmpDirTest):
    def runner(self, fail=()):
        calls = []

        def run(argv, timeout):
            calls.append(argv[1:])
            bad = any(f in argv for f in fail)
            return subprocess.CompletedProcess(argv, 1 if bad else 0, stdout=b"boom" if bad else b"")
        return calls, run

    def install(self, ready, fail=()):
        calls, run = self.runner(fail)
        with mock.patch.object(ctt_autostart, "_run", run), mock.patch.object(ctt_autostart, "venv_ready", return_value=ready), \
                mock.patch.object(ctt_autostart, "venv_python", return_value="/v/python"):
            return ctt_autostart.install_packages(), calls

    def test_ensurepip_runs_when_pip_is_missing_in_a_found_venv(self):
        err, calls = self.install(True, fail=("--version",))
        self.assertIsNone(err)
        self.assertEqual([c[:2] for c in calls][:3], [["-m", "pip"], ["-m", "ensurepip"], ["-m", "pip"]])
        self.assertIn("install", calls[2])
        self.assertIn("--prefer-binary", calls[2])  # Apple's Python 3.9 has a pip that else picks a package to compile, and fails

    def test_ensurepip_runs_when_pip_is_missing_in_a_created_venv(self):
        calls, run = self.runner(fail=("--version",))
        ready = iter([False, True, True, True, True])
        with mock.patch.object(ctt_autostart, "_run", run), mock.patch.object(ctt_autostart, "venv_ready", lambda: next(ready)), \
                mock.patch.object(ctt_autostart, "venv_python", return_value="/v/python"):
            self.assertIsNone(ctt_autostart.install_packages())
        self.assertEqual(calls[0][:2], [ "-m", "venv"])
        self.assertIn("ensurepip", calls[2])

    def test_no_ensurepip_gives_one_line(self):
        err, calls = self.install(True, fail=("--version", "ensurepip"))
        self.assertTrue(err.startswith("the venv has no pip and ensurepip failed: boom"))
        self.assertEqual(len(calls), 2)

    def test_pip_present_skips_ensurepip(self):
        err, calls = self.install(True)
        self.assertIsNone(err)
        self.assertFalse(any("ensurepip" in c for c in calls))

    def test_venv_that_cannot_be_created_keeps_its_line(self):
        calls, run = self.runner(fail=("venv",))
        with mock.patch.object(ctt_autostart, "_run", run), mock.patch.object(ctt_autostart, "venv_ready", return_value=False):
            self.assertTrue(ctt_autostart.install_packages().startswith("could not create the venv"))
        self.assertEqual(len(calls), 1)


class SingleInstanceTest(unittest.TestCase):
    def test_second_instance_cannot_take_the_port_and_reaches_the_first(self):
        first = tray.Instance(port=0)
        self.assertTrue(first.acquire())
        seen = []
        threading.Thread(target=first.serve, args=(lambda c: seen.append(c) or "opened",), daemon=True).start()
        second = tray.Instance(port=first.port)
        self.assertFalse(second.acquire())
        self.assertEqual(ctt_autostart.send_command("open", port=first.port), "opened")
        self.assertEqual(seen, ["open"])
        first.release()
        self.assertIsNone(ctt_autostart.send_command("open", port=first.port, timeout=0.5))
        again = tray.Instance(port=first.port)
        self.assertTrue(again.acquire())
        again.release()

    def test_a_stranger_without_the_hello_gets_nothing(self):
        inst = tray.Instance(port=0)
        inst.acquire()
        self.addCleanup(inst.release)
        called = []
        threading.Thread(target=inst.serve, args=(lambda c: called.append(c) or "x",), daemon=True).start()
        import socket
        with socket.create_connection(("127.0.0.1", inst.port), timeout=2) as c:
            c.sendall(b"GET / HTTP/1.1\n")
            self.assertEqual(c.recv(100).strip(), b"bad hello")
        self.assertEqual(called, [])


class OpenDashboardTest(unittest.TestCase):
    CFG = {"endpoint": "https://example.test/", "key": "secret-key"}

    def test_opens_with_a_one_time_code_and_never_the_key(self):
        opened = []
        url = tray.open_dashboard(self.CFG, open_url=opened.append, post=lambda ep, key: "CODE123")
        self.assertEqual(opened, ["https://example.test/auth/open?code=CODE123"])
        self.assertEqual(url, opened[0])
        self.assertNotIn("secret-key", url)

    def test_falls_back_to_the_plain_dashboard(self):
        opened = []

        def boom(ep, key):
            raise OSError("offline")
        with mock.patch.object(tray.tracker, "log"):
            tray.open_dashboard(self.CFG, open_url=opened.append, post=boom)
        self.assertEqual(opened, ["https://example.test/"])

    def test_no_key_opens_the_plain_dashboard(self):
        opened = []
        tray.open_dashboard({"endpoint": "https://example.test"}, open_url=opened.append, post=lambda *a: "X")
        self.assertEqual(opened, ["https://example.test/"])


class TrayAppTest(TmpDirTest):
    def app(self, **kw):
        kw.setdefault("pystray", FakePystray)
        kw.setdefault("instance", tray.Instance(port=0))
        kw.setdefault("make_img", lambda color: "img:" + color)
        kw.setdefault("self_path", os.path.join(self.dir, "tray.py"))
        if not os.path.exists(kw["self_path"]):
            with open(kw["self_path"], "w") as f:
                f.write("v1")
        app = tray.TrayApp(**kw)
        app.icon = FakeIcon("t", None, "", None)
        return app

    def test_start_power_runs_on_darwin_and_skips_missing_key(self):
        app = self.app()
        with mock.patch.object(threading, "Thread") as th:
            with mock.patch.object(sys, "platform", "darwin"):
                self.assertIsNotNone(app.start_power())
            th.reset_mock()
            tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "https://example.test", "pc_name": "PC"})
            with mock.patch.object(sys, "platform", "linux"):
                self.assertIsNone(app.start_power())  # no key
            th.assert_not_called()

    def test_start_power_runs_the_loop_with_the_stop_hooks(self):
        app = self.app()
        with mock.patch.object(threading, "Thread") as th, mock.patch.object(sys, "platform", "linux"):
            self.assertIsNotNone(app.start_power())
        kw = th.call_args.kwargs
        self.assertIs(kw["kwargs"]["stop"].__self__, app.stopping)
        self.assertEqual(kw["kwargs"]["sleep"], app.stopping.wait)
        self.assertTrue(kw["kwargs"]["wait_for_lock"])  # retries when a headless collector holds the lock
        self.assertTrue(kw["daemon"])
        th.return_value.start.assert_called_once()

    def test_power_sender_raises_while_paused_and_posts_otherwise(self):
        cfg = {"endpoint": "https://x.test", "key": "k", "pc_name": "pc1"}
        send = tracker.power_sender(cfg)
        with mock.patch.object(tracker, "post") as post, mock.patch.object(tracker, "load_config", return_value=cfg):
            with mock.patch.object(tracker, "is_paused", return_value=True):
                with self.assertRaises(RuntimeError):
                    send([{"a": 1}])
            post.assert_not_called()
            with mock.patch.object(tracker, "is_paused", return_value=False):
                send([{"a": 1}])
        args = post.call_args.args
        self.assertEqual(args[2], "/api/ingest/power")
        self.assertEqual(args[1]["pc"], "pc1")
        self.assertEqual(args[1]["buckets"], [{"a": 1}])

    def test_icon_changes_go_through_the_main_thread_dispatcher(self):
        calls = []
        app = self.app(on_main=lambda fn: calls.append(fn))
        app.refresh()
        self.assertEqual(len(calls), 1)
        self.assertEqual(app.icon.menu_updates, 0)  # nothing touched the icon yet
        calls.pop()()
        self.assertEqual(app.icon.menu_updates, 1)
        self.assertEqual(app.last_title, app.icon.title)
        app.tell("hi")
        self.assertEqual(app.icon.notices, [])
        calls.pop()()
        self.assertEqual(app.icon.notices, ["hi"])
        app.quit()
        self.assertFalse(app.icon.stopped)
        self.assertEqual(len(calls), 1)
        calls.pop()()
        self.assertTrue(app.icon.stopped)

    def test_on_main_hops_threads_only_on_macos(self):
        app = self.app()
        ran = []
        with mock.patch.object(tray.sys, "platform", "linux"):
            t = threading.Thread(target=app.on_main, args=(lambda: ran.append(1),))
            t.start()
            t.join()
        self.assertEqual(ran, [1])  # Windows/Linux call straight through, off-main too

    def test_menu_has_the_decided_items(self):
        app = self.app()
        p = mock.patch.object(tracker, "claude_dir", lambda: self.home)  # never this PC's own settings
        p.start()
        self.addCleanup(p.stop)
        labels = [l() if callable(l) else l for l, _, _ in app.menu_spec()]
        self.assertEqual(labels[1:], ["Open dashboard", "Sync now", "Pause tracking", "Start at login",
                                      "Upload chats", "Check for updates", "Quit tray (tracking waits until it runs again)"])
        self.assertTrue(labels[0].startswith("Agent Token Tracker"))
        spec = {(l if isinstance(l, str) else "title"): o for l, _, o in app.menu_spec()}
        self.assertTrue(spec["Open dashboard"]["default"])
        self.assertIn("checked", spec["Start at login"])
        self.assertIn("checked", spec["Upload chats"])
        tracker.save_json(os.path.join(self.home, "settings.json"), {"enabledPlugins": {"token-tracker@claude-token-tracker": True}})
        self.assertEqual(app.quit_label(), "Quit tray (tracking goes on)")

    def test_build_menu_makes_pystray_items(self):
        app = self.app()
        menu = app.build_menu()
        self.assertEqual(len(menu.items), 8)
        default = [i for i in menu.items if i.default]
        self.assertEqual(default[0].text, "Open dashboard")
        self.assertFalse(menu.items[0].enabled)
        self.assertFalse(menu.items[4].checked(None))

    def test_pause_and_resume_write_and_remove_the_flag(self):
        app = self.app()
        app.toggle_pause()
        self.assertTrue(statusline.is_paused())
        self.assertEqual(app.color(), tray.GREY)
        label = [l for l, _, _ in app.menu_spec() if callable(l)][1]()
        self.assertEqual(label, "Resume tracking")
        app.toggle_pause()
        self.assertFalse(statusline.is_paused())

    def test_tooltip_and_icon_follow_the_files(self):
        self.limits(five=75, seven=40)
        tracker.save_json(tracker.UPLOADED_PATH, {"at": time.time() - 30})
        app = self.app()
        self.assertEqual(app.color(), tray.AMBER)
        self.assertIn("5h 75% · week 40% · synced 30s ago", app.title())
        app.refresh()
        self.assertEqual(app.icon.icon, "img:" + tray.AMBER)
        self.assertIn("5h 75%", app.icon.title)

    def test_another_accounts_limits_show_no_numbers(self):
        mine = self.sign_in()
        self.limits(five=95, seven=40, account="someone-else")
        app = self.app()
        self.assertNotIn("5h", app.title())
        self.assertNotIn("week", app.title())
        self.assertEqual(app.color(), tray.GREEN)
        self.limits(five=95, seven=40, account=mine)
        self.assertIn("5h 95% · week 40%", app.title())
        self.assertEqual(app.color(), tray.ORANGE)

    def status(self):
        out = io.StringIO()
        with mock.patch("sys.stdout", out):
            self.assertEqual(tracker.main(["status"]), 0)
        return json.loads(out.getvalue())

    def test_status_ignores_another_accounts_limits(self):
        mine = self.sign_in()
        self.limits(account="someone-else")
        st = self.status()
        self.assertEqual((st["limits"], st["account"], st["account_changed"]), (None, mine[:8], True))
        self.assertNotIn("example.com", json.dumps(st))
        self.limits(account=mine)
        st = self.status()
        self.assertEqual((sorted(st["limits"]), st["account_changed"]), (["five_hour", "seven_day"], False))

    def test_background_sync_uses_live_and_the_menu_uses_sync(self):
        calls = []
        app = self.app(run_cmd=lambda args, timeout=300: calls.append(args) or (0, ""))
        self.assertTrue(app.do_sync())
        self.assertTrue(app.do_sync(explicit=True))
        self.assertEqual(calls, [["live", "--all", "--quiet"], ["sync", "--all", "--quiet"]])
        self.assertGreater(app.last_sync, 0)

    def test_failed_menu_sync_tells_the_user(self):
        app = self.app(run_cmd=lambda args, timeout=300: (1, "server refused"))
        self.assertFalse(app.do_sync(explicit=True))
        self.assertIn("server refused", app.icon.notices[0])

    def test_one_sync_at_a_time(self):
        app = self.app(run_cmd=lambda *a, **k: (0, ""))
        app.syncing.acquire()
        self.assertFalse(app.do_sync())

    def test_ipc_denies_menu_commands_without_the_debug_flag(self):
        app = self.app()
        self.assertEqual(app.handle_command("ping"), "pong")
        self.assertEqual(app.handle_command("pause"), "denied")
        self.assertFalse(statusline.is_paused())
        self.assertEqual(app.handle_command("bogus"), "denied")

    def test_ipc_opens_the_dashboard_without_giving_away_the_sign_in_code(self):
        app, started = self.app(), []
        app._thread = started.append
        with mock.patch.object(tray, "open_dashboard", return_value="https://example.test/auth/open?code=abc") as opened:
            self.assertEqual(app.handle_command("open"), "opened")
            opened.assert_not_called()  # the answer does not wait for the server: a second tray would ask again, up to 10 times
            started[0]()
        opened.assert_called_once_with()

    def test_ipc_drives_the_menu_with_the_debug_flag(self):
        app = self.app(debug_ipc=True, run_cmd=lambda *a, **k: (0, ""))
        self.assertEqual(app.handle_command("pause"), "paused")
        self.assertEqual(json.loads(app.handle_command("status"))["paused"], True)
        self.assertEqual(app.handle_command("pause"), "resumed")
        self.assertEqual(app.handle_command("sync"), "ok")
        self.assertEqual(app.handle_command("nope"), "unknown")

    def test_quit_releases_the_port_and_stops_the_icon(self):
        app = self.app()
        app.instance.acquire()
        icon = app.icon
        app.quit()
        self.assertTrue(icon.stopped)
        self.assertIsNone(app.instance.sock)
        self.assertTrue(app.stopping.is_set())

    def test_autostart_toggle_remembers_the_choice(self):
        app = self.app()
        with mock.patch.object(ctt_autostart, "platform_name", return_value="linux"), \
                mock.patch.object(ctt_autostart, "venv_python", return_value="/v/python"):
            app.toggle_autostart()
            self.assertTrue(app.autostart_on())
            self.assertTrue(tracker.load_config()["tray_autostart"])
            app.toggle_autostart()
            self.assertFalse(app.autostart_on())
            self.assertIs(tracker.load_config()["tray_autostart"], False)
        self.assertEqual(tracker.load_config()["key"], "secret-key")

    def test_looks_for_updates_by_itself_without_claude_code(self):
        run = mock.Mock(return_value=(0, ""))
        app, cfg = self.app(run_cmd=run), {"endpoint": "https://example.test", "key": "k", "pc_name": "PC"}
        for change, last, times in (({}, None, 1), ({}, time.time() - tracker.UPDATE_EVERY - 5, 1), ({}, time.time() - 60, 0),
                                    ({"auto_update": False}, None, 0), ({"key": None}, None, 0)):
            run.reset_mock()
            with mock.patch.object(tracker, "load_config", return_value=dict(cfg, **change)), \
                    mock.patch.object(tracker, "load_update_state", return_value={"last_update_check": last}):
                app.auto_update()
            self.assertEqual(run.call_count, times, (change, last))
        app.auto_update = mock.Mock()
        with mock.patch.object(tray, "REFRESH_EVERY", 0.01), mock.patch.object(tray, "UPDATE_AFTER", 0), mock.patch.object(app, "do_sync"):
            th = threading.Thread(target=app.loop, daemon=True)
            th.start()
            time.sleep(0.3)
            app.stopping.set()
            th.join(5)
        app.auto_update.assert_called_once()

    def test_restart_when_the_code_changes(self):
        path = os.path.join(self.dir, "tray.py")
        app = self.app(self_path=path)
        self.assertFalse(app.code_changed())
        time.sleep(0.02)
        with open(path, "w") as f:
            f.write("version 2 of the tray")
        self.assertTrue(app.code_changed())
        spawned = []
        app.instance.acquire()
        app.restart(spawn=spawned.append)
        self.assertEqual(len(spawned), 1)
        self.assertEqual(spawned[0][1], path)
        self.assertIsNone(app.instance.sock)  # the port is free for the new tray
        self.assertTrue(app.icon.stopped)
        app.restart(spawn=spawned.append)  # only once
        self.assertEqual(len(spawned), 1)

    def test_a_file_missing_during_an_update_is_not_a_change(self):
        path = os.path.join(self.dir, "tray.py")
        app = self.app(self_path=path)
        os.remove(path)
        self.assertFalse(app.code_changed())


class AutostartTest(TmpDirTest):
    def fake_python(self):
        return mock.patch.object(ctt_autostart, "venv_python", return_value=os.path.join(self.data, "venv", "py"))

    def test_windows_adds_and_removes_the_startup_shortcut(self):
        made = []

        def fake_lnk(path, target, args, cwd, desc=None, icon=None):
            made.append((path, target, args, cwd))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "w").close()
        with mock.patch.object(ctt_autostart, "platform_name", return_value="windows"), self.fake_python(), \
                mock.patch.object(ctt_autostart, "write_lnk", side_effect=fake_lnk):
            self.assertFalse(ctt_autostart.autostart_enabled())
            ctt_autostart.set_autostart(True)
            self.assertTrue(ctt_autostart.autostart_enabled())
            path, target, args, cwd = made[0]
            self.assertTrue(path.endswith(os.path.join("Startup", "Agent Token Tracker.lnk")))
            self.assertTrue(args.endswith('tray.py"'))
            self.assertEqual(cwd, self.data)
            ctt_autostart.write_manual_launcher()
            self.assertTrue(made[1][0].endswith(os.path.join("Programs", "Agent Token Tracker.lnk")))
            ctt_autostart.set_autostart(False)
            self.assertFalse(os.path.exists(made[0][0]))
            self.assertTrue(os.path.exists(made[1][0]))  # the Start Menu entry stays
            ctt_autostart.remove_entries()
            self.assertFalse(os.path.exists(made[1][0]))

    def test_entries_with_the_old_name_are_replaced(self):
        def fake_lnk(path, *_a, **_kw):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "w").close()
        with mock.patch.object(ctt_autostart, "platform_name", return_value="windows"), self.fake_python(), \
                mock.patch.object(ctt_autostart, "write_lnk", side_effect=fake_lnk):
            login, menu = ctt_autostart.autostart_paths()[0], ctt_autostart.manual_launcher_paths()[0]
            was_login, was_menu = (p.replace("Agent Token", "Claude Token") for p in (login, menu))
            fake_lnk(was_menu)
            ctt_autostart.refresh_entries()
            self.assertEqual([os.path.exists(p) for p in (was_menu, menu, login)], [False, True, False])  # start at login stays off
            fake_lnk(was_login)
            ctt_autostart.refresh_entries()
            self.assertEqual([os.path.exists(p) for p in (was_login, login)], [False, True])
            fake_lnk(was_login)
            fake_lnk(was_menu)
            ctt_autostart.remove_entries()
            self.assertEqual([os.path.exists(p) for p in (was_login, login, was_menu, menu)], [False] * 4)

    def test_a_new_entry_that_failed_keeps_the_old_one(self):
        with mock.patch.object(ctt_autostart, "platform_name", return_value="windows"), self.fake_python(), \
                mock.patch.object(ctt_autostart, "write_lnk"):
            old = ctt_autostart.autostart_paths()[0].replace("Agent Token", "Claude Token")
            os.makedirs(os.path.dirname(old), exist_ok=True)
            open(old, "w").close()
            ctt_autostart.refresh_entries()
            self.assertTrue(os.path.exists(old))

    @unittest.skipUnless(os.name == "nt", "WScript.Shell is Windows only")
    def test_windows_shortcut_really_points_at_pythonw_and_tray(self):
        lnk = os.path.join(self.dir, "t.lnk")
        ctt_autostart.write_lnk(lnk, sys.executable, '"C:\\a b\\tray.py"', self.data)
        info = ctt_autostart.read_lnk(lnk)
        self.assertEqual(os.path.normcase(info["target"]), os.path.normcase(sys.executable))
        self.assertEqual(info["args"], '"C:\\a b\\tray.py"')
        self.assertEqual(os.path.normcase(info["cwd"]), os.path.normcase(self.data))

    def test_macos_launch_agent_and_app_bundle(self):
        with mock.patch.object(ctt_autostart, "platform_name", return_value="macos"), self.fake_python(), \
                mock.patch.object(ctt_autostart, "sign_app_bundle", return_value=True), \
                mock.patch.object(ctt_autostart, "find_signing_identity", return_value="Developer ID Application: X (ABCDE12345)"):
            ctt_autostart.set_autostart(True)
            self.assertTrue(ctt_autostart.autostart_enabled())
            with open(ctt_autostart.launch_agent_path(), "rb") as f:
                agent = plistlib.load(f)
            self.assertEqual(agent["Label"], "com.mehdimamas.claude-token-tracker.tray")  # as released in 1.6: macOS keeps what a person switched off by it
            self.assertTrue(agent["RunAtLoad"])
            self.assertEqual(agent["KeepAlive"], {"SuccessfulExit": False})
            self.assertEqual(agent["ThrottleInterval"], 60)
            self.assertEqual(agent["ProgramArguments"][0], os.path.join(self.data, "venv", "py"))
            self.assertTrue(agent["ProgramArguments"][1].endswith("tray.py"))
            ctt_autostart.write_manual_launcher()
            app = ctt_autostart.app_bundle_path()
            with open(os.path.join(app, "Contents", "Info.plist"), "rb") as f:
                info = plistlib.load(f)
            self.assertEqual(info["CFBundleIdentifier"], "com.mehdimamas.claude-token-tracker.app")
            self.assertIs(info["LSUIElement"], True)
            exe = os.path.join(app, "Contents", "MacOS", info["CFBundleExecutable"])
            with open(exe) as f:
                text = f.read()
            self.assertTrue(text.startswith("#!/bin/sh"))
            self.assertIn(ctt_autostart.tray_shim_path(), text)
            with open(ctt_autostart.tray_shim_path()) as f:
                self.assertIn("tray.py", f.read())
            if os.name != "nt":
                self.assertTrue(os.access(exe, os.X_OK))
            self.assertTrue(app.startswith(os.path.join(self.home, "Applications")))
            ctt_autostart.set_autostart(False)
            self.assertFalse(os.path.exists(ctt_autostart.launch_agent_path()))
            ctt_autostart.remove_entries()
            self.assertFalse(os.path.exists(app))

    @unittest.skipUnless(sys.platform == "darwin", "plutil and xattr are macOS tools")
    def test_macos_files_lint_and_carry_no_quarantine(self):
        with mock.patch.object(ctt_autostart, "platform_name", return_value="macos"), self.fake_python(), \
                mock.patch.object(ctt_autostart, "sign_app_bundle", return_value=True), \
                mock.patch.object(ctt_autostart, "find_signing_identity", return_value="Developer ID Application: X (ABCDE12345)"):
            ctt_autostart.set_autostart(True)
            ctt_autostart.write_manual_launcher()
            for path in (ctt_autostart.launch_agent_path(),
                         os.path.join(ctt_autostart.app_bundle_path(), "Contents", "Info.plist")):
                r = subprocess.run(["plutil", "-lint", path], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                self.assertEqual(r.returncode, 0, r.stdout)
            for path in (ctt_autostart.app_bundle_path(), ctt_autostart.launch_agent_path(),
                         os.path.join(ctt_autostart.app_bundle_path(), "Contents", "MacOS", "claude-token-tracker-tray")):
                self.assertFalse(ctt_autostart.has_quarantine(path), path)

    def test_linux_desktop_entries(self):
        with mock.patch.object(ctt_autostart, "platform_name", return_value="linux"), self.fake_python():
            ctt_autostart.set_autostart(True)
            ctt_autostart.write_manual_launcher()
            with open(ctt_autostart.xdg_autostart_path()) as f:
                text = f.read()
            self.assertIn("Exec=", text)
            self.assertIn("tray.py", text)
            self.assertTrue(os.path.exists(ctt_autostart.xdg_launcher_path()))
            ctt_autostart.set_autostart(False)
            self.assertFalse(os.path.exists(ctt_autostart.xdg_autostart_path()))

    def test_refresh_only_rewrites_what_exists(self):
        with mock.patch.object(ctt_autostart, "platform_name", return_value="linux"), self.fake_python():
            ctt_autostart.refresh_entries()
            self.assertFalse(os.path.exists(ctt_autostart.xdg_autostart_path()))
            self.assertFalse(os.path.exists(ctt_autostart.xdg_launcher_path()))
            ctt_autostart.write_manual_launcher()
            ctt_autostart.refresh_entries()
            self.assertTrue(os.path.exists(ctt_autostart.xdg_launcher_path()))
            self.assertFalse(os.path.exists(ctt_autostart.xdg_autostart_path()))  # start at login stays off


SECURITY_OUT = (b'  1) AAAA "Apple Development: Someone (ABCDE12345)"\n'
                b'  2) BBBB "Developer ID Application: Some One (ABCDE12345)"\n     2 valid identities found\n')


class FakeRun(object):
    """Stands in for subprocess.run: records commands, answers per tool name."""

    def __init__(self, security=SECURITY_OUT, fail_sign=False, team=b"TeamIdentifier=ABCDE12345\n"):
        self.calls, self.security, self.fail_sign, self.team = [], security, fail_sign, team

    def __call__(self, cmd, **kw):
        self.calls.append(cmd)
        out, err, rc = b"", b"", 0
        if cmd[0] == "security":
            out = self.security
        elif "-dv" in cmd:
            err = self.team
        elif self.fail_sign and "-s" in cmd:
            err, rc = b"errSecInternalComponent", 1
        return types.SimpleNamespace(returncode=rc, stdout=out, stderr=err)


class SignAppBundleTest(unittest.TestCase):
    def sign(self, runner):
        with mock.patch.object(ctt_autostart.sys, "platform", "darwin"):
            ctt_autostart.sign_app_bundle("/x/App.app", runner=runner)

    def test_developer_id_preferred_over_apple_development(self):
        self.assertEqual(ctt_autostart.find_signing_identity(FakeRun()),
                         "Developer ID Application: Some One (ABCDE12345)")
        self.assertIsNone(ctt_autostart.find_signing_identity(FakeRun(security=b'  1) AAAA "Apple Development: S (X)"\n')))

    def test_signs_with_hardened_runtime_and_verifies(self):
        run = FakeRun()
        self.sign(run)
        sign = [c for c in run.calls if c[0] == "codesign"][0]
        self.assertEqual(sign[:6], ["codesign", "--force", "--options", "runtime", "--timestamp=none", "-s"])
        self.assertEqual(sign[6], "Developer ID Application: Some One (ABCDE12345)")
        self.assertIn(["codesign", "--verify", "--strict", "/x/App.app"], run.calls)
        self.assertIn(["codesign", "-dv", "/x/App.app"], run.calls)

    def test_no_identity_signs_ad_hoc_with_warning(self):
        run = FakeRun(security=b"     0 valid identities found\n")
        err = io.StringIO()
        with mock.patch.object(ctt_autostart.sys, "stderr", err):
            self.sign(run)
        self.assertIn(["codesign", "--force", "-s", "-", "/x/App.app"], run.calls)
        self.assertIn("signed ad-hoc: macOS permissions will not survive a rebuild", err.getvalue())

    def sign_capture(self, runner):
        err = io.StringIO()
        with mock.patch.object(ctt_autostart.sys, "stderr", err), mock.patch.object(ctt_autostart.sys, "platform", "darwin"):
            res = ctt_autostart.sign_app_bundle("/x/App.app", runner=runner)
        return res, err.getvalue()

    def test_team_parsed_from_identity(self):
        self.assertEqual(ctt_autostart.identity_team("Developer ID Application: A B (ABCDE12345)"), "ABCDE12345")
        self.assertIsNone(ctt_autostart.identity_team("Developer ID Application: A B"))

    def test_returns_true_when_developer_id_signed(self):
        self.assertIs(self.sign_capture(FakeRun())[0], True)

    def test_failure_returns_false_warns_and_does_not_fall_back_to_ad_hoc(self):
        run = FakeRun(fail_sign=True)
        res, err = self.sign_capture(run)
        self.assertIs(res, False)
        self.assertIn("errSecInternalComponent", err)
        self.assertIn("Always Allow", err)
        self.assertEqual(err.count("\n"), 1)
        self.assertFalse([c for c in run.calls if c[:4] == ["codesign", "--force", "-s", "-"]])

    def test_wrong_team_returns_false_with_warning(self):
        res, err = self.sign_capture(FakeRun(team=b"TeamIdentifier=OTHERTEAM1\n"))
        self.assertIs(res, False)
        self.assertIn("ABCDE12345", err)

    def test_noop_off_macos(self):
        run = FakeRun()
        with mock.patch.object(ctt_autostart.sys, "platform", "linux"):
            self.assertIsNone(ctt_autostart.sign_app_bundle("/x/App.app", runner=run))
        self.assertEqual(run.calls, [])

    @unittest.skipUnless(sys.platform == "darwin", "codesign is macOS only")
    def test_live_signing_when_developer_id_exists(self):
        if ctt_autostart.find_signing_identity() is None:
            self.skipTest("no Developer ID Application identity in the keychain")
        d = tempfile.mkdtemp()
        try:
            app = os.path.join(d, "T.app")
            os.makedirs(os.path.join(app, "Contents", "MacOS"))
            with open(os.path.join(app, "Contents", "Info.plist"), "wb") as f:
                plistlib.dump({"CFBundleIdentifier": "com.example.t", "CFBundleExecutable": "t",
                               "CFBundlePackageType": "APPL"}, f)
            with open(os.path.join(app, "Contents", "MacOS", "t"), "w") as f:
                f.write("#!/bin/sh\n")
            os.chmod(os.path.join(app, "Contents", "MacOS", "t"), 0o755)
            with mock.patch.object(ctt_autostart.sys, "stderr", io.StringIO()):
                ok = ctt_autostart.sign_app_bundle(app)
            if not ok:
                self.skipTest("keychain key not usable in this session (needs Always Allow once)")
        finally:
            shutil.rmtree(d, ignore_errors=True)


class RewriteBundleTest(TmpDirTest):
    def write(self, run):
        with mock.patch.object(ctt_autostart.sys, "platform", "darwin"), \
                mock.patch.object(ctt_autostart.sys, "stderr", io.StringIO()), \
                mock.patch.object(ctt_autostart, "venv_python", return_value=os.path.join(self.data, "venv", "py")):
            return ctt_autostart.write_app_bundle(runner=run)

    def test_unchanged_signed_bundle_is_not_rewritten(self):
        self.write(FakeRun())
        plist = os.path.join(ctt_autostart.app_bundle_path(), "Contents", "Info.plist")
        os.utime(plist, (1000, 1000))
        run = FakeRun()
        self.write(run)
        self.assertEqual(os.stat(plist).st_mtime, 1000)
        self.assertFalse([c for c in run.calls if "--force" in c])

    def test_changed_launcher_is_rewritten_and_resigned(self):
        self.write(FakeRun())
        exe = os.path.join(ctt_autostart.app_bundle_path(), "Contents", "MacOS", "claude-token-tracker-tray")
        with open(exe, "a") as f:
            f.write("# changed\n")
        run = FakeRun()
        self.write(run)
        with open(exe) as f:
            self.assertNotIn("# changed", f.read())
        self.assertTrue([c for c in run.calls if "--force" in c])

    def test_ad_hoc_bundle_is_replaced(self):
        self.write(FakeRun())
        run = FakeRun(team=b"TeamIdentifier=not set\n")
        self.write(run)
        self.assertTrue([c for c in run.calls if "--force" in c])

    def bundle_bytes(self):
        out = {}
        app = ctt_autostart.app_bundle_path()
        for root, _, files in os.walk(app):
            for n in files:
                full = os.path.join(root, n)
                with open(full, "rb") as f:
                    out[os.path.relpath(full, app)] = f.read()
        return out

    def write_as(self, py, run):
        with mock.patch.object(ctt_autostart.sys, "platform", "darwin"), \
                mock.patch.object(ctt_autostart.sys, "stderr", io.StringIO()) as err, \
                mock.patch.object(ctt_autostart, "venv_python", return_value=py):
            ctt_autostart.write_app_bundle(runner=run)
        return err.getvalue()

    def test_bundle_bytes_are_identical_across_plugin_versions(self):
        self.write_as("/cache/1.0/venv/py", FakeRun())
        first = self.bundle_bytes()
        run = FakeRun()
        self.write_as("/cache/2.0/venv/py", run)
        self.assertEqual(self.bundle_bytes(), first)
        self.assertFalse([c for c in run.calls if "--force" in c])

    def test_shim_holds_the_new_paths_and_is_executable(self):
        self.write_as("/cache/1.0/venv/py", FakeRun())
        self.write_as("/cache/2.0/venv/py", FakeRun())
        shim = ctt_autostart.tray_shim_path()
        self.assertEqual(shim, os.path.join(self.data, "tray-launch.sh"))
        with open(shim) as f:
            text = f.read()
        self.assertIn('cd "%s"' % self.data, text)
        self.assertIn('exec "/cache/2.0/venv/py"', text)
        self.assertNotIn("/cache/1.0", text)
        if os.name != "nt":  # Windows has no exec bit; the shim only runs on macOS
            self.assertTrue(os.stat(shim).st_mode & 0o100)
        exe = os.path.join(ctt_autostart.app_bundle_path(), "Contents", "MacOS", "claude-token-tracker-tray")
        with open(exe) as f:
            self.assertIn(shim, f.read())

    def test_failed_sign_keeps_the_old_bundle_and_leaves_no_temp_dirs(self):
        self.write_as("/cache/1.0/venv/py", FakeRun())
        exe = os.path.join(ctt_autostart.app_bundle_path(), "Contents", "MacOS", "claude-token-tracker-tray")
        with open(exe, "a") as f:
            f.write("# old\n")
        before = self.bundle_bytes()
        err = self.write_as("/cache/1.0/venv/py", FakeRun(fail_sign=True))
        self.assertEqual(self.bundle_bytes(), before)
        app = ctt_autostart.app_bundle_path()
        self.assertFalse(os.path.exists(app + ".new"))
        self.assertFalse(os.path.exists(app + ".old"))
        self.assertIn("kept the existing app bundle", err)

    def test_no_identity_signs_ad_hoc_in_place(self):
        run = FakeRun(security=b"     0 valid identities found\n")
        err = self.write_as("/cache/1.0/venv/py", run)
        self.assertTrue([c for c in run.calls if c[:4] == ["codesign", "--force", "-s", "-"]])
        self.assertIn("ad-hoc", err)
        app = ctt_autostart.app_bundle_path()
        self.assertTrue(os.path.isdir(app))
        self.assertFalse(os.path.exists(app + ".new"))

    def test_uninstall_removes_the_shim(self):
        self.write_as("/cache/1.0/venv/py", FakeRun())
        self.assertTrue(os.path.isfile(ctt_autostart.tray_shim_path()))
        with mock.patch.object(ctt_autostart, "platform_name", return_value="macos"):
            ctt_autostart.uninstall_tray(lambda: None)
        self.assertFalse(os.path.exists(ctt_autostart.tray_shim_path()))
        self.assertFalse(os.path.exists(ctt_autostart.app_bundle_path()))


class SetupFlowTest(TmpDirTest):
    def run_setup(self, cfg, err=None):
        saved = []
        started = []
        with mock.patch.object(ctt_autostart, "platform_name", return_value="linux"), \
                mock.patch.object(ctt_autostart, "venv_python", return_value="/v/python"), \
                mock.patch.object(ctt_autostart, "install_packages", return_value=err), \
                mock.patch.object(ctt_autostart, "write_icon_file"):
            result = ctt_autostart.finish_setup(cfg, lambda c: saved.append(dict(c)), lambda: started.append(1))
        return result, saved, started

    def test_first_setup_turns_start_at_login_on_and_starts_the_tray(self):
        (ok, line), saved, started = self.run_setup({"tray_error": "old"})
        self.assertTrue(ok)
        self.assertEqual(saved[-1]["tray_setup"], ctt_autostart.SETUP_VERSION)
        self.assertTrue(saved[-1]["tray_autostart"])
        self.assertNotIn("tray_error", saved[-1])
        with mock.patch.object(ctt_autostart, "platform_name", return_value="linux"):
            self.assertTrue(os.path.exists(ctt_autostart.xdg_autostart_path()))
        self.assertEqual(started, [1])

    def test_a_person_who_turned_start_at_login_off_keeps_it_off(self):
        (ok, line), saved, started = self.run_setup({"tray_autostart": False})
        self.assertTrue(ok)
        self.assertIs(saved[-1]["tray_autostart"], False)
        with mock.patch.object(ctt_autostart, "platform_name", return_value="linux"):
            self.assertFalse(os.path.exists(ctt_autostart.xdg_autostart_path()))

    def test_failed_install_prints_one_line_and_leaves_the_tray_off(self):
        (ok, line), saved, started = self.run_setup({}, err="pip install failed: no network")
        self.assertFalse(ok)
        self.assertIn("tray is off", line)
        self.assertIn("no network", line)
        self.assertNotIn("tray_setup", saved[-1])
        self.assertEqual(started, [])

    def test_needs_first_setup(self):
        self.assertTrue(ctt_autostart.needs_first_setup({}))
        self.assertFalse(ctt_autostart.needs_first_setup({"tray_setup": ctt_autostart.SETUP_VERSION}))
        self.assertFalse(ctt_autostart.needs_first_setup({"tray": False}))

    def args(self, **kw):
        base = dict(finish=False, background=False, no_tray=False, enable=False, uninstall=False)
        base.update(kw)
        return types.SimpleNamespace(**base)

    def test_no_tray_is_stored_and_blocks_setup(self):
        tracker.run_tray_setup(self.args(no_tray=True))
        self.assertIs(tracker.load_config()["tray"], False)
        with mock.patch.object(ctt_autostart, "finish_setup") as fin, mock.patch.object(tracker, "spawn_detached") as spawn:
            tracker.run_tray_setup(self.args(background=True))
        self.assertFalse(fin.called or spawn.called)
        with mock.patch.object(tracker, "spawn_detached") as spawn:
            tracker.run_tray_setup(self.args(enable=True, background=True))
        self.assertTrue(spawn.called)
        self.assertNotIn("tray", tracker.load_config())

    def test_an_uninstall_by_an_older_install_py_takes_the_key_too(self):
        tracker.save_json(tracker.CONFIG_PATH, {"endpoint": "http://one", "key": "k", "pc_name": "pc"})
        with mock.patch.object(ctt_autostart, "uninstall_tray"):
            tracker.run_tray_setup(self.args(uninstall=True))
        self.assertEqual(tracker.load_json(tracker.CONFIG_PATH, {}), {"endpoint": "http://one", "pc_name": "pc"})

    def test_no_tray_also_takes_away_an_icon_that_is_there(self):
        for there in (True, False):
            with self.subTest(there), mock.patch.object(ctt_autostart, "venv_ready", return_value=there), \
                    mock.patch.object(ctt_autostart, "uninstall_tray") as gone:
                tracker.run_tray_setup(self.args(no_tray=True))
                self.assertEqual(gone.called, there)
                self.assertIs(tracker.load_config()["tray"], False)

    def test_no_tray_is_remembered_by_the_next_install(self):
        def runs_setup(command):
            with mock.patch.object(ctt_autostart, "finish_setup", return_value=(True, "tray set up")) as finish, \
                    mock.patch.object(install.subprocess, "call", lambda cmd, **kw: tracker.main(cmd[2:])), \
                    mock.patch.object(tracker, "_verbose", False), mock.patch("builtins.print") as said:
                command()
            return finish.called, said.call_args[0][0]

        def again(*argv):
            return lambda: install.setup_tray("tracker.py", install.parse_args(argv))
        off = "Tray icon is off (--no-tray). Turn it on with: tracker.py tray-setup --enable"
        for before in ({}, {"tray_setup": ctt_autostart.SETUP_VERSION}):  # also when it had been set up before
            with self.subTest(before):
                tracker.save_json(tracker.CONFIG_PATH, before)
                self.assertEqual(runs_setup(again()), (True, "tray set up"))
                self.assertFalse(runs_setup(again("--no-tray"))[0])
                for argv in ((), ("--tray-background",)):
                    self.assertEqual(runs_setup(again(*argv)), (False, off))
                self.assertEqual(runs_setup(lambda: tracker.main(off.split("tracker.py ")[1].split())), (True, "tray set up"))
                self.assertEqual(runs_setup(again()), (True, "tray set up"))

    def test_update_runs_the_slow_part_detached(self):
        with mock.patch.object(tracker, "spawn_detached") as spawn, mock.patch.object(ctt_autostart, "finish_setup") as fin:
            tracker.run_tray_setup(self.args(background=True))
        spawn.assert_called_once_with(["tray-setup", "--finish", "--quiet"])
        self.assertFalse(fin.called)

    def test_a_move_or_an_uninstall_while_pip_runs_stays(self):
        old = {"endpoint": "https://example.test", "key": "secret-key", "pc_name": "PC", "tray_error": "old"}
        done = {"tray_setup": ctt_autostart.SETUP_VERSION, "tray_autostart": True}
        for meanwhile in ({"endpoint": "https://example.test", "pc_name": "PC"}, {"endpoint": "https://two.test", "key": "k2", "pc_name": "laptop"}):
            for problem, tray_keys in ((None, done), ("pip install failed", {"tray_error": "pip install failed"})):
                def pip():
                    tracker.save_json(tracker.CONFIG_PATH, meanwhile)
                    return problem
                tracker.save_json(tracker.CONFIG_PATH, old)
                with self.subTest(meanwhile, problem=problem), mock.patch.object(ctt_autostart, "platform_name", return_value="linux"), \
                        mock.patch.object(ctt_autostart, "install_packages", pip), mock.patch.object(ctt_autostart, "write_icon_file"), \
                        mock.patch.object(ctt_autostart, "start_tray"):
                    tracker.run_tray_setup(self.args(finish=True))
                    self.assertEqual(tracker.load_json(tracker.CONFIG_PATH, {}), dict(meanwhile, **tray_keys))

    def test_later_updates_only_refresh_files(self):
        cfg = tracker.load_config()
        cfg["tray_setup"] = ctt_autostart.SETUP_VERSION
        tracker.save_json(tracker.CONFIG_PATH, cfg)
        with mock.patch.object(tracker, "spawn_detached") as spawn, mock.patch.object(ctt_autostart, "finish_setup") as fin, \
                mock.patch.object(ctt_autostart, "venv_ready", return_value=True), \
                mock.patch.object(ctt_autostart, "refresh_entries") as refresh:
            tracker.run_tray_setup(self.args(background=True))
        self.assertFalse(spawn.called or fin.called)
        self.assertTrue(refresh.called)

    def test_uninstall_stops_the_tray_and_removes_everything(self):
        os.makedirs(os.path.join(self.data, "venv"))
        with mock.patch.object(ctt_autostart, "platform_name", return_value="linux"), \
                mock.patch.object(ctt_autostart, "send_command") as send, mock.patch.object(tracker.time, "sleep"):
            ctt_autostart.write_manual_launcher()
            ctt_autostart.set_autostart(True)
            tracker.run_tray_setup(self.args(uninstall=True))
            self.assertFalse(os.path.exists(ctt_autostart.xdg_autostart_path()))
            self.assertFalse(os.path.exists(ctt_autostart.xdg_launcher_path()))
        send.assert_called_with("quit")
        self.assertFalse(os.path.exists(os.path.join(self.data, "venv")))


class RealInstallGuardTest(unittest.TestCase):
    def test_writes_under_the_real_home_fail_but_temp_dirs_pass(self):
        real = os.path.join(os.path.expanduser("~"), ".ctt-guard-probe", "x")
        with self.assertRaises(RuntimeError):
            ctt_autostart._guard(real)
        with self.assertRaises(RuntimeError):
            ctt_autostart._write_text(real, "x")
        self.assertFalse(os.path.exists(os.path.dirname(real)))
        ctt_autostart._guard(os.path.join(tempfile.gettempdir(), "ctt-ok", "x"))


class TrayPowerTest(TmpDirTest):
    def test_tray_run_loop_gets_no_paused_or_require_lock(self):
        app = TrayAppTest.app(self)
        with mock.patch.object(threading, "Thread") as th, mock.patch.object(sys, "platform", "linux"):
            self.assertIsNotNone(app.start_power())
        kw = th.call_args.kwargs["kwargs"]
        self.assertNotIn("paused", kw)
        self.assertNotIn("require_lock", kw)


if __name__ == "__main__":
    unittest.main()
