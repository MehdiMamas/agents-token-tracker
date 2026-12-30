"""Every reader gives the same format, and what is on the computer is all that decides which ones run."""
import json
import os
import sys
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
sys.path.insert(0, HERE)

import noreal  # noqa: E402,F401
import ctt_reader  # noqa: E402
import test_codex as tc  # noqa: E402
import tracker  # noqa: E402

CLAUDE = [
    {"type": "user", "sessionId": "c1", "cwd": "/x/app", "timestamp": "2026-12-22T10:00:00.000Z", "message": {"role": "user", "content": "fix it"}},
    {"type": "assistant", "sessionId": "c1", "cwd": "/x/app", "timestamp": "2026-12-22T10:00:05.000Z", "requestId": "q1", "message": {
        "id": "m1", "role": "assistant", "model": "claude-opus-5", "content": [{"type": "text", "text": "ok"}],
        "usage": {"input_tokens": 3, "output_tokens": 5, "cache_read_input_tokens": 7, "cache_creation_input_tokens": 0}}},
]


class Other(ctt_reader.Reader):
    """What a contributor writes for a new tool: where its files are and how to read one."""
    id, name = "other", "Other Tool"

    def __init__(self, folder):
        self.folder = folder

    def home(self):
        return self.folder

    def files(self):
        return [os.path.join(self.folder, f) for f in sorted(os.listdir(self.folder))]

    def read(self, path, rules, resolve_project, with_chat=False):
        got = tracker.READERS[1].read(path, rules, resolve_project, with_chat)
        for m in got["messages"]:
            m["message_id"] = m["message_id"].replace("codex:", "other:")
        return got


class ReadersTest(tc.Base):
    def setUp(self):
        super().setUp()
        self.claude = os.path.join(self.dir, "claude")
        p = mock.patch.object(tracker, "claude_dir", lambda: self.claude)
        p.start()
        self.addCleanup(p.stop)

    def claude_log(self):
        folder = os.path.join(self.claude, "projects", "x-app")
        os.makedirs(folder)
        with open(os.path.join(folder, "c1.jsonl"), "w", encoding="utf-8") as f:
            f.writelines(json.dumps(o) + "\n" for o in CLAUDE)

    def send_all(self):
        with mock.patch.object(tracker, "post", side_effect=lambda c, p, path: self.posts.append((path, p))):
            return tracker.push_all_logs(self.cfg)

    def test_every_reader_gives_the_same_format(self):
        self.claude_log()
        self.write("a", tc.meta(), tc.prompt("hello"), tc.usage("r1"), tc.limits(5))
        self.assertEqual([r.id for r in tracker.READERS], ["claude", "codex"])  # a new one needs a log in this test
        for r in tracker.READERS:
            with self.subTest(r.id):
                path, = r.files()
                got = r.read(path, tracker.load_rules(), lambda cwd: "app", True)
                self.assertEqual(len(got["messages"]), 1)
                self.assertEqual(ctt_reader.check(got), [])

    def test_check_names_what_is_wrong(self):
        got = {"messages": [{"message_id": "a"}, {"message_id": "a"}], "turns": [], "session": None, "limits": []}
        said = ctt_reader.check(got)
        for part in ("messages: model is missing", "messages: input_tokens is not a count", "messages: an id is there twice", "session: missing although there are messages"):
            self.assertIn(part, said)

    def test_only_what_is_there_is_found(self):
        self.assertEqual([r.name for r in tracker.found_readers({})], ["Codex"])
        self.claude_log()
        self.assertEqual([r.name for r in tracker.found_readers({})], ["Claude Code", "Codex"])
        with mock.patch.dict(os.environ, {"CODEX_HOME": os.path.join(self.dir, "none")}):
            self.assertEqual([r.name for r in tracker.found_readers({})], ["Claude Code"])

    def test_a_new_tool_needs_only_its_reader(self):
        folder = os.path.join(self.dir, "other")
        os.makedirs(folder)
        with open(os.path.join(folder, "one.jsonl"), "w", encoding="utf-8") as f:
            f.writelines([tc.meta("o1"), tc.usage("r1"), tc.limits(5)])
        with mock.patch.object(tracker, "READERS", tracker.READERS + [Other(folder)]):
            self.assertEqual(self.send_all(), {"codex": 0, "other": 1})
            self.assertEqual(self.send_all(), {"codex": 0, "other": 0})
        (path, p), = self.posts
        self.assertEqual((path, p["tool"], p["messages"][0]["message_id"]), ("/api/ingest/logs", "other", "other:r1"))
        self.assertNotEqual(p["account"], tc.ctt_codex.account_hash("acct-1"))  # the same id at another tool is another account

    def test_a_failing_tool_does_not_stop_another(self):
        self.write("a", tc.meta(), tc.usage("r1"))
        with mock.patch.object(tracker, "sync", side_effect=RuntimeError("no")), mock.patch.object(tracker, "keep_limits"), \
                mock.patch.object(tracker, "load_config", return_value=self.cfg), \
                mock.patch.object(tracker, "post", side_effect=lambda c, p, path: self.posts.append((path, p))):
            self.assertEqual(tracker.run_live(None, all_files=True), 1)
        self.assertEqual([m["message_id"] for m in self.rows()], ["codex:r1"])

    def test_limits_of_the_signed_in_account_for_the_tray(self):
        with open(os.path.join(self.home, "auth.json"), "w") as f:
            json.dump({"tokens": {"account_id": "acct-1"}}, f)
        self.write("a", tc.meta(), tc.usage("r1"), tc.limits(5))
        self.write("b", tc.meta("t2", acct="acct-2"), tc.usage("r2"), tc.limits(77))
        self.send_all()
        codex = tracker.READERS[1]
        self.assertEqual(tracker.reader_limits(codex, 1797985000), {"five_hour": 5.0, "seven_day": 94.0})
        self.assertEqual(tracker.reader_limits(codex, 1797990000), {"seven_day": 94.0})


if __name__ == "__main__":
    unittest.main()
