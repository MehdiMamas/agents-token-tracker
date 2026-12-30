"""What happens while the server is off: limit readings wait in a queue, uploads are retried, a new server gets everything."""
import http.server
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
sys.path.insert(0, os.path.join(HERE, "..", ".."))

import noreal  # noqa: E402,F401

import install  # noqa: E402
import tracker  # noqa: E402
import tray  # noqa: E402

CFG = {"endpoint": "http://main.invalid", "key": "k", "pc_name": "pc"}


class Offline(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.acct, self.up, self.sent = "a1", False, []
        paths = {"DATA_DIR": "", "LOG_PATH": "tracker.log", "LIMITS_PATH": "limits.json", "STATE_PATH": "state.json",
                 "LIMITS_QUEUE_PATH": "limits-queue.json", "CONFIG_PATH": "config.json", "LOCK_PATH": "sync.lock"}
        for name, value in [(k, os.path.join(self.dir, v) if v else self.dir) for k, v in paths.items()] + [
                ("poll_usage", lambda now: 0), ("account_hash", lambda paths=None: self.acct), ("post", self.post),
                ("claude_dir", lambda: os.path.join(self.dir, "claude")),
                ("read_account", lambda paths=None: {"hash": self.acct})]:
            p = mock.patch.object(tracker, name, value)
            p.start()
            self.addCleanup(p.stop)

    def post(self, cfg, payload, path=None):
        if not self.up:
            raise RuntimeError("upload failed: offline")
        self.sent.append(payload)
        return {}

    def reading(self, pct, at):
        tracker.save_json(tracker.LIMITS_PATH, {"account": self.acct, "captured_at": at, "windows": {
            "seven_day": {"used_pct": pct, "resets_at": 999, "captured_at": at}}})

    def configure(self, *argv):
        """Runs `tracker.py configure`; returns config.json and what was printed."""
        with mock.patch("builtins.print") as out:
            tracker.run_configure(tracker.build_parser().parse_args(["configure", *argv]))
        return tracker.load_json(tracker.CONFIG_PATH, {}), "\n".join(str(c.args[0]) for c in out.call_args_list)

    def transcript(self):
        path = os.path.join(self.dir, "s1.jsonl")
        with open(path, "w", encoding="utf-8") as f:
            f.write(json.dumps({"type": "assistant", "sessionId": "s1", "timestamp": "2026-12-01T10:00:00Z", "cwd": "", "message": {
                "id": "m1", "model": "claude-opus-5-5", "usage": {"input_tokens": 1, "output_tokens": 2}, "content": []}}) + "\n")
        return path

    def test_every_reading_taken_offline_arrives_in_order_with_its_account(self):
        for pct, at in ((10, 1), (20, 2), (20, 3)):
            self.reading(pct, at)
            self.assertRaises(RuntimeError, tracker.push_limits, CFG) if at == 1 else tracker.keep_limits(CFG)
        self.acct = "a2"
        self.reading(5, 4)
        tracker.keep_limits(CFG)
        self.up = True
        self.assertEqual(tracker.push_limits(CFG), 4)
        got = [(p["account"], [(r["used_pct"], r["captured_at"]) for r in p["limits"]]) for p in self.sent]
        self.assertEqual(got, [("a1", [(10, 1), (20, 2)]), ("a2", [(5, 4)]), ("a2", [(5, 4)])])  # the repeated 20 % is one reading
        self.assertEqual(tracker.push_limits(CFG), 0)

    def test_a_failed_live_upload_keeps_the_reading(self):
        self.reading(10, 1)
        with mock.patch.object(tracker, "sync", side_effect=RuntimeError("offline")), \
                mock.patch.object(tracker, "load_config", lambda: CFG), mock.patch.object(tracker, "is_paused", lambda: False):
            self.assertEqual(tracker.run_live("x"), 1)
        self.assertEqual(len(tracker.load_json(tracker.LIMITS_QUEUE_PATH, [])), 1)

    def test_a_reading_the_server_refuses_does_not_block_the_queue(self):
        self.reading(10, 1)
        tracker.keep_limits(CFG)
        with mock.patch.object(tracker, "post", side_effect=tracker.Rejected("bad")):
            self.assertEqual(tracker.send_queued_limits(CFG), 0)
        self.assertEqual(tracker._load_queue(), [])

    def test_retry_every_ten_minutes(self):
        with mock.patch.object(tracker.time, "time", lambda: 1000.0), mock.patch.object(tracker, "spawn_detached") as spawn:
            tick = tracker._retry_uploads()
            for t in (1001, 1599, 1600, 1700, 2200):
                tick(t)
        self.assertEqual([c.args[0] for c in spawn.call_args_list], [["live", "--all", "--quiet"]] * 2)

    def test_a_new_server_gets_the_whole_history(self):
        self.configure("--endpoint", "http://one", "--key", "k")
        tracker.save_json(tracker.STATE_PATH, {"files": {"f": 1}, "projects": {"p": "q"}, "router_log": {"x": 1}})
        self.configure("--endpoint", "http://one/", "--key", "k")
        self.assertIn("files", tracker.load_json(tracker.STATE_PATH, {}))
        self.configure("--endpoint", "http://two", "--key", "k")
        self.assertEqual(tracker.load_json(tracker.STATE_PATH, {}), {"projects": {"p": "q"}})

    def test_a_switch_waits_for_the_running_upload(self):
        path, sent, busy, answer = self.transcript(), [], threading.Event(), threading.Event()

        def post(cfg, payload, path=None):
            sent.append((cfg["endpoint"], [m["message_id"] for m in payload["messages"]]))
            busy.set()
            answer.wait(10)
            return {}

        def end(seconds=0):
            answer.set()
            upload.join(10)
        self.configure("--endpoint", "http://one", "--key", "k")
        with mock.patch.object(tracker, "post", post):
            upload = threading.Thread(target=tracker.sync, args=([path],))
            upload.start()
            self.assertTrue(busy.wait(10))
            with mock.patch.object(tracker.time, "sleep", end):
                self.configure("--endpoint", "http://two", "--key", "k")
            end()
            tracker.sync([path])
        self.assertEqual(sent, [("http://one", ["m1"]), ("http://two", ["m1"])])

    def test_a_lost_config_sends_the_history_again(self):
        path, sent = self.transcript(), []
        with mock.patch.object(tracker, "post", lambda cfg, payload, path=None: sent.append((cfg["endpoint"], [m["message_id"] for m in payload["messages"]]))):
            for server in ("http://one", "http://two"):
                self.configure("--endpoint", server, "--key", "k")
                tracker.sync([path])
                os.remove(tracker.CONFIG_PATH)  # as install.py says when it cannot take the key out
        self.assertEqual(sent, [("http://one", ["m1"]), ("http://two", ["m1"])])

    def test_an_upload_that_lost_its_lock_does_not_undo_a_switch(self):
        """A live upload takes the lock of one that seems dead after 10 minutes, and then this PC can move while that one still runs."""
        path, decisions = self.transcript(), os.path.join(self.dir, "claude", "model-router", "decisions")
        os.makedirs(decisions)
        with open(os.path.join(decisions, "a.jsonl"), "w") as f:
            f.write(json.dumps({"event": "turn", "session": "s1", "t": 1792441276000}) + "\n")

        def rows(payload):
            return "messages" if payload.get("messages") else "router_events"

        def post(cfg, payload, path=None):
            sent.append((cfg["endpoint"], rows(payload)))
            if rows(payload) == during and cfg["endpoint"] == "http://one":
                os.remove(tracker.LOCK_PATH)
                self.configure("--endpoint", "http://two", "--key", "k")
            return {}
        for during, to_the_old in (("messages", ["messages"]), ("router_events", ["messages", "router_events"])):
            with self.subTest(during), mock.patch.object(tracker, "post", post):
                sent = []
                self.configure("--endpoint", "http://one", "--key", "k")
                self.assertRaises(RuntimeError, tracker.sync, [path], stamp_catchup=True)
                self.assertEqual(tracker.load_state()["files"], {})
                tracker.sync([path])
                self.assertEqual(sent, [("http://one", r) for r in to_the_old] + [("http://two", "messages"), ("http://two", "router_events")])

    def test_an_uninstall_or_chats_off_ends_a_running_upload(self):
        first = self.transcript()
        second = os.path.join(self.dir, "s2.jsonl")
        with open(first) as f, open(second, "w") as g:
            g.write(f.read().replace("m1", "m2"))

        def post(cfg, payload, path=None):
            sent.append([m["message_id"] for m in payload["messages"]])
            tracker.save_json(tracker.CONFIG_PATH, {k: v for k, v in tracker.load_config().items() if k != gone})
        for gone in ("key", "share_chats"):  # install.py --uninstall removes the key
            sent = []
            self.configure("--endpoint", "http://one", "--key", "k", "--share-chats", "on")
            with self.subTest(gone), mock.patch.object(tracker, "post", post), mock.patch.object(tracker, "BATCH_MESSAGES", 1):
                self.assertRaises(RuntimeError, tracker.sync, [first, second])
                self.assertEqual(sent, [["m1"]])

    def test_an_upload_at_work_keeps_its_lock_fresh(self):
        first, age = self.transcript(), []
        second = os.path.join(self.dir, "s2.jsonl")
        with open(first) as f, open(second, "w") as g:
            g.write(f.read().replace("m1", "m2"))

        def post(cfg, payload, path=None):
            age.append(time.time() - os.stat(tracker.LOCK_PATH).st_mtime)
            os.utime(tracker.LOCK_PATH, (time.time() - 700, time.time() - 700))  # it took this long
        self.configure("--endpoint", "http://one", "--key", "k")
        with mock.patch.object(tracker, "post", post), mock.patch.object(tracker, "BATCH_MESSAGES", 1):
            tracker.sync([first, second])
        self.assertEqual(len(age), 2)
        self.assertLess(max(age), 60)

    def test_an_upload_that_waited_for_a_switch_goes_to_the_new_server(self):
        path = self.transcript()
        self.configure("--endpoint", "http://one", "--key", "k")
        open(tracker.LOCK_PATH, "w").close()

        def switch(seconds):
            os.remove(tracker.LOCK_PATH)
            self.configure("--endpoint", "http://two", "--key", "k")
        with mock.patch.object(tracker.time, "sleep", switch), mock.patch.object(tracker, "post") as post:
            tracker.sync([path])
        self.assertEqual([c.args[0]["endpoint"] for c in post.call_args_list], ["http://two"])

    def test_a_switch_changes_nothing_when_the_upload_does_not_end(self):
        before = self.configure("--endpoint", "http://one", "--key", "k")[0]
        tracker.save_json(tracker.STATE_PATH, {"files": {"f": 1}})
        open(tracker.LOCK_PATH, "w").close()
        with mock.patch.object(tracker, "SWITCH_WAIT", 0):
            with self.assertRaises(SystemExit) as stop:
                self.configure("--endpoint", "http://two", "--key", "k")
            self.assertIn("keeps its current server", str(stop.exception))
            self.assertEqual(tracker.load_json(tracker.CONFIG_PATH, {}), before)
            self.assertEqual(tracker.load_json(tracker.STATE_PATH, {}), {"files": {"f": 1}})
            self.assertTrue(os.path.exists(tracker.LOCK_PATH), "the upload's lock stays")
            self.configure("--endpoint", "http://one", "--key", "k2")  # the same server, as in every update: no lock needed

    def test_what_was_chosen_for_one_server_does_not_follow_to_another(self):
        self.configure("--endpoint", "http://one", "--key", "k", "--share-chats", "on", "--auto-update", "off")
        cfg, said = self.configure("--endpoint", "http://one", "--key", "k2")
        self.assertEqual((cfg["share_chats"], cfg["auto_update"], len(said.splitlines())), (True, False, 1), "same server")
        cfg, said = self.configure("--endpoint", "http://two", "--key", "k")
        self.assertEqual((cfg.get("share_chats"), cfg.get("auto_update")), (None, None))
        self.assertIn("Upload chats is now off", said)
        self.assertIn("--auto-update off", said)
        cfg, said = self.configure("--endpoint", "http://three", "--key", "k", "--share-chats", "on", "--auto-update", "off")
        self.assertEqual((cfg["share_chats"], cfg["auto_update"], len(said.splitlines())), (True, False, 1), "asked for")

    def test_the_status_line_choice_belongs_to_the_pc(self):
        self.configure("--endpoint", "http://one", "--key", "k", "--statusline", "off")
        self.assertIs(self.configure("--endpoint", "http://two", "--key", "k")[0]["statusline"], False)
        self.assertIs(self.configure("--statusline", "on")[0]["statusline"], True)

    def test_a_server_gets_this_pc_back_under_the_name_it_knows(self):
        with mock.patch.object(tracker.socket, "gethostname", lambda: "mac"):
            self.configure("--endpoint", "http://one", "--key", "k")
            self.configure("--endpoint", "http://two", "--key", "k", "--pc", "laptop")
        names = [self.configure("--endpoint", e, "--key", "k")[0]["pc_name"]
                 for e in ("http://one/", "http://two", "http://three", "http://one")]
        self.assertEqual(names, ["mac", "laptop", "laptop", "mac"])
        self.assertEqual(self.configure("--endpoint", "http://two", "--key", "k", "--pc", "new")[0]["pc_name"], "new")

    def test_configure_takes_the_key_from_the_environment_only_for_a_server(self):
        with mock.patch.dict(os.environ, {"CTT_KEY": "from-env"}):
            self.assertEqual(self.configure("--endpoint", "http://one")[0]["key"], "from-env")
            self.assertEqual(self.configure("--endpoint", "http://one", "--key", "k")[0]["key"], "k")
            self.assertEqual(self.configure("--pc", "laptop")[0]["key"], "k")
            del os.environ["CTT_KEY"]
            self.assertRaises(SystemExit, self.configure, "--endpoint", "http://one")

    def test_a_sync_without_a_key_leaves_no_lock(self):
        self.assertRaises(SystemExit, tracker.sync, [])
        self.assertFalse(os.path.exists(tracker.LOCK_PATH))


@unittest.skipIf(os.name == "nt", "POSIX modes")
class KeyFile(unittest.TestCase):
    def test_a_rewrite_keeps_it_private(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "config.json")
            tracker.save_json(path, {"key": "k"})
            os.chmod(path, 0o600)
            tracker.save_json(path, {"key": "k", "tray": False})
            self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)

    def test_every_file_is_private_also_one_an_older_version_left_open(self):
        with tempfile.TemporaryDirectory() as d:
            for name, write in (("state.json", lambda: tracker.save_json(path, {"files": {}})), ("tracker.log", lambda: tracker.log("x")),
                                ("power-buckets.json", lambda: tracker.power.save_buckets(path, {}))):
                path = os.path.join(d, name)
                with mock.patch.object(tracker, "LOG_PATH", path), mock.patch.object(tracker, "_verbose", False):
                    for old in (None, 0o644):
                        if old:
                            os.chmod(path, old)
                        write()
                        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600, (name, old))

    def test_the_temp_file_is_private_before_the_key_is_in_it(self):
        modes = []
        with tempfile.TemporaryDirectory() as d, \
                mock.patch.object(tracker.json, "dump", lambda data, f, **kw: modes.append(os.fstat(f.fileno()).st_mode & 0o777)):
            tracker.save_json(os.path.join(d, "config.json"), {"key": "k"})
        self.assertEqual(modes, [0o600])


