import json
import os
import sys
import unittest
import unittest.mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import noreal  # noqa: E402,F401
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import ctt_router  # noqa: E402
import tracker  # noqa: E402
from test_live import LiveBase  # noqa: E402


def entry(sid="s1", ts="2026-10-16T10:00:00Z", **kw):
    d = {"ts": ts, "sessionId": sid, "mod": "model-router", "purpose": "classify", "model": "claude-haiku-5-5",
         "inputTokens": 100, "outputTokens": 5, "cacheReadTokens": 20, "answered": True, "estimated": False}
    d.update(kw)
    return json.dumps(d)


class RouterBase(LiveBase):
    def setUp(self):
        super().setUp()
        self.claude = os.path.join(self.dir, "claude")
        os.makedirs(os.path.join(self.claude, "model-router"))
        self.log = ctt_router.log_path(self.claude)
        p = unittest.mock.patch.object(tracker, "claude_dir", lambda: self.claude)
        p.start()
        self.patches.append(p)

    def write(self, text, mode="a"):
        with open(self.log, mode, encoding="utf-8", newline="") as f:
            f.write(text)

    def sync(self):
        self.sent.clear()
        return tracker.sync([])

    def rows(self):
        return [m for p in self.sent for m in p["messages"]]


class TestRouterLog(RouterBase):
    def test_row_shape_and_session(self):
        self.write(entry(cacheCreationTokens=7) + "\n")
        self.assertEqual(self.sync()["router_rows"], 1)
        m = self.rows()[0]
        self.assertTrue(m["message_id"].startswith("mr:"))
        self.assertEqual(m["session_id"], "mr:s1")
        for k, v in {"model": "claude-haiku-5-5", "category": "router", "agent_kind": "router", "is_subagent": True,
                     "turn": 0, "branch": None, "input_tokens": 100, "output_tokens": 5, "cache_read_tokens": 20,
                     "cache_write_tokens": 7, "web_search_requests": 0, "web_fetch_requests": 0}.items():
            self.assertEqual(m[k], v, k)
        s = self.sent[0]["sessions"][0]
        self.assertEqual((s["session_id"], s["parent_session_id"], s["agent_kind"], s["message_count"], s["category"]),
                         ("mr:s1", "s1", "router", 1, "router"))

    def test_incremental_and_partial_line(self):
        self.write(entry(ts="2026-10-16T10:00:00Z") + "\n" + entry(ts="2026-10-16T10:01:00Z")[:30])
        self.assertEqual(self.sync()["router_rows"], 1)
        self.assertEqual(self.sync()["router_rows"], 0)
        self.write(entry(ts="2026-10-16T10:01:00Z")[30:] + "\n")
        self.assertEqual(self.sync()["router_rows"], 1)
        self.write(entry(ts="2026-10-16T10:02:00Z") + "\n")
        self.sync()
        s = self.sent[0]["sessions"][0]
        self.assertEqual((s["message_count"], s["first_ts"], s["last_ts"]), (3, "2026-10-16T10:00:00Z", "2026-10-16T10:02:00Z"))

    def test_malformed_lines_skipped(self):
        self.write("not json\n[]\n" + json.dumps({"ts": "x"}) + "\n" + entry() + "\n")
        self.assertEqual(self.sync()["router_rows"], 1)

    def test_rotation_resets_offset(self):
        self.write(entry(ts="2026-10-16T10:00:00Z", inputTokens=111) + "\n" + entry(ts="2026-10-16T10:01:00Z") + "\n")
        self.sync()
        self.write(entry(ts="2026-10-16T11:00:00Z") + "\n", mode="w")  # shorter file
        self.assertEqual(self.sync()["router_rows"], 1)

    def test_dry_run_and_failed_post_keep_offset(self):
        self.write(entry() + "\n")
        self.assertEqual(tracker.sync([], dry_run=True)["router_rows"], 1)
        self.assertEqual(self.sent, [])
        def boom(*a):
            raise RuntimeError("down")
        with unittest.mock.patch.object(tracker, "post", boom):
            with self.assertRaises(RuntimeError):
                tracker.sync([])
        self.assertEqual(self.sync()["router_rows"], 1)

    def test_project_from_parent_transcript(self):
        proj = os.path.join(self.claude, "projects", "p")
        os.makedirs(proj)
        with open(os.path.join(proj, "s1.jsonl"), "w") as f:
            f.write(json.dumps({"type": "summary"}) + "\n" + json.dumps({"cwd": os.path.join(self.dir, "myrepo")}) + "\n")
        self.write(entry() + "\n")
        self.sync()
        self.assertEqual(self.rows()[0]["project"], "myrepo")

    def test_no_log_is_fine(self):
        self.assertEqual(self.sync()["router_rows"], 0)

    def test_force_sends_the_whole_log_again(self):
        self.write(entry(ts="2026-10-16T10:00:00Z") + "\n" + entry(ts="2026-10-16T10:01:00Z") + "\n")
        self.sync()
        first = self.rows()
        self.sent.clear()
        self.assertEqual(tracker.sync([], force=True)["router_rows"], 0, "--session FILE --force is about that session only")
        self.assertEqual(tracker.sync([], force=True, stamp_catchup=True)["router_rows"], 2)
        self.assertEqual(self.rows(), first)
        self.assertEqual(self.sent[0]["sessions"][0]["message_count"], 2, "counted from the start, not on top of the first time")
        self.assertEqual(self.sync()["router_rows"], 0)
        self.write(entry(ts="2026-10-16T10:02:00Z") + "\n")
        self.assertEqual(self.sync()["router_rows"], 1)
        self.assertEqual(self.sent[0]["sessions"][0]["message_count"], 3)


