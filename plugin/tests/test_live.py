import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401

import statusline  # noqa: E402
import tracker  # noqa: E402


def assistant(mid, out, ts="2026-10-14T10:00:00Z"):
    return json.dumps({
        "type": "assistant", "sessionId": "s1", "timestamp": ts, "cwd": "",
        "message": {"id": mid, "model": "claude-opus-5-5", "usage": {"input_tokens": 1, "output_tokens": out},
                    "content": []},
    })


class LiveBase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.patches = [
            mock.patch.object(tracker, "DATA_DIR", self.dir),
            mock.patch.object(tracker, "STATE_PATH", os.path.join(self.dir, "state.json")),
            mock.patch.object(tracker, "LOCK_PATH", os.path.join(self.dir, "sync.lock")),
            mock.patch.object(tracker, "LOG_PATH", os.path.join(self.dir, "tracker.log")),
            mock.patch.object(tracker, "LIMITS_PATH", os.path.join(self.dir, "limits.json")),
            # no router log unless a test writes one: the PC's real ~/.claude is never read
            mock.patch.object(tracker, "claude_dir", lambda: os.path.join(self.dir, "claude")),
            mock.patch.object(tracker, "load_config", lambda: {"endpoint": "https://x.invalid", "key": "k", "pc_name": "pc"}),
            # signed out unless a test signs in: the PC's real ~/.claude.json is never read
            mock.patch.object(tracker, "claude_json_paths", lambda: [os.path.join(self.dir, ".claude.json")]),
        ]
        for p in self.patches:
            p.start()
        self.sent = []
        p = mock.patch.object(tracker, "post", lambda _cfg, payload: self.sent.append(payload) or {})
        p.start()
        self.patches.append(p)
        self.transcript = os.path.join(self.dir, "s1.jsonl")

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        shutil.rmtree(self.dir, ignore_errors=True)

    def append(self, *lines):
        with open(self.transcript, "a", encoding="utf-8") as f:
            for line in lines:
                f.write(line + "\n")
        # a different mtime second even on fast runs
        st = os.stat(self.transcript)
        os.utime(self.transcript, (st.st_atime, st.st_mtime + len(self.sent) + 1))

    def sent_ids(self):
        return [m["message_id"] for p in self.sent for m in p["messages"]]


def chat_assistant(mid, out, text, ts="2026-10-14T10:00:01Z"):
    d = json.loads(assistant(mid, out, ts))
    d["message"]["content"] = [{"type": "text", "text": text}]
    return json.dumps(d)


def chat_user(text, ts="2026-10-14T10:00:00Z"):
    return json.dumps({"type": "user", "sessionId": "s1", "timestamp": ts, "message": {"role": "user", "content": text}})


class ShareChatsTest(LiveBase):
    def setUp(self):
        super().setUp()
        self.share = False
        p = mock.patch.object(tracker, "load_config", lambda: {
            "endpoint": "https://x.invalid", "key": "k", "pc_name": "pc", "share_chats": self.share})
        p.start()
        self.patches.append(p)

    def chat_rows(self):
        return [t for p in self.sent for t in p.get("chat_turns", [])]

    def test_off_sends_no_chat_and_no_first_prompt(self):
        self.append(chat_user("secret prompt"), chat_assistant("m1", 5, "secret answer"))
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(self.sent_ids(), ["m1"])
        self.assertNotIn("chat_turns", self.sent[0])
        self.assertNotIn("secret", json.dumps(self.sent))
        for s in self.sent[0]["sessions"]:
            self.assertNotIn("first_prompt", s)

    def test_on_sends_chat_incrementally_and_first_prompt(self):
        self.share = True
        self.append(chat_user("hello there"), chat_assistant("m1", 5, "hi"))
        tracker.sync([self.transcript], wait=0)
        self.assertEqual([(t["session_id"], t["turn"]) for t in self.chat_rows()], [("s1", 0)])
        self.assertEqual(self.sent[0]["sessions"][0]["first_prompt"], "hello there")
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(len(self.sent), 1, "unchanged file sends nothing")
        self.append(chat_assistant("m2", 5, "more", ts="2026-10-14T10:00:02Z"), chat_user("next"), chat_assistant("m3", 5, "ok"))
        tracker.sync([self.transcript], wait=0)
        sent_turns = [t["turn"] for t in self.sent[1]["chat_turns"]]
        self.assertEqual(sent_turns, [0, 1], "turn 0 changed and turn 1 is new")

    def test_turning_it_off_again_sends_no_more_chat(self):
        self.share = True
        self.append(chat_user("a"), chat_assistant("m1", 5, "b"))
        tracker.sync([self.transcript], wait=0)
        self.share = False
        self.append(chat_user("c"), chat_assistant("m2", 5, "d"))
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(len(self.chat_rows()), 1)
        self.assertNotIn("chat_turns", self.sent[1])

    def test_chat_version_change_resends_everything(self):
        self.share = True
        self.append(chat_user("a"), chat_assistant("m1", 5, "b"))
        tracker.sync([self.transcript], wait=0)
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(len(self.sent), 1)
        with mock.patch.object(tracker, "CHAT_VERSION", tracker.CHAT_VERSION + 1):
            tracker.sync([self.transcript], wait=0)
        self.assertEqual(len(self.sent), 2)
        self.assertEqual([t["turn"] for t in self.sent[1]["chat_turns"]], [0])
        self.assertEqual(self.sent[1]["messages"], [], "usage rows are not resent")


