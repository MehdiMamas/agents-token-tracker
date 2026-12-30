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
SCRIPTS = os.path.join(HERE, "..", "scripts")
ROOT = os.path.join(HERE, "..", "..")
sys.path.insert(0, SCRIPTS)

import noreal  # noqa: E402,F401
sys.path.insert(0, ROOT)

import statusline  # noqa: E402
import install  # noqa: E402

SCRIPT = os.path.join(SCRIPTS, "statusline.py")


def run_statusline(data_dir, stdin, **env_extra):
    env = dict(os.environ, CLAUDE_TOKEN_TRACKER_DIR=data_dir, **env_extra)
    r = subprocess.run([sys.executable, SCRIPT], input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       env=env, timeout=30)
    return r.returncode, r.stdout.decode("utf-8"), r.stderr.decode("utf-8", "replace")


def sample(now, five=34.2, week=12):
    return {
        "model": {"display_name": "Opus 5.5"},
        "transcript_path": "/tmp/never-read.jsonl",
        "rate_limits": {
            "five_hour": {"used_percentage": five, "resets_at": int(now + 3600)},
            "seven_day": {"used_percentage": week, "resets_at": int(now + 4 * 86400)},
        },
    }


class StatusLineScriptTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def limits(self):
        with open(os.path.join(self.dir, "limits.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_prints_limits_and_saves_snapshot(self):
        code, out, err = run_statusline(self.dir, json.dumps(sample(time.time())).encode())
        self.assertEqual(code, 0, err)
        self.assertRegex(out.strip(), r"^5h 34% \(resets \d\d:\d\d\) · 7d 12% \(resets \w{3} \d\d:\d\d\) · Opus 5\.5$")
        snap = self.limits()
        self.assertEqual(snap["windows"]["five_hour"]["used_pct"], 34.2)
        self.assertEqual(sorted(snap["windows"]), ["five_hour", "seven_day"])
        self.assertNotIn("transcript_path", json.dumps(snap))

    def test_snapshot_carries_the_account(self):
        cfg = os.path.join(self.dir, "cfg")
        os.makedirs(cfg)
        with open(os.path.join(cfg, ".claude.json"), "w", encoding="utf-8") as f:
            json.dump({"oauthAccount": {"accountUuid": "u-1", "emailAddress": "test@example.com"}}, f)
        code, _, err = run_statusline(self.dir, json.dumps(sample(time.time())).encode(), CLAUDE_CONFIG_DIR=cfg)
        self.assertEqual(code, 0, err)
        snap = self.limits()
        self.assertEqual(snap["account"], statusline.read_account([os.path.join(cfg, ".claude.json")])["hash"])
        self.assertNotIn("example.com", json.dumps(snap))

    def test_missing_rate_limits(self):
        code, out, err = run_statusline(self.dir, json.dumps({"model": {"display_name": "Sonnet 5.5"}}).encode())
        self.assertEqual((code, out.strip()), (0, "Sonnet 5.5"), err)
        self.assertEqual(self.limits()["windows"], {})

    def test_missing_rate_limits_keeps_last_snapshot(self):
        run_statusline(self.dir, json.dumps(sample(time.time())).encode())
        code, out, _ = run_statusline(self.dir, b'{"model":{"display_name":"Opus 5.5"}}')
        self.assertEqual(code, 0)
        self.assertTrue(out.startswith("5h 34%"), out)

    def test_malformed_stdin(self):
        for raw in (b"", b"not json", b"[1,2]", b'{"rate_limits": {"five_hour": "x", "seven_day": {"used_percentage": "?"}}}',
                    b"\xff\xfe\x00"):
            with self.subTest(raw=raw):
                code, out, err = run_statusline(self.dir, raw)
                self.assertEqual(code, 0, err)
                self.assertEqual(out.strip(), "tokens")
                self.assertEqual(err, "")

    def test_broken_data_dir_still_prints(self):
        bad = os.path.join(self.dir, "file")
        open(bad, "w").close()  # a file where the data folder should be
        code, out, err = run_statusline(bad, json.dumps(sample(time.time())).encode())
        self.assertEqual(code, 0, err)
        self.assertTrue(out.strip(), "printed nothing")

    def test_chains_previous_status_line(self):
        with open(os.path.join(self.dir, "statusline-prev.json"), "w", encoding="utf-8") as f:
            json.dump({"statusLine": {"type": "command", "command": "echo prev-output"}}, f)
        code, out, err = run_statusline(self.dir, json.dumps(sample(time.time())).encode())
        self.assertEqual(code, 0, err)
        lines = out.strip().splitlines()
        self.assertEqual(len(lines), 2, out)
        self.assertTrue(lines[0].startswith("5h 34%"))
        self.assertEqual(lines[1].strip(), "prev-output")

    @unittest.skipIf(os.name == "nt" and not statusline.git_bash(), "needs Git Bash on Windows")
    def test_chained_command_gets_same_stdin(self):
        with open(os.path.join(self.dir, "statusline-prev.json"), "w", encoding="utf-8") as f:
            json.dump({"statusLine": {"type": "command", "command": "cat"}}, f)
        raw = json.dumps({"model": {"display_name": "X"}, "session_id": "abc"})
        code, out, _ = run_statusline(self.dir, raw.encode())
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out.strip().splitlines()[1]), json.loads(raw))

    def test_failing_previous_command_is_ignored(self):
        with open(os.path.join(self.dir, "statusline-prev.json"), "w", encoding="utf-8") as f:
            json.dump({"statusLine": {"type": "command", "command": "this-command-does-not-exist-ctt"}}, f)
        code, out, err = run_statusline(self.dir, b'{"model":{"display_name":"Opus 5.5"}}')
        self.assertEqual((code, out.strip().splitlines()[0]), (0, "Opus 5.5"), err)


