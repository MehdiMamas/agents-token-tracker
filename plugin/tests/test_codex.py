import base64
import contextlib
import io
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
import ctt_codex  # noqa: E402
import tracker  # noqa: E402

T = "2026-12-22T20:57:26.074Z"


def line(kind, payload, ts=T):
    return json.dumps({"timestamp": ts, "type": kind, "payload": payload}) + "\n"


def usage(rid, model="gpt-6.3-astra", **n):
    u = dict({"input_tokens": 100, "cached_input_tokens": 80, "cache_write_input_tokens": 0, "output_tokens": 7, "reasoning_output_tokens": 2}, **n)
    p = {"thread_id": "t1", "session_id": "s1", "response_id": rid, "usage": u}
    return line("token_usage_record", dict(p, model=model) if model else p)


def limits(pct, ts=T, limit_id="codex"):
    return line("event_msg", {"type": "token_count", "info": None, "rate_limits": {
        "limit_id": limit_id, "plan_type": "plus", "primary": {"used_percent": pct, "window_minutes": 300, "resets_at": 1797985539},
        "secondary": {"used_percent": 94.0, "window_minutes": 10080, "resets_at": 1798325965}}}, ts)


def meta(sid="t1", acct="acct-1", **more):
    p = dict({"id": sid, "cwd": "/x/app"}, **more)
    return line("session_meta", dict(p, creator_account_id=acct) if acct else p)


def prompt(text):
    return line("event_msg", {"type": "user_message", "message": text})


def item(kind, **more):
    return line("event_msg", {"type": "item_completed", "item": dict({"type": kind}, **more)})


def totals(total, last):
    return line("event_msg", {"type": "token_count", "info": {"total_token_usage": {"input_tokens": total}, "last_token_usage": {"input_tokens": last}}})


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.home = os.path.join(self.dir, "codex")
        self.logs = os.path.join(self.home, "sessions", "2026", "12", "22")
        os.makedirs(self.logs)
        for name, f in (("DATA_DIR", ""), ("CONFIG_PATH", "config.json"), ("CODEX_PATH", "codex.json"), ("LOG_PATH", "tracker.log"), ("LOCK_PATH", "sync.lock")):
            p = mock.patch.object(tracker, name, os.path.join(self.dir, f) if f else self.dir)
            p.start()
            self.addCleanup(p.stop)
        for p in (mock.patch.dict(os.environ, {"CODEX_HOME": self.home}), mock.patch.object(tracker, "is_paused", return_value=False)):
            p.start()
            self.addCleanup(p.stop)
        self.cfg = {"endpoint": "https://pc.test", "key": "k", "pc_name": "PC"}
        self.posts = []

    def write(self, name, *lines):
        path = os.path.join(self.logs, "rollout-" + name + ".jsonl")
        with open(path, "a", encoding="utf-8") as f:
            f.writelines(lines)
        return path

    def push(self, fail=None, cfg=None):
        def post(c, p, path):
            if fail:
                raise fail
            self.posts.append((path, p))
        with mock.patch.object(tracker, "post", side_effect=post):
            return tracker.push_logs(cfg or self.cfg, ctt_codex.Codex())

    def rows(self, key="messages"):
        return [r for _, p in self.posts for r in p[key]]