class ThrottleTest(unittest.TestCase):
    def test_slot_is_120_seconds_and_shared(self):
        d = tempfile.mkdtemp()
        try:
            path = os.path.join(d, "live.json")
            self.assertTrue(statusline.claim_live(1000, path))
            self.assertFalse(statusline.claim_live(1000 + 119, path))
            self.assertTrue(statusline.claim_live(1000 + 120, path))
            self.assertFalse(statusline.live_due(1000 + 121, path))
            self.assertTrue(statusline.claim_live(1000 + 122, path, force=True), "force always takes it")
            self.assertFalse(statusline.live_due(1000 + 200, path), "and the next caller waits")
            self.assertTrue(statusline.claim_live(500, path), "a clock that went backwards must not block uploads")
        finally:
            shutil.rmtree(d, ignore_errors=True)


class IncrementalTest(LiveBase):
    def test_new_lines_only_without_duplicates_or_gaps(self):
        self.append(assistant("m1", 5), assistant("m2", 6))
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(self.sent_ids(), ["m1", "m2"])
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(len(self.sent), 1, "unchanged file sends nothing")
        self.append(assistant("m3", 7))
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(self.sent_ids(), ["m1", "m2", "m3"], "only m3 is new")
        self.append(assistant("m4", 1), assistant("m5", 1))
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(self.sent_ids(), ["m1", "m2", "m3", "m4", "m5"])

    def test_half_written_line_is_picked_up_next_run(self):
        full = assistant("m2", 6)
        self.append(assistant("m1", 5))
        with open(self.transcript, "a", encoding="utf-8") as f:
            f.write(full[:20])  # the writer is mid-line
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(self.sent_ids(), ["m1"])
        with open(self.transcript, "a", encoding="utf-8") as f:
            f.write(full[20:] + "\n")
        st = os.stat(self.transcript)
        os.utime(self.transcript, (st.st_atime, st.st_mtime + 5))
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(self.sent_ids(), ["m1", "m2"], "no gap")

    def test_streamed_message_resent_only_when_counts_grow(self):
        self.append(assistant("m1", 5))
        tracker.sync([self.transcript], wait=0)
        self.append(assistant("m1", 9))  # same id, final counts
        tracker.sync([self.transcript], wait=0)
        self.assertEqual(self.sent_ids(), ["m1", "m1"])
        self.assertEqual(self.sent[-1]["messages"][0]["output_tokens"], 9)


class LockTest(LiveBase):
    def test_second_upload_skips_while_locked(self):
        self.append(assistant("m1", 5))
        with open(tracker.LOCK_PATH, "w") as f:
            f.write("123")
        self.assertEqual(tracker.sync([self.transcript], wait=0, stale=600), {"skipped": True})
        self.assertEqual(self.sent, [])
        self.assertTrue(os.path.exists(tracker.LOCK_PATH), "someone else's lock stays")

    def test_stale_lock_is_taken_over_and_released(self):
        self.append(assistant("m1", 5))
        with open(tracker.LOCK_PATH, "w") as f:
            f.write("123")
        old = time.time() - 11 * 60
        os.utime(tracker.LOCK_PATH, (old, old))
        tracker.sync([self.transcript], wait=0, stale=tracker.LIVE_LOCK_STALE)
        self.assertEqual(self.sent_ids(), ["m1"])
        self.assertFalse(os.path.exists(tracker.LOCK_PATH))