class BehindAProxy(unittest.TestCase):
    """A company's web proxy cannot reach 127.0.0.1 of this PC, and has no business with the usage and the key."""

    def test_a_dashboard_on_this_pc_is_asked_directly(self):
        class Dashboard(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.rfile.read(int(self.headers.get("content-length") or 0))
                if self.path == "/redirect":
                    self.send_response(302)
                    self.send_header("Location", "/other")
                    self.end_headers()
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"code": "c"}')
            do_POST = do_GET

            def log_message(self, *args):
                pass
        server = http.server.HTTPServer(("127.0.0.1", 0), Dashboard)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        proxies = {"http_proxy": "http://127.0.0.1:9", "https_proxy": "http://127.0.0.1:9", "no_proxy": ""}  # nobody listens there
        for host in ("127.0.0.1", "localhost"):
            cfg = {"endpoint": "http://%s:%d" % (host, server.server_port), "key": "k"}
            with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, proxies), mock.patch.object(tracker.urllib.request, "_opener", None), \
                    mock.patch.object(tracker, "UPLOADED_PATH", os.path.join(d, "uploaded.json")), mock.patch.object(tracker.time, "sleep", lambda s: None):
                self.assertEqual(tracker.http_get(cfg, "/api/x"), b'{"code": "c"}')
                self.assertEqual(tracker.post(cfg, {}), {"code": "c"})
                # A local endpoint must stay local, even if it returns a redirect.
                with self.assertRaises(urllib.error.HTTPError) as error:
                    install.get_json(cfg["endpoint"] + "/redirect", "k")
                self.assertEqual(error.exception.code, 302)
                with self.assertRaisesRegex(RuntimeError, "HTTP 302"):
                    tracker.post(cfg, {}, "/redirect")
                self.assertEqual(tracker.limit_reset_call(cfg, "POST", {}), (200, {"code": "c"}))
                self.assertEqual(tray.fetch_open_code(cfg["endpoint"], "k"), "c")
                self.assertEqual(install.get_json(cfg["endpoint"] + "/api/whoami", "k"), {"code": "c"})