class CodexTest(Base):
    def test_reads_counts_and_never_chat_text(self):
        self.write("a", meta(), prompt("SECRET fix #12"), line("response_item", {"type": "message", "text": "SECRET token_usage_record"}), usage("r1"),
                   item("CommandExecution", command="pytest SECRETPATH", exit_code=1, status="failed"), limits(13))
        self.assertEqual(self.push(), 1)
        path, p = self.posts[0]
        self.assertEqual(path, "/api/ingest/codex-sessions")
        r, s = p["messages"][0], p["sessions"][0]
        self.assertEqual((r["message_id"], r["session_id"], r["model"], r["project"], r["input_tokens"], r["cache_read_tokens"], r["output_tokens"]),
                         ("codex:r1", "t1", "gpt-6.3-astra", "app", 20, 80, 7))
        self.assertEqual((s["session_id"], s["message_count"], s["is_subagent"], sum(s["errors"].values())), ("t1", 1, False, 1))
        self.assertEqual([(w["window_minutes"], w["used_pct"]) for w in p["limits"]], [(300, 13.0), (10080, 94.0)])
        self.assertEqual(p["account"], ctt_codex.account_hash("acct-1"))
        self.assertNotRegex(json.dumps(self.posts), "SECRET|acct-1")
        self.assertNotIn("first_prompt", s)

    def test_chat_text_goes_only_when_sharing_is_on(self):
        self.write("a", meta(), prompt("hello there"), usage("r1"))
        self.push(cfg=dict(self.cfg, share_chats=True))
        self.assertEqual(self.rows("sessions")[0]["first_prompt"], "hello there")
        self.assertIn("hello there", json.dumps(self.rows("chat_turns")))

    def test_model_from_the_turn_when_the_record_has_none(self):
        self.write("a", line("turn_context", {"model": "gpt-6.1-sol", "cwd": "/x/app"}), usage("r1", model=None))
        self.push()
        self.assertEqual(self.rows()[0]["model"], "gpt-6.1-sol")

    def test_zero_usage_and_half_written_lines_give_no_row(self):
        self.write("a", usage("r0", input_tokens=0, output_tokens=0), '{"type":"token_usage_record","payl')
        self.assertEqual(self.push(), 0)

    def test_older_logs_without_records_count_each_answer_once(self):
        ask = line("response_item", {"type": "reasoning"})
        self.write("a", meta(), ask, totals(100, 100), totals(100, 100), ask, totals(250, 150))
        self.assertEqual(self.push(), 2)
        self.assertEqual([r["input_tokens"] for r in self.rows()], [100, 150])

    def test_a_fork_does_not_count_what_it_inherited(self):
        ask = line("response_item", {"type": "reasoning"})
        self.write("a", meta(), ask, totals(100, 100), ask, totals(250, 150))
        self.write("b", meta("t2", forked_from_id="t1"), meta(), ask, totals(250, 150), usage("r9"))
        self.push()
        self.assertEqual(len({r["message_id"] for r in self.rows()}), 3)

    def test_subagents_belong_to_the_session_that_started_them(self):
        self.write("a", meta("kid", session_id="t1", parent_thread_id="t1", source={"subagent": {"thread_spawn": {"parent_thread_id": "t1", "agent_role": "scout"}}}), usage("r1"))
        self.push()
        s = self.rows("sessions")[0]
        self.assertEqual((s["session_id"], s["parent_session_id"], s["agent_kind"], s["subagent_type"]), ("t1/kid", "t1", "subagent", "scout"))

    def test_sends_only_what_is_new_and_retries_after_a_failure(self):
        self.write("a", meta(), usage("r1"), limits(1))
        self.assertEqual(self.push(fail=RuntimeError("upload failed: down")), 0)
        self.assertEqual(self.push(), 1)
        self.assertEqual(self.push(), 0)
        self.posts.clear()
        self.write("a", usage("r2"), limits(1), limits(2))
        self.push()
        self.assertEqual([r["message_id"] for r in self.rows()], ["codex:r1", "codex:r2"])  # the last stored answer again: its tools ran after it
        self.assertEqual([w["used_pct"] for w in self.rows("limits")], [2.0])
        self.assertEqual(self.rows("sessions")[0]["message_count"], 2)
        self.assertEqual(self.push(cfg=dict(self.cfg, endpoint="https://other.test")), 2)

    def test_a_server_without_codex_is_left_alone_for_a_while(self):
        self.write("a", usage("r1"))
        self.push(fail=RuntimeError("server refused upload: HTTP 404 "))
        self.assertEqual(self.push(), 0)
        self.assertEqual(self.posts, [])

    def test_off_switch_and_no_codex(self):
        self.write("a", usage("r1"))
        self.assertEqual(self.push(cfg=dict(self.cfg, codex=False)), 0)
        with mock.patch.dict(os.environ, {"CODEX_HOME": os.path.join(self.dir, "none")}):
            self.assertEqual(self.push(), 0)
        self.assertEqual(self.posts, [])

    def test_many_rows_go_in_batches_and_none_is_lost(self):
        for n in range(3):
            self.write("f%d" % n, *[usage("r%d-%d" % (n, i)) for i in range(4)])
        with mock.patch.object(tracker, "BATCH_MESSAGES", 3):
            self.assertEqual(self.push(), 12)
        self.assertEqual(len({r["message_id"] for r in self.rows()}), 12)
        self.assertGreater(len(self.posts), 1)

    def test_a_reading_is_kept_once_until_it_changes_and_other_limits_are_ignored(self):
        self.write("a", limits(50, "2026-12-22T10:00:00Z"), limits(50, "2026-12-22T10:01:00Z"), limits(51, "2026-12-22T10:02:00Z"), limits(1, limit_id="premium"))
        self.push()
        self.assertEqual([w["used_pct"] for w in self.rows("limits") if w["window_minutes"] == 300], [50.0, 51.0])

    def test_archive_replay_counts_a_response_once_and_omits_chat(self):
        old = os.path.join(self.home, "archived_sessions")
        os.makedirs(old)
        raw = (meta() + prompt("PRIVATE_ARCHIVE_TEXT") + usage("r1") + usage("r1")).encode()
        with open(os.path.join(old, "rollout-old.jsonl"), "wb") as f:
            f.write(raw)
        self.assertEqual(self.push(), 1)
        self.assertEqual(self.push(), 0)
        self.assertEqual([row["message_id"] for row in self.rows()], ["codex:r1"])
        self.assertNotIn("PRIVATE_ARCHIVE_TEXT", json.dumps(self.posts))

    def test_archived_and_compressed_logs_are_read_or_left_for_later(self):
        old = os.path.join(self.home, "archived_sessions")
        os.makedirs(old)
        with open(os.path.join(old, "rollout-old.jsonl"), "w") as f:
            f.write(usage("rold"))
        with open(os.path.join(self.logs, "rollout-z.jsonl.zst"), "wb") as f:
            f.write(ctt_codex._zstd.compress((usage("rz") * 2).encode()) if ctt_codex._zstd else b"x")
        with mock.patch.object(ctt_codex, "_zstd", None):
            self.assertEqual(self.push(), 1)
            self.assertEqual(tracker.load_json(tracker.CODEX_PATH, {})["waiting"], 1)
        if ctt_codex._zstd:
            self.assertEqual(self.push(), 1)
            self.assertEqual(self.push(), 0)

    def test_the_sign_in_gives_name_and_plan_to_its_own_account_only(self):
        claims = {"email": "a@example.com", "name": "A B", "https://api.openai.com/auth": {"chatgpt_plan_type": "plus"}}
        token = "h." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=") + ".sig"
        with open(os.path.join(self.home, "auth.json"), "w") as f:
            json.dump({"tokens": {"account_id": "acct-1", "access_token": "TOPSECRET", "id_token": token}}, f)
        self.write("a", meta(), usage("r1"))
        self.write("b", meta("t2", acct="acct-2"), usage("r2"))
        self.push()
        by = {p["account"]: p for _, p in self.posts}
        one, two = by[ctt_codex.account_hash("acct-1")], by[ctt_codex.account_hash("acct-2")]
        self.assertEqual((one["account_email"], one["account_name"], one["account_plan"]), ("a@example.com", "A B", "plus"))
        self.assertNotIn("account_email", two)
        self.assertNotRegex(json.dumps(self.posts), "acct-|TOPSECRET|" + token[2:20])

    def test_a_log_without_an_account_goes_where_its_limit_windows_fit_and_never_to_a_guess(self):
        self.write("a", meta(), usage("r1"), limits(1))
        self.write("b", meta("t2", acct=None), usage("r2"), limits(5))
        self.write("c", meta("t3", acct=None), usage("r3"))
        self.push()
        where = {r["message_id"]: p["account"] for _, p in self.posts for r in p["messages"]}
        self.assertEqual(where, {"codex:r1": ctt_codex.account_hash("acct-1"), "codex:r2": ctt_codex.account_hash("acct-1"), "codex:r3": ctt_codex.account_hash(None)})

    def test_configure_switch(self):
        with contextlib.redirect_stdout(io.StringIO()):
            tracker.main(["configure", "--codex", "off"])
        self.assertIs(tracker.load_json(tracker.CONFIG_PATH, {})["codex"], False)