class StopHookTest(LiveBase):
    def run_hook(self, now):
        payload = json.dumps({"transcript_path": self.transcript})
        spawned = []
        with mock.patch.object(tracker, "spawn_detached", spawned.append), \
                mock.patch.object(sys, "stdin", io.StringIO(payload)), \
                mock.patch.object(tracker.time, "time", lambda: now), \
                mock.patch.object(statusline, "LIVE_PATH", os.path.join(self.dir, "live.json")):
            tracker.run_hook("stop")
        return spawned

    def test_turn_ends_share_the_120_second_slot(self):
        live = [["live", "--session", self.transcript, "--quiet"]]
        self.assertEqual(self.run_hook(1000), live)
        self.assertEqual(self.run_hook(1005), [], "throttled")
        self.assertEqual(self.run_hook(1000 + 120), live)

    def test_status_line_waits_behind_the_stop_hook_slot(self):
        live = os.path.join(self.dir, "live.json")
        with mock.patch.object(statusline, "LIVE_PATH", live), \
                mock.patch.object(statusline, "CONFIG_PATH", os.path.join(self.dir, "config.json")):
            with open(statusline.CONFIG_PATH, "w") as f:
                json.dump({"endpoint": "https://x.invalid", "key": "k"}, f)
            calls = []
            snap = {"windows": {"five_hour": {"used_pct": 1, "resets_at": 99999}}}
            self.run_hook(1000)
            self.assertFalse(statusline.maybe_upload(snap, {"transcript_path": "t.jsonl"}, 1100, calls.append))
            self.assertTrue(statusline.maybe_upload(snap, {"transcript_path": "t.jsonl"}, 1121, calls.append))
        self.assertEqual(calls, [["live", "--quiet", "--session", "t.jsonl"]])

    def test_no_op_without_config(self):
        with mock.patch.object(tracker, "load_config", lambda: {}):
            self.assertEqual(self.run_hook(1000), [])


class LimitsTest(LiveBase):
    def write_limits(self, pct, **extra):
        win = {"five_hour": {"used_pct": pct, "resets_at": int(time.time()) + 3600, "captured_at": 1}}
        with open(tracker.LIMITS_PATH, "w") as f:
            json.dump(dict({"windows": win}, **extra), f)

    def read_limits(self):
        with open(tracker.LIMITS_PATH) as f:
            return json.load(f)

    def test_limits_push_on_change_at_most_every_120_seconds(self):
        self.write_limits(10)
        self.assertEqual(tracker.push_limits(tracker.load_config()), 1)
        self.assertEqual(tracker.push_limits(tracker.load_config()), 0, "same reading is not re-sent")
        snap = self.read_limits()
        self.write_limits(11, uploaded_sig=snap["uploaded_sig"], limits_pushed_at=time.time() - 5)
        self.assertEqual(tracker.push_limits(tracker.load_config()), 0, "changed, but under 120 s since the last push")
        self.write_limits(11, uploaded_sig=snap["uploaded_sig"], limits_pushed_at=time.time() - 121)
        self.assertEqual(tracker.push_limits(tracker.load_config()), 1)
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(self.sent[0]["client_version"], tracker.CLIENT_VERSION)

    def test_another_accounts_limits_are_not_sent(self):
        with open(os.path.join(self.dir, ".claude.json"), "w") as f:
            json.dump({"oauthAccount": {"accountUuid": "u-1", "emailAddress": "alice@example.com"}}, f)
        self.write_limits(10, account="someone-else")
        self.assertEqual(tracker.push_limits(tracker.load_config()), 0)
        self.write_limits(10)  # taken while signed out
        self.assertEqual(tracker.push_limits(tracker.load_config()), 0)
        self.write_limits(10, account=tracker.account_hash())
        self.assertEqual(tracker.push_limits(tracker.load_config()), 1)
        self.assertEqual(self.sent[0]["account_email"], "alice@example.com")


if __name__ == "__main__":
    unittest.main()
