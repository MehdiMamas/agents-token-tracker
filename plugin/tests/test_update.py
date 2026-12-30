import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401
sys.path.insert(0, os.path.join(HERE, "..", ".."))

import tracker  # noqa: E402
import power  # noqa: E402
import install  # noqa: E402


class UpdateTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        for name, value in (("DATA_DIR", self.dir), ("CONFIG_PATH", os.path.join(self.dir, "config.json")),
                            ("STATE_PATH", os.path.join(self.dir, "state.json")),
                            ("UPDATE_PATH", os.path.join(self.dir, "update.json")),
                            ("LOG_PATH", os.path.join(self.dir, "tracker.log")),
                            ("INSTALL_PATH", os.path.join(self.dir, "install.py"))):
            p = mock.patch.object(tracker, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.cfg = {"endpoint": "https://example.test", "key": "secret-key", "pc_name": "PC"}
        self.write_cfg(self.cfg)

    def write_cfg(self, cfg):
        tracker.save_json(tracker.CONFIG_PATH, cfg)

    def get(self, hash_="h2"):
        def fake(cfg, path):
            if path == "/api/plugin-version":
                return json.dumps({"version": "1.3.0", "hash": hash_}).encode()
            return b"def main():\n    pass\n"
        return mock.patch.object(tracker, "http_get", side_effect=fake)

    def test_check_reports_available_without_installing(self):
        with self.get(), mock.patch.object(tracker.subprocess, "run") as run:
            ok, msg = tracker.run_update(check_only=True)
        self.assertTrue(ok)
        self.assertIn("update available", msg)
        run.assert_not_called()

    def test_up_to_date_when_hash_matches(self):
        tracker.save_json(tracker.STATE_PATH, {"installed_hash": "h2"})
        with self.get(), mock.patch.object(tracker.subprocess, "run") as run:
            ok, msg = tracker.run_update()
        self.assertTrue(ok)
        self.assertIn("up to date", msg)
        run.assert_not_called()
        self.assertTrue(tracker.load_json(tracker.UPDATE_PATH, {}).get("last_update_check"))

    def test_runs_installer_with_key_in_env_not_argv(self):
        done = mock.Mock(returncode=0, stdout=b"ok")
        with self.get(), mock.patch.object(tracker.subprocess, "run", return_value=done) as run:
            ok, msg = tracker.run_update()
        self.assertTrue(ok, msg)
        argv = run.call_args[0][0]
        self.assertIn("--no-backfill", argv)
        self.assertNotIn("secret-key", " ".join(argv))
        self.assertEqual(run.call_args[1]["env"]["CTT_KEY"], "secret-key")
        st = tracker.load_json(tracker.UPDATE_PATH, {})
        self.assertEqual(st["installed_hash"], "h2")
        self.assertTrue(st["last_update_check"])

    def test_a_move_or_an_uninstall_during_the_download_is_not_undone(self):
        for new in (dict(self.cfg, endpoint="https://other.test"), dict(self.cfg, key="other-key"), {"endpoint": self.cfg["endpoint"], "pc_name": "PC"}):
            with self.subTest(new), self.get() as http, mock.patch.object(tracker.subprocess, "run") as run:
                self.write_cfg(self.cfg)
                answer = http.side_effect

                def get(cfg, path):
                    if path == "/api/installer":
                        self.write_cfg(new)
                    return answer(cfg, path)
                http.side_effect = get
                ok, msg = tracker.run_update()
                self.assertFalse(ok)
                self.assertIn("not installed", msg)
                run.assert_not_called()
                self.assertEqual(tracker.load_config(), new)
                self.assertNotIn("installed_hash", tracker.load_update_state())

    def test_failed_installer_keeps_old_hash_and_hides_key(self):
        tracker.save_json(tracker.STATE_PATH, {"installed_hash": "h1"})
        done = mock.Mock(returncode=1, stdout=b"boom secret-key")
        with self.get(), mock.patch.object(tracker.subprocess, "run", return_value=done):
            ok, msg = tracker.run_update()
        self.assertFalse(ok)
        self.assertNotIn("secret-key", msg)
        self.assertEqual(tracker.load_update_state()["installed_hash"], "h1")

    def test_network_error_never_raises(self):
        with mock.patch.object(tracker, "http_get", side_effect=OSError("offline")):
            ok, msg = tracker.run_update()
        self.assertFalse(ok)
        self.assertIn("offline", msg)

    def test_opt_out(self):
        self.write_cfg(dict(self.cfg, auto_update=False))
        with mock.patch.object(tracker, "http_get") as get:
            ok, msg = tracker.run_update()
        self.assertTrue(ok)
        get.assert_not_called()

    def start_hook(self, state, cfg=None, lock_free=False):  # lock_free False: no headless power spawn in these timers
        tracker.save_json(tracker.STATE_PATH, {k: v for k, v in state.items() if k != "last_update_check"})
        tracker.save_json(tracker.UPDATE_PATH, {k: v for k, v in state.items() if k == "last_update_check"})
        if cfg is not None:
            self.write_cfg(cfg)
        with mock.patch.object(tracker.sys.stdin, "read", return_value="{}"), \
                mock.patch.object(power, "loop_lock_free", return_value=lock_free), \
                mock.patch.object(tracker, "spawn_detached") as spawn:
            tracker.run_hook("session-start")
        return [c[0][0][0] for c in spawn.call_args_list]

    def test_session_start_timers_are_separate(self):
        now = time.time()
        self.assertEqual(self.start_hook({}), ["sync", "update"])
        self.assertEqual(self.start_hook({"last_catchup": now - 3600 * 4, "last_update_check": now - 600}), ["sync"])
        self.assertEqual(self.start_hook({"last_catchup": now - 3600, "last_update_check": now - 3600}), ["update"])
        self.assertEqual(self.start_hook({"last_catchup": now, "last_update_check": now}), [])

    def test_session_start_skips_update_when_opted_out(self):
        got = self.start_hook({"last_catchup": time.time()}, dict(self.cfg, auto_update=False))
        self.assertEqual(got, [])

    def test_update_stamp_does_not_rewrite_state_json(self):
        tracker.save_json(tracker.STATE_PATH, {"files": {"a": 1}})
        before = os.path.getmtime(tracker.STATE_PATH)
        with mock.patch.object(tracker, "save_json", wraps=tracker.save_json) as sj:
            tracker.note_update_check(installed_hash="h9")
        self.assertEqual([c[0][0] for c in sj.call_args_list], [tracker.UPDATE_PATH])
        self.assertEqual(os.path.getmtime(tracker.STATE_PATH), before)
        self.assertEqual(tracker.load_json(tracker.UPDATE_PATH, {})["installed_hash"], "h9")

    def test_update_fields_fall_back_to_state_json_once(self):
        tracker.save_json(tracker.STATE_PATH, {"installed_hash": "old", "last_update_check": 5})
        self.assertEqual(tracker.load_update_state(), {"installed_hash": "old", "last_update_check": 5})
        tracker.note_update_check()
        st = tracker.load_update_state()
        self.assertEqual(st["installed_hash"], "old")
        self.assertGreater(st["last_update_check"], 5)

    def test_catchup_stamped_while_lock_held(self):
        seen = {}
        real_save = tracker.save_state

        def spy(state):
            seen["locked"] = os.path.exists(tracker.LOCK_PATH)
            seen["catchup"] = state.get("last_catchup")
            real_save(state)
        p = mock.patch.object(tracker, "LOCK_PATH", os.path.join(self.dir, "sync.lock"))
        p.start()
        self.addCleanup(p.stop)
        with mock.patch.object(tracker, "save_state", spy), mock.patch.object(tracker, "send_router_events", return_value=0), mock.patch.object(tracker, "post"), \
                mock.patch.object(tracker, "load_rules", return_value=mock.Mock(version="v1")):
            tracker.sync([], stamp_catchup=True)
        self.assertTrue(seen["locked"])
        self.assertGreater(seen["catchup"], 0)
        self.assertFalse(os.path.exists(tracker.LOCK_PATH))

    def test_sweep_removes_only_old_tmp_files(self):
        old, new, other = (os.path.join(self.dir, n) for n in ("state.json.1.tmp", "limits.json.2.tmp", "config.json.3.tmp"))
        for p in (old, new, other):
            open(p, "w").close()
        aged = time.time() - 2 * 86400
        os.utime(old, (aged, aged))
        os.utime(other, (aged, aged))
        tracker.sweep_old_tmp()
        self.assertEqual((os.path.exists(old), os.path.exists(new), os.path.exists(other)), (False, True, True))


class SaveJsonRetryTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.path = os.path.join(self.dir, "state.json")
        p = mock.patch("time.sleep")
        p.start()
        self.addCleanup(p.stop)

    def test_replace_retried_after_permission_errors(self):
        real = os.replace
        calls = []

        def flaky(a, b):
            calls.append(a)
            if len(calls) <= 2:
                raise PermissionError(32, "in use")
            real(a, b)
        with mock.patch("os.replace", flaky):
            tracker.save_json(self.path, {"a": 1})
        self.assertEqual(len(calls), 3)
        self.assertEqual(tracker.load_json(self.path, {}), {"a": 1})
        self.assertEqual(os.listdir(self.dir), ["state.json"])

    def test_a_full_disk_leaves_no_tmp(self):
        with mock.patch("json.dump", side_effect=OSError(28, "No space left on device")):
            self.assertRaises(OSError, tracker.save_json, self.path, {"a": 1})
        self.assertEqual(os.listdir(self.dir), [])

    def test_replace_failing_always_removes_tmp_and_raises(self):
        with mock.patch("os.replace", side_effect=PermissionError(5, "denied")) as rep:
            with self.assertRaises(PermissionError):
                tracker.save_json(self.path, {"a": 1})
        self.assertEqual(rep.call_count, 6)
        self.assertEqual(os.listdir(self.dir), [])


class InstallerHashTest(unittest.TestCase):
    def test_files_hash_is_order_independent_and_content_sensitive(self):
        a = {"x/1": "one", "x/2": "two"}
        self.assertEqual(install.files_hash(a), install.files_hash({"x/2": "two", "x/1": "one"}))
        self.assertNotEqual(install.files_hash(a), install.files_hash({"x/1": "one", "x/2": "tw0"}))
        # Pinned so scripts/gen-bundle.mjs (hashFiles) and install.py cannot drift apart.
        self.assertEqual(install.files_hash({"a": "b"}),
                         "8fb20ef63ced4145fc2e983ffe597d1dcff39154c3bf21f0fa9dde6a0c50fdc9")


class WriteFilesTest(unittest.TestCase):
    def test_held_folder_does_not_stop_the_install(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        target = os.path.join(d, "marketplace")
        scripts = os.path.join(target, "plugin", "scripts")
        os.makedirs(scripts)
        old = os.path.join(scripts, "old.py")
        open(old, "w").close()

        def held_rmtree(path, ignore_errors=False, **kw):
            # As on Windows: files go, the folder another process holds stays and raises.
            os.remove(old)
            if not ignore_errors:
                raise PermissionError(32, "being used by another process", scripts)

        with mock.patch.object(install, "TARGET", target), mock.patch.object(shutil, "rmtree", held_rmtree):
            install.write_files({"plugin/scripts/tracker.py": "new", ".claude-plugin/plugin.json": "{}"})
        with open(os.path.join(scripts, "tracker.py"), encoding="utf-8") as f:
            self.assertEqual(f.read(), "new")
        self.assertTrue(os.path.exists(os.path.join(target, ".claude-plugin", "plugin.json")))


    def test_hooks_start_in_sh_and_in_powershell(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        for python, powershell, start in (("C:/py/python.exe", True, "C:/py/python.exe"), ("C:/my py/python.exe", False, '"C:/my py/python.exe"'),
                                          ("C:/my py/python.exe", True, '& "C:/my py/python.exe"')):
            with mock.patch.object(install, "TARGET", d), mock.patch.object(sys, "executable", python), mock.patch.object(os, "name", "nt"), \
                    mock.patch.object(install, "runs_powershell", lambda scripts: powershell):
                install.write_files({"plugin/hooks/hooks.json": '{"command": "python3 \\"x\\" hook stop"}'})
            with open(os.path.join(d, "plugin", "hooks", "hooks.json"), encoding="utf-8") as f:
                self.assertEqual(json.load(f)["command"], start + ' "x" hook stop')


class InstallTest(unittest.TestCase):
    """install.py with the real `tracker.py configure`; the server, Claude Code and the tray are stand-ins."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.config = os.path.join(self.dir, "config.json")
        script, self.write_files = os.path.join(HERE, "..", "scripts", "tracker.py"), install.write_files
        paths = {"DATA_DIR": "", "SETTINGS_PATH": "settings.json", "PREV_PATH": "statusline-prev.json", "TARGET": "marketplace",
                 "LAUNCHER": "statusline.sh"}
        for name, value in [(k, os.path.join(self.dir, v) if v else self.dir) for k, v in paths.items()] + [
                ("get_json", lambda url, key: {"person": "me"}), ("write_files", lambda files: script), ("setup_tray", mock.Mock()),
                ("claude", lambda *args: None)]:
            p = mock.patch.object(install, name, value)
            p.start()
            self.addCleanup(p.stop)
        which = mock.patch.object(install.shutil, "which", lambda cmd, *a, **k: "/usr/bin/" + cmd)  # Claude Code is there
        which.start()
        self.addCleanup(which.stop)
        env, out = mock.patch.dict(os.environ, {"CLAUDE_TOKEN_TRACKER_DIR": self.dir}), mock.patch("builtins.print")
        env.start()
        self.addCleanup(env.stop)
        self.print = out.start()
        self.addCleanup(out.stop)

    def install(self, *argv, call=None):
        quiet = lambda cmd, **kw: subprocess.run(cmd, stdout=subprocess.DEVNULL, **kw).returncode  # noqa: E731
        with mock.patch.object(sys, "argv", ["install.py", "--no-backfill", *argv]), \
                mock.patch.object(install, "register_plugin") as self.register, \
                mock.patch.object(install, "install_statusline") as self.statusline, \
                mock.patch.object(install.subprocess, "call", call or quiet):
            install.main()
        return tracker.load_json(self.config, {})

    def test_a_key_that_starts_with_a_dash_is_saved(self):
        self.assertEqual(self.install("--key=-secret-key")["key"], "-secret-key")

    def test_the_key_is_on_no_command_line(self):
        ran = []

        def call(cmd, **kw):
            ran.append(cmd)
            return subprocess.run(cmd, stdout=subprocess.DEVNULL, **kw).returncode
        self.assertEqual(self.install("--key", "secret-key", call=call)["key"], "secret-key")
        self.assertEqual([cmd[2] for cmd in ran], ["configure"])
        self.assertNotIn("secret-key", str(ran))

    def test_an_automatic_update_does_not_undo_a_move_or_an_uninstall(self):
        update = ("--key", "k", "--endpoint", "http://one", "--tray-background")
        for after in ({"endpoint": "http://two", "key": "k2"}, {"endpoint": "http://one"}):
            with self.subTest(after), mock.patch.object(install, "get_json", lambda url, key: tracker.save_json(self.config, after) or {}):
                self.assertRaises(SystemExit, self.install, *update)
                self.assertEqual(tracker.load_json(self.config, {}), after)
                self.register.assert_not_called()

        def uninstalled_after_configure(cmd, **kw):
            tracker.save_json(self.config, {"endpoint": "http://one"})
            return 0
        tracker.save_json(self.config, {"endpoint": "http://one", "key": "k"})
        with mock.patch.object(install, "uninstall") as again:
            self.install(*update, call=uninstalled_after_configure)
        again.assert_called_once_with()
        self.statusline.assert_not_called()

    def test_no_statusline_is_remembered_by_the_next_install(self):
        self.assertIs(self.install("--key", "k", "--no-statusline")["statusline"], False)
        self.statusline.assert_not_called()
        self.assertIs(self.install("--key", "k")["statusline"], False)  # an update passes no flag
        self.statusline.assert_not_called()
        tracker.save_json(self.config, dict(tracker.load_json(self.config, {}), statusline=True))
        self.install("--key", "k")
        self.statusline.assert_called_once_with()

    @unittest.skipIf(os.name == "nt", "POSIX modes")
    def test_claude_settings_keep_their_mode_and_the_copy_is_private(self):
        copy = os.path.join(self.dir, "settings.json.bak")
        for mode in (0o600, 0o640, 0o644):
            for path, m in ((install.SETTINGS_PATH, mode), (copy, 0o644)):
                with open(path, "w") as f:
                    f.write('{"env": {}}')
                os.chmod(path, m)
            install.write_settings({"model": "opus"})
            self.assertEqual([os.stat(p).st_mode & 0o777 for p in (install.SETTINGS_PATH, copy)], [mode, 0o600])
            with open(copy) as f:
                self.assertEqual(f.read(), '{"env": {}}')

    @unittest.skipIf(os.name == "nt", "links need a special right on Windows")
    def test_a_linked_settings_file_stays_linked(self):
        dotfiles = os.path.join(self.dir, "dotfiles", "claude")
        os.makedirs(dotfiles)
        for name, link, text in (("a.json", os.path.join(dotfiles, "a.json"), '{"model": "opus"}'),
                                 ("b.json", os.path.join("dotfiles", "claude", "b.json"), '{"model": "opus"}'),
                                 ("new/c.json", os.path.join(dotfiles, "new", "c.json"), None)):  # points to nothing yet
            with self.subTest(name):
                real, before = os.path.join(dotfiles, *name.split("/")), {}
                if text:
                    with open(real, "w") as f:
                        f.write(text)
                    before = json.loads(text)
                if os.path.lexists(install.SETTINGS_PATH):
                    os.remove(install.SETTINGS_PATH)
                os.symlink(link, install.SETTINGS_PATH)
                install.install_statusline()
                self.assertEqual(os.readlink(install.SETTINGS_PATH), link)
                self.assertTrue(install.is_ours(tracker.load_json(real, {}).get("statusLine")))
                install.uninstall()
                self.assertEqual(os.readlink(install.SETTINGS_PATH), link)
                self.assertEqual(tracker.load_json(real, {"file": "gone"}), before)

    @unittest.skipIf(os.name == "nt" or os.geteuid() == 0, "needs a folder this user cannot write to")
    def test_settings_that_cannot_be_written_do_not_stop_the_install(self):
        store = os.path.join(self.dir, "store")
        os.mkdir(store)
        self.addCleanup(os.chmod, store, 0o755)
        real, text = os.path.join(store, "claude.json"), '{"extraKnownMarketplaces": {"claude-token-tracker": {}}}'
        with open(real, "w") as f:
            f.write(text)
        os.symlink(real, install.SETTINGS_PATH)
        os.chmod(store, 0o555)
        self.assertFalse(install.repair_marketplace_entry())
        install.install_statusline()
        said = [c.args[0] for c in self.print.call_args_list]
        self.assertEqual([line.split(":")[0] for line in said], ["Marketplace entry not repaired", "Status line not set"])
        for line in said:
            self.assertRegex(line, r"could not write .*settings\.json \(.*Permission denied.*\)\. Nothing was changed\.")
        self.assertEqual((os.readlink(install.SETTINGS_PATH), os.listdir(store)), (real, ["claude.json"]))
        with open(real) as f:
            self.assertEqual(f.read(), text)

    @unittest.skipIf(os.name == "nt", "sh and a python3 on PATH")
    def test_hooks_and_the_status_line_outlive_the_python_that_installed_them(self):
        hook = '{"command": "python3 \\"${CLAUDE_PLUGIN_ROOT}/scripts/hook.py\\""}'
        with mock.patch.object(sys, "executable", "/gone/python3"), mock.patch.object(install, "write_files", self.write_files):
            install.write_files({"plugin/hooks/hooks.json": hook, "plugin/scripts/hook.py": "print('ran')", "plugin/scripts/statusline.py": "print('ran')"})
            install.install_statusline()
        command = tracker.load_json(os.path.join(install.TARGET, "plugin", "hooks", "hooks.json"), {})["command"]
        env = dict(os.environ, CLAUDE_PLUGIN_ROOT=os.path.join(install.TARGET, "plugin"))
        for argv in (["sh", "-c", command], ["sh", install.LAUNCHER]):
            self.assertEqual(subprocess.run(argv, env=env, stdout=subprocess.PIPE).stdout, b"ran\n")

    def test_a_failed_write_leaves_nothing_behind(self):
        with mock.patch.object(install.os, "replace", side_effect=PermissionError("in use")):
            install.install_statusline()
        self.assertIn("could not write", self.print.call_args[0][0])
        self.assertEqual(os.listdir(self.dir), ["statusline.sh"])

    @unittest.skipIf(os.name == "nt", "POSIX modes")
    def test_an_update_closes_what_older_versions_left_readable(self):
        names = ("settings.json.bak", "tracker.log.1", "config.json")
        for name in names:
            with open(os.path.join(self.dir, name), "w") as f:
                f.write("{}")
            os.chmod(os.path.join(self.dir, name), 0o644)
        self.install("--key", "k")
        self.assertEqual({os.stat(os.path.join(self.dir, n)).st_mode & 0o777 for n in names}, {0o600})

    def test_stops_without_showing_the_key_when_configure_refuses(self):
        with self.assertRaises(SystemExit) as stop:
            self.install("--key", "secret-key", call=lambda cmd, **kw: 1)
        self.assertEqual(stop.exception.code, 1)
        self.register.assert_not_called()

    def test_uninstall_takes_away_the_key_and_nothing_else(self):
        cfg = self.install("--key", "secret-key", "--pc", "mac")
        install.uninstall()
        self.assertEqual(cfg.pop("key"), "secret-key")
        self.assertEqual(tracker.load_json(self.config, {}), cfg)
        said = " ".join(c.args[0] for c in self.print.call_args_list)
        self.assertNotIn("remove the local state and your key", said)
        install.uninstall()  # nothing left to remove
        self.assertEqual(tracker.load_json(self.config, {}), cfg)

    def test_uninstall_goes_on_when_the_key_cannot_be_removed(self):
        self.install("--key", "secret-key")
        with mock.patch.object(install, "write_json", side_effect=PermissionError("in use")):
            install.uninstall()
        said = [c.args[0] for c in self.print.call_args_list]
        self.assertTrue(any("Your key is still in" in line for line in said))
        self.assertIn("Uninstalled", said[-1])


class RepairMarketplaceEntryTest(unittest.TestCase):
    def setUp(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        self.path = os.path.join(d, "settings.json")
        p = mock.patch.object(install, "TARGET", "C:\\Users\\x\\marketplace")
        p.start()
        self.addCleanup(p.stop)

    def write(self, data):
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump(data, f)

    def read(self):
        with open(self.path, encoding="utf-8") as f:
            return json.load(f)

    def test_valid_entry_untouched(self):
        data = {"extraKnownMarketplaces": {"claude-token-tracker": {"source": {"source": "directory", "path": "/a"}}}}
        self.write(data)
        before = os.stat(self.path).st_mtime_ns
        self.assertFalse(install.repair_marketplace_entry(self.path))
        self.assertEqual(self.read(), data)
        self.assertEqual(os.stat(self.path).st_mtime_ns, before)

    def test_bad_entry_repaired_with_forward_slashes(self):
        self.write({"extraKnownMarketplaces": {"claude-token-tracker": {"path": "C:\\x"}}})
        self.assertTrue(install.repair_marketplace_entry(self.path))
        self.assertEqual(self.read()["extraKnownMarketplaces"]["claude-token-tracker"],
                         {"source": {"source": "directory", "path": "C:/Users/x/marketplace"}})

    def test_missing_source_repaired_and_other_keys_kept(self):
        self.write({"theme": "dark", "extraKnownMarketplaces": {"other": {"a": 1}, "claude-token-tracker": {}}})
        self.assertTrue(install.repair_marketplace_entry(self.path))
        data = self.read()
        self.assertEqual(data["theme"], "dark")
        self.assertEqual(data["extraKnownMarketplaces"]["other"], {"a": 1})
        self.assertEqual(data["extraKnownMarketplaces"]["claude-token-tracker"]["source"]["source"], "directory")

    def test_absent_entry_is_noop(self):
        self.write({"theme": "dark"})
        self.assertFalse(install.repair_marketplace_entry(self.path))
        self.assertEqual(self.read(), {"theme": "dark"})

    def test_missing_or_invalid_file_is_noop(self):
        self.assertFalse(install.repair_marketplace_entry(self.path))
        self.assertFalse(os.path.exists(self.path))
        with open(self.path, "w") as f:
            f.write("{not json")
        self.assertFalse(install.repair_marketplace_entry(self.path))
        with open(self.path) as f:
            self.assertEqual(f.read(), "{not json")


if __name__ == "__main__":
    unittest.main()