def decision(sid="d1", t=1792441276482, event="agent", **kw):
    d = {"t": t, "turn": 1, "role": "root", "event": event, "classifier": "delegated", "classifierModel": "claude-sonnet-5-5",
         "tier": "medium", "reason": "stated medium, classifier kept medium: classifier said medium (SECRET PROMPT TEXT)",
         "statedTier": "medium", "model": "claude-sonnet-5-5", "previous": "claude-opus-5-5", "skipped": None,
         "opus": False, "tokens": 5, "session": sid}
    d.update(kw)
    return json.dumps(d)


class TestDecisionLog(RouterBase):
    def setUp(self):
        super().setUp()
        self.ddir = ctt_router.decisions_dir(self.claude)
        os.makedirs(self.ddir)

    def dwrite(self, name, text, mode="a"):
        with open(os.path.join(self.ddir, name), mode, encoding="utf-8", newline="") as f:
            f.write(text)

    def events(self):
        return [e for p in self.sent for e in p.get("router_events", [])]

    def test_parse_and_whitelist_drops_prompt_text(self):
        self.dwrite("a.jsonl", decision(prompt="SECRET PROMPT", brief="SECRET BRIEF", task="SECRET TASK",
                                        subagentType="Explore", template="find") + "\n")
        self.assertEqual(self.sync()["router_events"], 1)
        e = self.events()[0]
        self.assertEqual((e["session_id"], e["kind"], e["tier"], e["model"], e["requested_model"], e["stated_tier"]),
                         ("d1", "agent", "medium", "claude-sonnet-5-5", "claude-opus-5-5", "medium"))
        self.assertEqual((e["subagent_type"], e["template"], e["skipped"]), ("Explore", "find", False))
        self.assertEqual(e["ts"], "2026-10-19T20:21:16.482Z")
        self.assertNotIn("SECRET", json.dumps(self.sent))
        self.assertTrue(set(e) <= {"session_id", "ts", "kind", "turn", "role", "tier", "model", "requested_model",
                                   "stated_tier", "classifier_model", "reason", "skipped", "skip_reason",
                                   "subagent_type", "template", "esc_rule", "esc_from", "esc_to", "esc_step", "job_id", "child_agent_id",
                                   "child_session", "parent_session"})

    def test_job_links_uploaded_and_absent_on_old_lines(self):
        self.dwrite("a.jsonl", decision(jobId="ab12cd34", childAgentId="a1b2c3", childSession="w1", parentSession="d1", t=1792441276000) + "\n"
                    + decision(t=1792441277000) + "\n")
        self.assertEqual(self.sync()["router_events"], 2)
        new, old = self.events()
        self.assertEqual((new["job_id"], new["child_agent_id"], new["child_session"], new["parent_session"]), ("ab12cd34", "a1b2c3", "w1", "d1"))
        self.assertFalse({"job_id", "child_agent_id", "child_session", "parent_session"} & set(old))

    def test_reason_cut_and_skip_reason(self):
        self.dwrite("a.jsonl", decision(skipped="tier stated by the delegating session", reason="x" * 300) + "\n")
        self.sync()
        e = self.events()[0]
        self.assertEqual(len(e["reason"]), 80)
        self.assertEqual((e["skipped"], e["skip_reason"]), (True, "tier stated by the delegating session"))

    def test_escalation_fields(self):
        self.dwrite("a.jsonl", decision(event="escalation", escalation={"rule": "errors", "from": "h", "to": "o", "step": 3, "errors": 3}) + "\n")
        self.sync()
        e = self.events()[0]
        self.assertEqual((e["kind"], e["esc_rule"], e["esc_from"], e["esc_to"], e["esc_step"]), ("escalation", "errors", "h", "o", 3))

    def test_outcome_fields(self):
        self.dwrite("a.jsonl", decision(event="outcome", state="finished", endState="done", toolCalls=17, toolErrors=2, prs=[12, "x"],
                                        prUrl="https://github.com/o/r/pull/12", durationMs=5000, turnReason="answer", answer="never sent") + "\n")
        self.sync()
        e = self.events()[0]
        self.assertEqual((e["kind"], e["state"], e["end_state"], e["tool_calls"], e["tool_errors"], e["prs"], e["duration_ms"], e["turn_reason"]),
                         ("outcome", "finished", "done", 17, 2, [12], 5000, "answer"))
        self.assertEqual(e["pr_url"], "https://github.com/o/r/pull/12")
        self.assertNotIn("never sent", json.dumps(e))

    def test_outcome_without_new_fields_has_none(self):
        self.dwrite("a.jsonl", decision(event="outcome", state="failed", toolCalls=0) + "\n")
        self.sync()
        e = self.events()[0]
        self.assertEqual((e["state"], e["tool_calls"]), ("failed", 0))
        self.assertNotIn("end_state", e)
        self.assertNotIn("tool_errors", e)

    def test_malformed_and_unknown_kinds_skipped(self):
        self.dwrite("a.jsonl", "nope\n[]\n" + decision(event="other") + "\n" + json.dumps({"event": "turn"}) + "\n" + decision() + "\n")
        self.assertEqual(self.sync()["router_events"], 1)

    def test_offsets_per_file_and_partial_line(self):
        self.dwrite("a.jsonl", decision(t=1792441276000) + "\n" + decision(t=1792441277000)[:30])
        self.dwrite("b.jsonl", decision(sid="d2") + "\n")
        self.assertEqual(self.sync()["router_events"], 2)
        self.assertEqual(self.sync()["router_events"], 0)
        self.dwrite("a.jsonl", decision(t=1792441277000)[30:] + "\n")
        self.assertEqual(self.sync()["router_events"], 1)
        self.assertEqual(self.sync()["router_events"], 0)

    def test_failed_post_and_dry_run_keep_offset(self):
        self.dwrite("a.jsonl", decision() + "\n")
        self.assertEqual(tracker.sync([], dry_run=True)["router_events"], 1)
        self.assertEqual(self.sent, [])
        def boom(*a):
            raise RuntimeError("down")
        with unittest.mock.patch.object(tracker, "post", boom):
            tracker.sync([])
        self.assertEqual(self.sync()["router_events"], 1)

    def test_force_sends_every_decision_again(self):
        self.dwrite("a.jsonl", decision() + "\n")
        self.sync()
        self.assertEqual(tracker.sync([], force=True, stamp_catchup=True, dry_run=True)["router_events"], 1)
        self.assertEqual(self.sync()["router_events"], 0, "a dry run changes nothing")
        def boom(*a):
            raise RuntimeError("down")
        with unittest.mock.patch.object(tracker, "post", boom):
            tracker.sync([], force=True, stamp_catchup=True)
        self.assertEqual(self.sync()["router_events"], 1, "what did not arrive goes with the next sync")
        self.assertEqual(tracker.sync([], force=True)["router_events"], 0)
        self.assertEqual(tracker.sync([], force=True, stamp_catchup=True)["router_events"], 1)
        self.assertEqual(self.sync()["router_events"], 0)

    def flag(self):
        with open(tracker.STATE_PATH, encoding="utf-8") as f:
            return json.load(f).get("router_outcomes_backfilled")

    def test_backfill_rereads_everything_once(self):
        self.dwrite("a.jsonl", decision(t=1792441276000) + "\n")
        self.sync()
        # State from before 1.16.5: offset past the line, no flag.
        with open(tracker.STATE_PATH, encoding="utf-8") as f:
            st = json.load(f)
        st.pop("router_outcomes_backfilled", None)
        with open(tracker.STATE_PATH, "w", encoding="utf-8") as f:
            json.dump(st, f)
        self.assertEqual(self.sync()["router_events"], 1)
        self.assertTrue(self.flag())
        self.assertEqual(self.sync()["router_events"], 0)
        self.dwrite("a.jsonl", decision(t=1792441277000) + "\n")
        self.assertEqual(self.sync()["router_events"], 1)

    def test_backfill_flag_unset_after_failed_post_or_dry_run(self):
        self.dwrite("a.jsonl", decision() + "\n")
        tracker.sync([], dry_run=True)
        self.assertFalse(os.path.exists(tracker.STATE_PATH) and self.flag())
        def boom(*a):
            raise RuntimeError("down")
        with unittest.mock.patch.object(tracker, "post", boom):
            tracker.sync([])
        self.assertFalse(self.flag())
        self.assertEqual(self.sync()["router_events"], 1)
        self.assertTrue(self.flag())

    def test_size_cap_batches(self):
        evs = [ctt_router.event_row(decision(t=1792441276000 + i, reason="y" * 80).encode()) for i in range(500)]
        bs = ctt_router.batches(evs, cap=10_000)
        self.assertGreater(len(bs), 1)
        self.assertEqual(sum(len(b) for b in bs), 500)
        for b in bs:
            self.assertLessEqual(len(json.dumps(b, separators=(",", ":"))), 10_000)
        for b in ctt_router.batches(evs):
            self.assertLessEqual(len(json.dumps(b, separators=(",", ":"))), 50_000)

    def test_upload_batches_each_under_50kb(self):
        self.dwrite("a.jsonl", "".join(decision(t=1792441276000 + i, reason="z" * 80) + "\n" for i in range(800)))
        self.assertEqual(self.sync()["router_events"], 800)
        posts = [p for p in self.sent if "router_events" in p]
        self.assertGreater(len(posts), 1)
        for p in posts:
            self.assertLess(len(json.dumps(p, separators=(",", ":"))), 50_000)
        self.assertEqual(len(self.events()), 800)

    def test_no_dir_is_fine(self):
        os.rmdir(self.ddir)
        self.assertEqual(self.sync()["router_events"], 0)


if __name__ == "__main__":
    unittest.main()