FAKE = """import json, sys
for l in sys.stdin:
    m = json.loads(l)
    if m["method"] == "initialize":
        print("not json"); print(json.dumps({"id": 0, "result": {}}))
    elif m["method"] == "account/rateLimits/read":
        print(json.dumps({"id": m["id"], "result": {"accountId": ACCT, "rateLimits": {
            "primary": {"usedPercent": 19, "windowDurationMins": 300, "resetsAt": 4000000000},
            "secondary": {"usedPercent": 9, "windowDurationMins": 10080, "resetsAt": 4000500000}}}}))
    elif m["method"] == "account/usage/read":
        print(json.dumps({"id": m["id"], "result": {"dailyUsageBuckets": [{"startDate": "2026-12-26", "tokens": 89717707}, {"startDate": "x", "tokens": 1}]}}))
    sys.stdout.flush()
"""


class AccountTest(Base):
    """What Codex itself says of the account, for work that left no log here."""

    def ask(self, says="acct-1", signed="acct-1", script=None):
        os.makedirs(self.home, exist_ok=True)
        with open(os.path.join(self.home, "auth.json"), "w", encoding="utf-8") as f:
            json.dump({"tokens": {"account_id": signed}}, f)
        path = os.path.join(self.dir, "fake.py")
        with open(path, "w", encoding="utf-8") as f:
            f.write(script or "ACCT = %r\n" % says + FAKE)
        with mock.patch.object(ctt_codex, "find_codex", return_value=[sys.executable, path]):
            return self.push()

    def test_limits_and_days_arrive_without_any_log_and_only_once(self):
        self.assertEqual(self.ask(), 0)
        (path, p), = self.posts
        self.assertEqual((path, p["account"], p["messages"]), ("/api/ingest/codex-sessions", ctt_codex.account_hash("acct-1"), []))
        self.assertEqual([(l["window_minutes"], l["used_pct"], l["resets_at"]) for l in p["limits"]], [(300, 19.0, 4000000000), (10080, 9.0, 4000500000)])
        self.assertEqual(p["account_days"], [{"day": "2026-12-26", "tokens": 89717707}])
        self.assertNotIn("acct-1", json.dumps(p))
        self.ask()  # too soon to ask again
        with mock.patch.object(ctt_codex, "ASK_EVERY", 0):
            self.ask()  # asked, nothing new
        self.assertEqual(len(self.posts), 1)

    def test_checks_are_separate_from_history_and_require_a_successful_same_account_answer(self):
        with mock.patch.object(tracker.time, "time", return_value=1796576000) as clock:
            self.ask()
            clock.return_value += 300
            self.ask()
            self.assertEqual(len(self.posts), 2)
            (_, first), (_, second) = self.posts
            self.assertEqual(set(second), {"pc", "tool", "client_version", "account", "limit_checks"})
            self.assertEqual(second["limit_checks"], [dict(r, captured_at=clock.return_value) for r in first["limits"]])
            clock.return_value += 300
            self.ask(says="another")
            clock.return_value += 300
            self.ask(script="import sys; sys.exit(3)")
            self.assertEqual(len(self.posts), 2)
            clock.return_value += 900
            self.ask()
            self.assertEqual(self.posts[-1][1]["limits"], [dict(r, captured_at=clock.return_value) for r in first["limits"]])

    def test_another_account_or_a_broken_codex_sends_nothing(self):
        self.ask(says="acct-2")
        with mock.patch.object(ctt_codex, "ASK_EVERY", 0):
            self.ask(script="import sys; sys.exit(3)")
        self.assertEqual(self.posts, [])
        self.assertEqual(ctt_codex.ask_codex([os.path.join(self.dir, "none")]), {})

    def test_a_codex_that_hangs_is_given_up(self):
        path = os.path.join(self.dir, "hang.py")
        with open(path, "w", encoding="utf-8") as f:
            f.write("import sys\nfor l in sys.stdin: pass\n")
        self.assertEqual(ctt_codex.ask_codex([sys.executable, path], timeout=1), {})

    def test_an_unused_window_is_told_once_while_its_reset_slides(self):
        def reading(at, pct):
            return [{"window_minutes": 300, "used_pct": pct, "resets_at": at + 18000, "captured_at": at}]
        got, _, sent, checks = ctt_codex.news({}, reading(1000, 0.0), {})
        self.assertEqual(checks, [])
        self.assertEqual(len(got), 1)
        repeated = ctt_codex.news(sent, reading(4000, 0.0), {})
        self.assertEqual(repeated[0], [])
        self.assertEqual(repeated[3], [dict(got[0], captured_at=4000)])
        self.assertEqual(len(ctt_codex.news(sent, reading(4000, 2.0), {})[0]), 1)
        self.assertEqual(len(ctt_codex.news(sent, reading(20000, 0.0), {})[0]), 1)


if __name__ == "__main__":
    unittest.main()