class StatusLineUnitTest(unittest.TestCase):
    def test_read_windows_clamps_and_skips(self):
        w = statusline.read_windows({"rate_limits": {
            "five_hour": {"used_percentage": 140, "resets_at": 100},
            "seven_day": {"used_percentage": None, "resets_at": 100},
        }})
        self.assertEqual(w, {"five_hour": {"used_pct": 100.0, "resets_at": 100}})
        self.assertEqual(statusline.read_windows({"rate_limits": None}), {})
        self.assertEqual(statusline.read_windows([]), {})

    def test_merge_drops_expired_windows(self):
        old = {"windows": {"five_hour": {"used_pct": 50, "resets_at": 900, "captured_at": 1},
                           "seven_day": {"used_pct": 10, "resets_at": 5000, "captured_at": 1}}}
        snap = statusline.merge_snapshot(old, {}, 1000, "PC")
        self.assertEqual(list(snap["windows"]), ["seven_day"])
        snap = statusline.merge_snapshot(old, {"five_hour": {"used_pct": 3, "resets_at": 19000}}, 1000, "PC")
        self.assertEqual(snap["windows"]["five_hour"], {"used_pct": 3, "resets_at": 19000, "captured_at": 1000})
        self.assertEqual(snap["captured_at"], 1000)

    def test_first_check_after_upgrade_preserves_the_previous_unrounded_value(self):
        old = {"account": "a", "limits_pushed_at": 5,
               "windows": {"seven_day": {"used_pct": 9.31, "resets_at": 5000, "captured_at": 1}}}
        old["uploaded_sig"] = statusline.windows_sig(old["windows"])
        fresh = {"seven_day": {"used_pct": 9.33, "resets_at": 5000}}
        snap = statusline.merge_snapshot(old, fresh, 1000, "PC", "a")
        self.assertEqual(statusline.limit_checks(snap, 1000),
                         [{"window": "seven_day", "used_pct": 9.31, "resets_at": 5000, "captured_at": 1000}])
        self.assertNotIn("uploaded_pct", statusline.merge_snapshot(snap, fresh, 2000, "PC", "b"))

    def test_merge_drops_another_accounts_windows(self):
        old = {"account": "a", "uploaded_sig": "s", "limits_pushed_at": 5,
               "windows": {"seven_day": {"used_pct": 10, "resets_at": 5000, "captured_at": 1}}}
        self.assertEqual(statusline.merge_snapshot(old, {}, 1000, "PC", "a")["windows"], old["windows"])
        snap = statusline.merge_snapshot(old, {}, 1000, "PC", "b")
        self.assertEqual((snap["account"], snap["windows"], snap["limits_pushed_at"]), ("b", {}, 5))
        self.assertNotIn("uploaded_sig", snap)
        self.assertIsNone(statusline.merge_snapshot(old, {}, 1000, "PC")["account"], "signed out")

    def test_limits_for_matches_the_account(self):
        snap = {"account": "a", "windows": {"five_hour": {}}}
        self.assertIs(statusline.limits_for(snap, "a"), snap)
        self.assertEqual(statusline.limits_for(snap, "b"), {})
        self.assertEqual(statusline.limits_for(snap, None), {})
        self.assertEqual(statusline.limits_for({"windows": {}}, None), {"windows": {}}, "both signed out")
        self.assertEqual(statusline.limits_for([], None), {})

    def test_update_check_every_thirty_minutes(self):
        d = tempfile.mkdtemp()
        orig = (statusline.CONFIG_PATH, statusline.STATE_PATH, statusline.UPDATE_PATH)
        try:
            statusline.CONFIG_PATH = os.path.join(d, "config.json")
            statusline.STATE_PATH = os.path.join(d, "state.json")
            statusline.UPDATE_PATH = os.path.join(d, "update.json")
            calls = []
            self.assertTrue(statusline.maybe_update(1000, calls.append))
            self.assertFalse(statusline.maybe_update(1000 + 29 * 60, calls.append))
            self.assertTrue(statusline.maybe_update(1000 + 31 * 60, calls.append))
            with open(statusline.CONFIG_PATH, "w") as f:
                json.dump({"auto_update": False}, f)
            self.assertFalse(statusline.maybe_update(99999, calls.append), "opted out")
            self.assertEqual(calls, [["update", "--quiet"]] * 2)
        finally:
            statusline.CONFIG_PATH, statusline.STATE_PATH, statusline.UPDATE_PATH = orig
            shutil.rmtree(d, ignore_errors=True)

    def test_update_stamp_leaves_state_json_alone_and_falls_back_to_it(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        with mock.patch.object(statusline, "CONFIG_PATH", os.path.join(d, "config.json")), \
                mock.patch.object(statusline, "STATE_PATH", os.path.join(d, "state.json")), \
                mock.patch.object(statusline, "UPDATE_PATH", os.path.join(d, "update.json")):
            with open(statusline.STATE_PATH, "w") as f:
                json.dump({"last_update_check": 1000}, f)
            before = os.path.getmtime(statusline.STATE_PATH)
            calls = []
            self.assertFalse(statusline.maybe_update(1000 + 60, calls.append), "old stamp in state.json honoured")
            self.assertTrue(statusline.maybe_update(1000 + 31 * 60, calls.append))
            self.assertEqual(os.path.getmtime(statusline.STATE_PATH), before)
            self.assertTrue(os.path.exists(statusline.UPDATE_PATH))

    def test_save_json_retries_replace_then_gives_up(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        path = os.path.join(d, "live.json")
        real = os.replace
        n = []

        def flaky(a, b):
            n.append(1)
            if len(n) < 3:
                raise PermissionError(5, "denied")
            real(a, b)
        with mock.patch("time.sleep"), mock.patch("os.replace", flaky):
            statusline.save_json(path, {"x": 1})
        with open(path) as f:
            self.assertEqual(json.load(f), {"x": 1})
        with mock.patch("time.sleep"), mock.patch("os.replace", side_effect=PermissionError(32, "busy")):
            with self.assertRaises(PermissionError):
                statusline.save_json(path, {"x": 2})
        self.assertEqual(os.listdir(d), ["live.json"])

    def test_upload_throttled_to_120_seconds(self):
        d = tempfile.mkdtemp()
        orig = (statusline.CONFIG_PATH, statusline.LIMITS_PATH, statusline.LIVE_PATH)
        try:
            statusline.CONFIG_PATH = os.path.join(d, "config.json")
            statusline.LIMITS_PATH = os.path.join(d, "limits.json")
            statusline.LIVE_PATH = os.path.join(d, "live.json")
            calls = []
            snap = {"windows": {"five_hour": {"used_pct": 1, "resets_at": 99999}}}
            self.assertFalse(statusline.maybe_upload(snap, {}, 1000, calls.append), "no config, no upload")
            with open(statusline.CONFIG_PATH, "w") as f:
                json.dump({"endpoint": "https://example.invalid", "key": "k"}, f)
            self.assertTrue(statusline.maybe_upload(snap, {"transcript_path": "t.jsonl"}, 1000, calls.append))
            self.assertFalse(statusline.maybe_upload(snap, {"transcript_path": "t.jsonl"}, 1100, calls.append))
            self.assertTrue(statusline.maybe_upload(snap, {}, 1121, calls.append))
            snap["uploaded_sig"] = statusline.windows_sig(snap["windows"])
            self.assertFalse(statusline.maybe_upload(snap, {}, 2000, calls.append), "nothing new to send")
            self.assertEqual(calls, [["live", "--quiet", "--session", "t.jsonl"], ["live", "--quiet"]])
            snap.update(account="demo", limits_pushed_at=2000)
            snap["windows"]["five_hour"]["captured_at"] = 2250
            self.assertFalse(statusline.maybe_upload(snap, {}, 2250, calls.append))
            self.assertTrue(statusline.maybe_upload(snap, {}, 2300, calls.append))
            snap["checks_pushed_at"] = 2250
            self.assertFalse(statusline.maybe_upload(snap, {}, 3000, calls.append))
        finally:
            statusline.CONFIG_PATH, statusline.LIMITS_PATH, statusline.LIVE_PATH = orig
            shutil.rmtree(d, ignore_errors=True)


class InstallSettingsTest(unittest.TestCase):
    CMD = install.STATUS_COMMAND

    def test_sets_status_line_when_none(self):
        new, prev = install.with_statusline({"model": "opus"}, None, self.CMD)
        self.assertEqual(new, {"model": "opus", "statusLine": {"type": "command", "command": self.CMD}})
        self.assertEqual(prev, {"statusLine": None})
        self.assertEqual(install.without_statusline(new, prev), {"model": "opus"})

    def test_chains_existing_and_restores_it(self):
        mine = {"type": "command", "command": "~/bin/my-line.sh", "padding": 1}
        new, prev = install.with_statusline({"statusLine": mine}, None, self.CMD)
        self.assertEqual(new["statusLine"], {"type": "command", "command": self.CMD, "padding": 1})
        self.assertEqual(prev, {"statusLine": mine})
        again, prev2 = install.with_statusline(new, prev, self.CMD)
        self.assertEqual((again, prev2), (new, prev), "re-install keeps the saved status line")
        self.assertEqual(install.without_statusline(again, prev2), {"statusLine": mine})

    def test_reinstall_replaces_the_previous_command_and_keeps_prev(self):
        old = "sh -c '[ -f \"$HOME/.claude-token-tracker/statusline.sh\" ] && exec sh \"$HOME/.claude-token-tracker/statusline.sh\"; exit 0'"
        mine = {"type": "command", "command": "~/bin/my-line.sh"}
        prev = {"statusLine": mine}
        old_settings = {"statusLine": {"type": "command", "command": old}}
        new, prev2 = install.with_statusline(old_settings, prev, self.CMD)
        self.assertEqual(new["statusLine"]["command"], self.CMD)
        self.assertEqual(prev2, prev)

    def test_uninstall_leaves_a_changed_status_line_alone(self):
        other = {"statusLine": {"type": "command", "command": "something-else"}}
        self.assertEqual(install.without_statusline(other, {"statusLine": None}), other)


def shell():
    if os.name != "nt":
        return "/bin/sh"
    return statusline.git_bash()


@unittest.skipIf(not shell(), "needs Git Bash on Windows")
class SettingsCommandTest(unittest.TestCase):
    """Runs the exact settings.json command the way Claude Code does (sh / Git Bash)."""

    def setUp(self):
        self.home = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.home, ignore_errors=True)

    def run_command(self, stdin):
        env = dict(os.environ, HOME=self.home, CLAUDE_TOKEN_TRACKER_DIR=os.path.join(self.home, ".claude-token-tracker"))
        r = subprocess.run([shell(), "-c", install.STATUS_COMMAND], input=stdin, stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE, env=env, timeout=30)
        return r.returncode, r.stdout.decode("utf-8"), r.stderr.decode("utf-8", "replace")

    def test_hints_where_tracker_is_missing(self):
        code, out, err = self.run_command(b"{}")
        self.assertEqual(code, 0)
        self.assertTrue(out.startswith("token tracker: not set up"), out)
        self.assertEqual(err, "")

    def test_runs_the_launcher(self):
        d = os.path.join(self.home, ".claude-token-tracker")
        os.makedirs(d)
        with open(os.path.join(d, "statusline.sh"), "w", encoding="utf-8", newline="\n") as f:
            f.write('#!/bin/sh\nexec "%s" "%s"\n' % (sys.executable.replace("\\", "/"),
                                                    os.path.abspath(SCRIPT).replace("\\", "/")))
        code, out, err = self.run_command(json.dumps(sample(time.time())).encode())
        self.assertEqual(code, 0, err)
        self.assertTrue(out.startswith("5h 34%"), out + err)


if __name__ == "__main__":
    unittest.main()
