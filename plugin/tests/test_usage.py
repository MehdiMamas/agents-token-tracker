"""Limits polled from Anthropic's usage endpoint, for PCs whose Claude runs no status line (desktop app, Tutti)."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401

import tracker  # noqa: E402

NOW = 1796576000.0  # 2026-12-06 18:13 UTC
BODY = {"five_hour": None, "seven_day": {"utilization": 29.7, "resets_at": "2026-12-12T15:59:59.907643+00:00"}}


class UsagePoll(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.claude = os.path.join(self.dir, "claude")
        os.makedirs(self.claude)
        self.patches = [
            mock.patch.object(tracker, "DATA_DIR", self.dir),
            mock.patch.object(tracker, "LOG_PATH", os.path.join(self.dir, "tracker.log")),
            mock.patch.object(tracker, "LIMITS_PATH", os.path.join(self.dir, "limits.json")),
            mock.patch.object(tracker, "claude_dir", lambda: self.claude),
            mock.patch.object(tracker, "load_config", lambda: {"endpoint": "https://x.invalid", "key": "k", "pc_name": "pc"}),
            mock.patch.object(tracker, "account_hash", lambda paths=None: "acct"),
        ]
        for p in self.patches:
            p.start()
        self.calls = []

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        shutil.rmtree(self.dir, ignore_errors=True)

    def creds(self, expires_ms):
        with open(os.path.join(self.claude, ".credentials.json"), "w") as f:
            json.dump({"claudeAiOauth": {"accessToken": "tok", "expiresAt": expires_ms}}, f)

    def fetch(self, token):
        self.calls.append(token)
        return BODY

    def limits(self):
        with open(os.path.join(self.dir, "limits.json")) as f:
            return json.load(f)

    def test_writes_the_weekly_window_from_the_endpoint(self):
        self.creds((NOW + 3600) * 1000)
        self.assertEqual(tracker.poll_usage(NOW, fetch=self.fetch), 1)
        self.assertEqual(self.calls, ["tok"])
        snap = self.limits()
        self.assertEqual(snap["account"], "acct")
        w = snap["windows"]["seven_day"]
        self.assertEqual(w["used_pct"], 29.7)
        self.assertEqual(w["resets_at"], 1797091200)  # 2026-12-12 16:00 UTC, rounded to the minute, as the status line reports it
        self.assertNotIn("five_hour", snap["windows"])  # null window skipped

    def test_at_most_every_ten_minutes(self):
        self.creds((NOW + 3600) * 1000)
        tracker.poll_usage(NOW, fetch=self.fetch)
        self.assertEqual(tracker.poll_usage(NOW + 300, fetch=self.fetch), 0)
        tracker.poll_usage(NOW + 601, fetch=self.fetch)
        self.assertEqual(len(self.calls), 2)

    def test_expired_or_missing_sign_in_never_calls(self):
        self.assertEqual(tracker.poll_usage(NOW, fetch=self.fetch), 0)
        self.creds((NOW - 1) * 1000)
        self.assertEqual(tracker.poll_usage(NOW + 601, fetch=self.fetch), 0)
        self.assertEqual(self.calls, [])

    def test_endpoint_failure_keeps_old_limits(self):
        self.creds((NOW + 3600) * 1000)

        def broken(_tok):
            raise OSError("down")
        self.assertEqual(tracker.poll_usage(NOW, fetch=broken), 0)
        self.assertFalse(os.path.exists(os.path.join(self.dir, "limits.json")))

    def test_push_limits_polls_first(self):
        self.creds((NOW + 3600) * 1000)
        sent = []
        with mock.patch.object(tracker, "_fetch_usage", self.fetch), \
                mock.patch.object(tracker, "post", lambda _c, payload: sent.append(payload) or {}), \
                mock.patch.object(tracker.time, "time", lambda: NOW):
            self.assertEqual(tracker.push_limits({"endpoint": "https://x.invalid", "key": "k"}), 1)
        self.assertEqual(sent[0]["limits"][0]["window"], "seven_day")


if __name__ == "__main__":
    unittest.main()