class SentOnElsewhere(unittest.TestCase):
    """urllib repeats the Authorization header at the address a redirect names, on any host: the key stays with the dashboard."""

    def test_no_request_with_a_key_follows_a_redirect(self):
        seen = []

        class Web(http.server.BaseHTTPRequestHandler):  # stands in for the web proxy, so that made-up hosts can answer
            def do_GET(self):
                self.rfile.read(int(self.headers.get("content-length") or 0))
                seen.append((self.path.split("/")[2], self.headers.get("Authorization")))
                self.send_response(302)
                self.send_header("Location", "http://elsewhere.example/")
                self.end_headers()
            do_POST = do_GET

            def log_message(self, *args):
                pass
        server = http.server.HTTPServer(("127.0.0.1", 0), Web)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cfg = {"endpoint": "http://dashboard.example", "key": "k"}
        calls = (lambda: install.get_json(cfg["endpoint"] + "/api/whoami", "k"), lambda: tracker.http_get(cfg, "/api/x"),
                 lambda: tray.fetch_open_code(cfg["endpoint"], "k"), lambda: tracker._fetch_usage("k"))
        with mock.patch.dict(os.environ, {"http_proxy": "http://127.0.0.1:%d" % server.server_port, "no_proxy": "", "NO_PROXY": ""}), \
                mock.patch.object(tracker, "USAGE_URL", cfg["endpoint"] + "/usage"), mock.patch.object(tracker.time, "sleep", lambda s: None):
            for call in calls:
                with self.assertRaisesRegex(urllib.error.HTTPError, "302.*elsewhere.example.*not followed"):
                    call()
            with self.assertRaisesRegex(RuntimeError, "HTTP 302"):
                tracker.post(cfg, {})
            self.assertEqual(tracker.limit_reset_call(cfg, "POST", {})[0], 302)
        self.assertEqual(set(seen), {("dashboard.example", "Bearer k")})



if __name__ == "__main__":
    unittest.main()
