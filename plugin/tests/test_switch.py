import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401
import tracker  # noqa: E402

OLD, NEW = "https://old.test", "https://pc.tail1.ts.net:47330"


class SwitchTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        for name, f in (("DATA_DIR", ""), ("CONFIG_PATH", "config.json"), ("STATE_PATH", "state.json"), ("UPDATE_PATH", "update.json"),
                        ("LOG_PATH", "tracker.log"), ("LOCK_PATH", "sync.lock"), ("LIMITS_PATH", "limits.json")):
            p = mock.patch.object(tracker, name, os.path.join(self.dir, f) if f else self.dir)
            p.start()
            self.addCleanup(p.stop)
        self.cfg = {"endpoint": OLD, "key": "k", "pc_name": "PC", "share_chats": True}
        tracker.save_json(tracker.CONFIG_PATH, self.cfg)
        tracker.save_json(tracker.STATE_PATH, {"files": {"a": {"stamp": 1}}, "projects": {"p": "x"}, "last_catchup": 5})
        tracker.save_json(tracker.LIMITS_PATH, {"windows": {}, "uploaded_sig": "s"})
        self.asked = []

    def run_cmd(self, *args, answer=None):
        def fake(cfg, path):
            self.asked.append((cfg["endpoint"], cfg["key"], path))
            if isinstance(answer, Exception):
                raise answer
            if answer is not None:
                return answer
            return json.dumps({"person": "me", "name": "Me"} if path == "/api/whoami" else {"version": "1", "hash": "h"}).encode()
        out = io.StringIO()
        with mock.patch.object(tracker, "http_get", side_effect=fake), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = tracker.main(["switch", *args])
        return code, out.getvalue()

    def config(self):
        return tracker.load_json(tracker.CONFIG_PATH, {})

    def test_moves_and_keeps_the_other_settings_and_state(self):
        code, _ = self.run_cmd("--endpoint", NEW + "/")
        self.assertEqual(code, 0)
        cfg = self.config()
        self.assertEqual((cfg["endpoint"], cfg["key"], cfg["pc_name"], cfg["share_chats"]), (NEW, "k", "PC", True))
        self.assertEqual(cfg["previous_server"], {"endpoint": OLD, "key": "k"})
        self.assertIn("a", tracker.load_state()["files"])
        self.assertNotIn("uploaded_sig", tracker.load_json(tracker.LIMITS_PATH, {}))

    def test_stays_when_the_new_server_says_no(self):
        for answer in (urllib.error.HTTPError(NEW, 401, "no", {}, None), urllib.error.HTTPError(NEW, 503, "down", {}, None),
                       urllib.error.URLError("refused"), b"<html>", b"[]", b"{}"):
            code, text = self.run_cmd("--endpoint", NEW, answer=answer)
            self.assertEqual(code, 1, answer)
            self.assertIn("still on " + OLD, text)
            self.assertEqual(self.config(), self.cfg)

    def test_the_key_is_never_sent_in_the_clear(self):
        code, _ = self.run_cmd("--endpoint", "http://192.168.1.5:47330")
        self.assertEqual((code, self.asked), (1, []))
        self.assertEqual(self.run_cmd("--endpoint", "http://127.0.0.1:47330")[0], 0)

    def test_back(self):
        self.assertEqual(self.run_cmd("--back")[0], 1)
        self.run_cmd("--endpoint", NEW, "--key", "k2")
        self.assertEqual(self.run_cmd("--back")[0], 0)
        cfg = self.config()
        self.assertEqual((cfg["endpoint"], cfg["key"]), (OLD, "k"))
        self.assertEqual(cfg["previous_server"], {"endpoint": NEW, "key": "k2"})

    def test_switching_twice_keeps_the_real_previous_server(self):
        self.run_cmd("--endpoint", NEW)
        self.run_cmd("--endpoint", NEW)
        self.assertEqual(self.config()["previous_server"]["endpoint"], OLD)

    def test_resend_forgets_what_was_sent(self):
        self.run_cmd("--endpoint", NEW, "--resend")
        st = tracker.load_state()
        self.assertEqual((st["files"], st["last_catchup"], st["projects"]), ({}, 0, {"p": "x"}))

    def test_waits_for_a_running_upload(self):
        lock = mock.MagicMock()
        lock.return_value.__enter__.return_value.held = False
        with mock.patch.object(tracker, "_Lock", lock):
            code, _ = self.run_cmd("--endpoint", NEW)
        self.assertEqual((code, self.config()), (1, self.cfg))

    def test_messages_do_not_show_the_key(self):
        text = self.run_cmd("--endpoint", NEW, "--key", "very-secret")[1]
        with open(tracker.LOG_PATH, encoding="utf-8") as f:
            self.assertNotIn("very-secret", text + f.read())


if __name__ == "__main__":
    unittest.main()
