import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401

import tracker  # noqa: E402


def line(**kw):
    return json.dumps(dict({"sessionId": "s1", "cwd": "/tmp/x", "timestamp": "2026-10-01T10:00:00Z"}, **kw))


class ReclassifyTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.saved = {k: getattr(tracker, k) for k in ("DATA_DIR", "CONFIG_PATH", "STATE_PATH", "LOCK_PATH", "LOG_PATH", "post", "all_transcripts", "claude_dir")}
        self.addCleanup(lambda: [setattr(tracker, k, v) for k, v in self.saved.items()])
        tracker.DATA_DIR = self.dir
        tracker.claude_dir = lambda: os.path.join(self.dir, "claude")  # never the PC's real ~/.claude
        tracker.CONFIG_PATH = os.path.join(self.dir, "config.json")
        tracker.STATE_PATH = os.path.join(self.dir, "state.json")
        tracker.LOCK_PATH = os.path.join(self.dir, "sync.lock")
        tracker.LOG_PATH = os.path.join(self.dir, "tracker.log")
        with open(tracker.CONFIG_PATH, "w") as f:
            json.dump({"endpoint": "http://x", "key": "k", "pc_name": "pc"}, f)
        self.sent = []
        tracker.post = lambda cfg, payload: self.sent.append(payload) or {}
        self.transcript = os.path.join(self.dir, "t.jsonl")
        with open(self.transcript, "w") as f:
            f.write(line(type="user", message={"role": "user", "content": "go"}) + "\n")
            f.write(line(type="assistant", message={
                "id": "m1", "model": "claude-opus-5-5", "usage": {"output_tokens": 5},
                "content": [{"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "/a"}}]}) + "\n")

    def test_unchanged_file_is_skipped_until_the_rules_version_changes(self):
        tracker.sync([self.transcript])
        self.assertEqual(self.sent[-1]["messages"][0]["category"], "lookup")
        n = len(self.sent)
        tracker.sync([self.transcript])
        self.assertEqual(len(self.sent), n)  # nothing changed: nothing sent
        # State written by an older plugin has no rules version: the file is re-read and re-sent.
        state = tracker.load_state()
        del state["files"][self.transcript]["rules"]
        tracker.save_json(tracker.STATE_PATH, state)
        tracker.sync([self.transcript])
        self.assertEqual(len(self.sent), n + 1)
        self.assertEqual(self.sent[-1]["rules_version"], tracker.load_rules().version)
        self.assertEqual(self.sent[-1]["messages"][0]["category"], "lookup")

    def test_advisor_rows_reach_the_server_for_a_file_uploaded_before_they_were_counted(self):
        with open(self.transcript, "a") as f:
            f.write(line(type="assistant", message={
                "id": "m2", "model": "claude-opus-5-5",
                "usage": {"output_tokens": 3, "iterations": [
                    {"type": "advisor_message", "model": "claude-fable-5-2", "input_tokens": 50, "output_tokens": 4}]},
                "content": [{"type": "text", "text": "x"}]}) + "\n")
        tracker.sync([self.transcript])
        # Simulate state from the plugin version that did not count advisor calls: older rules version, no advisor id.
        state = tracker.load_state()
        entry = state["files"][self.transcript]
        entry["rules"] = tracker.load_rules().version - 1
        entry["msgs"].pop("m2:advisor:0")
        tracker.save_json(tracker.STATE_PATH, state)
        self.sent.clear()
        tracker.sync([self.transcript])
        ids = [m["message_id"] for p in self.sent for m in p.get("messages", [])]
        self.assertIn("m2:advisor:0", ids)

    def test_reclassify_command_resends_everything(self):
        tracker.sync([self.transcript])
        n = len([p for p in self.sent if p.get("messages")])
        tracker.all_transcripts = lambda: [self.transcript]
        self.assertEqual(tracker.main(["reclassify", "--quiet"]), 0)
        self.assertEqual(len([p for p in self.sent if p.get("messages")]), n + 1)


if __name__ == "__main__":
    unittest.main()
