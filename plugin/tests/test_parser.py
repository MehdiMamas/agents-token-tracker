import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts"))

import noreal  # noqa: E402,F401

from ctt_categories import load_rules  # noqa: E402
from ctt_parser import parse_transcript, work_branch  # noqa: E402

RULES = load_rules()
SID = "11111111-2222-3333-4444-555555555555"


def project(cwd):
    return os.path.basename(cwd.replace("\\", "/").rstrip("/")) or "unknown"


def user(text, **extra):
    line = {"type": "user", "sessionId": SID, "cwd": "/work/demo", "gitBranch": "main",
            "timestamp": "2026-10-01T10:00:00Z", "message": {"role": "user", "content": text}}
    line.update(extra)
    return line


def tool_result(tool_id, **extra):
    line = {"type": "user", "sessionId": SID, "cwd": "/work/demo", "toolUseResult": {"stdout": "secret output"},
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tool_id, "content": "x"}]}}
    line.update(extra)
    return line


def assistant(mid, usage, content=None, model="claude-opus-5-5", ts="2026-10-01T10:00:05Z", **extra):
    line = {"type": "assistant", "sessionId": SID, "cwd": "/work/demo", "gitBranch": "main", "timestamp": ts,
            "message": {"id": mid, "model": model, "role": "assistant", "usage": usage,
                        "content": content or [{"type": "text", "text": "assistant prose"}]}}
    line.update(extra)
    return line


def use(tool_id, name, **inp):
    return {"type": "tool_use", "id": tool_id, "name": name, "input": inp}


def usage(inp=0, out=0, read=0, write=0, w5=None, w1=None, **extra):
    u = {"input_tokens": inp, "output_tokens": out, "cache_read_input_tokens": read,
         "cache_creation_input_tokens": write}
    if w5 is not None or w1 is not None:
        u["cache_creation"] = {"ephemeral_5m_input_tokens": w5 or 0, "ephemeral_1h_input_tokens": w1 or 0}
    u.update(extra)
    return u


class ParserTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir)

    def write(self, lines, rel=SID + ".jsonl"):
        path = os.path.join(self.dir, *rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            for line in lines:
                f.write((line if isinstance(line, str) else json.dumps(line)) + "\n")
        return path

    def parse(self, path):
        return parse_transcript(path, RULES, project)

    def test_dedupes_by_message_id_keeping_final_usage(self):
        path = self.write([
            user("fix the bug"),
            assistant("msg_1", usage(inp=10, out=1, read=500), [{"type": "thinking", "thinking": ""}]),
            assistant("msg_1", usage(inp=10, out=40, read=500), [use("tu_1", "Edit", file_path="/x")]),
            assistant("msg_1", usage(inp=10, out=120, read=500, write=30), [use("tu_2", "Read", file_path="/y")]),
            # A later duplicate with zeros must not overwrite the real counts.
            assistant("msg_1", usage(), [use("tu_2", "Read", file_path="/y")]),
            tool_result("tu_1"),
            assistant("msg_2", usage(inp=5, out=7, read=600)),
        ])
        out = self.parse(path)
        ids = [m["message_id"] for m in out["messages"]]
        self.assertEqual(ids, ["msg_1", "msg_2"])
        m1 = out["messages"][0]
        self.assertEqual((m1["input_tokens"], m1["output_tokens"], m1["cache_read_tokens"], m1["cache_write_tokens"]),
                         (10, 120, 500, 30))
        # Tool uses repeated across streamed copies count once.
        self.assertEqual(out["session"]["tools"], {"Edit": 1, "Read": 1})
        self.assertEqual(out["session"]["message_count"], 2)

    def test_advisor_iterations_become_extra_rows_without_changing_order_or_counts(self):
        its = [
            {"type": "message", "input_tokens": 1, "output_tokens": 2},
            {"type": "advisor_message", "model": "claude-fable-5-2", "input_tokens": 100, "output_tokens": 30,
             "cache_read_input_tokens": 400},
            {"type": "advisor_message", "model": "claude-fable-5-2", "input_tokens": 50, "output_tokens": 9,
             "cache_creation_input_tokens": 70, "cache_creation": {"ephemeral_5m_input_tokens": 20, "ephemeral_1h_input_tokens": 50}},
        ]
        path = self.write([
            user("ask the advisor"),
            assistant("msg_1", usage(inp=10, out=5, iterations=its), [use("tu_1", "Read", file_path="/x")]),
            assistant("msg_2", usage(inp=3, out=4)),
        ])
        out = self.parse(path)
        rows = out["messages"]
        self.assertEqual([m["message_id"] for m in rows if ":advisor:" not in m["message_id"]], ["msg_1", "msg_2"])
        adv = [m for m in rows if ":advisor:" in m["message_id"]]
        self.assertEqual([m["message_id"] for m in adv], ["msg_1:advisor:0", "msg_1:advisor:1"])
        self.assertEqual([m["model"] for m in adv], ["claude-fable-5-2"] * 2)
        self.assertEqual((adv[0]["input_tokens"], adv[0]["output_tokens"], adv[0]["cache_read_tokens"]), (100, 30, 400))
        self.assertEqual((adv[1]["cache_write_5m_tokens"], adv[1]["cache_write_1h_tokens"]), (20, 50))
        self.assertEqual(len(rows), 4)
        self.assertEqual(out["session"]["message_count"], 2)
        self.assertEqual(out["session"]["tools"], {"Read": 1})

    def test_advisor_rows_take_the_parent_category_and_do_not_vote_for_the_session(self):
        adv = {"type": "advisor_message", "model": "claude-fable-5-2", "input_tokens": 5, "output_tokens": 1}
        path = self.write([
            user("look"),
            assistant("msg_1", usage(inp=1, out=1, iterations=[adv]), [use("tu_1", "Read", file_path="/x")]),
        ])
        out = self.parse(path)
        parent, child = out["messages"][0], out["messages"][1]
        self.assertEqual(child["message_id"], "msg_1:advisor:0")
        self.assertEqual(child["category"], parent["category"])
        self.assertEqual(out["session"]["category"], parent["category"])

    def test_advisor_id_seen_twice_keeps_the_larger_usage(self):
        def adv(i, o):
            return {"type": "advisor_message", "model": "claude-fable-5-2", "input_tokens": i, "output_tokens": o}
        path = self.write([
            user("go"),
            assistant("msg_1", usage(out=1, iterations=[adv(10, 2)])),
            assistant("msg_1", usage(out=5, iterations=[adv(10, 40)])),
            assistant("msg_1", usage(out=5, iterations=[adv(0, 0)])),
        ])
        rows = [m for m in self.parse(path)["messages"] if ":advisor:" in m["message_id"]]
        self.assertEqual([(m["message_id"], m["output_tokens"]) for m in rows], [("msg_1:advisor:0", 40)])

    def test_advisor_iteration_without_a_model_is_skipped_and_ids_count_advisors_only(self):
        its = [
            {"type": "message", "input_tokens": 1},
            {"type": "advisor_message", "input_tokens": 7},
            {"type": "advisor_message", "model": "claude-fable-5-2", "input_tokens": 9},
        ]
        path = self.write([user("go"), assistant("msg_1", usage(out=1, iterations=its))])
        rows = [m for m in self.parse(path)["messages"] if ":advisor:" in m["message_id"]]
        self.assertEqual([(m["message_id"], m["input_tokens"]) for m in rows], [("msg_1:advisor:0", 9)])

    def test_write_target_path_is_classified_but_never_uploaded(self):
        path = self.write([
            user("go"),
            assistant("m1", usage(out=1), [use("t1", "Write", file_path="/tmp/secret-proj-name/out.txt")]),
            assistant("m2", usage(out=1), [use("t2", "Write", file_path="/work/demo/secret-repo-file.py")]),
        ])
        out = self.parse(path)
        self.assertEqual([m["category"] for m in out["messages"]], ["scratch", "build"])
        blob = json.dumps(out, default=str)
        for word in ("secret-proj-name", "secret-repo-file", "out.txt"):
            self.assertNotIn(word, blob)

    def test_skips_synthetic_and_idless_messages(self):
        path = self.write([
            user("hi"),
            assistant("msg_a", usage(inp=1, out=2), model="<synthetic>"),
            {"type": "assistant", "sessionId": SID, "message": {"model": "claude-opus-5-5", "usage": usage(out=3)}},
            "not json at all",
            assistant("msg_b", usage(inp=1, out=2)),
        ])
        out = self.parse(path)
        self.assertEqual([m["message_id"] for m in out["messages"]], ["msg_b"])

    def test_empty_transcript_returns_none(self):
        path = self.write([user("hello"), {"type": "summary", "summary": "x"}])
        self.assertIsNone(self.parse(path))

    def test_cache_write_split_and_fallback(self):
        path = self.write([
            user("go"),
            assistant("m1", usage(write=100, w5=40, w1=60)),
            assistant("m2", usage(write=80)),
        ])
        m1, m2 = self.parse(path)["messages"]
        self.assertEqual((m1["cache_write_5m_tokens"], m1["cache_write_1h_tokens"]), (40, 60))
        # No TTL split recorded: the total is counted at the 5-minute rate.
        self.assertEqual((m2["cache_write_5m_tokens"], m2["cache_write_1h_tokens"], m2["cache_write_tokens"]), (80, 0, 80))

    def test_turns_and_per_turn_categories(self):
        path = self.write([
            user("look around"),
            assistant("m1", usage(out=1), [use("t1", "Read", file_path="/a"), use("t2", "Grep", pattern="x")]),
            tool_result("t1"),
            assistant("m2", usage(out=1)),
            user("now change it"),
            assistant("m3", usage(out=1), [use("t3", "Edit", file_path="/a")]),
            tool_result("t3"),
            assistant("m4", usage(out=1), [use("t4", "Bash", command="npm test")]),
            user("ship it"),
            assistant("m5", usage(out=1), [use("t5", "Bash", command="git push origin feature")]),
        ])
        out = self.parse(path)
        cats = {m["message_id"]: (m["turn"], m["category"]) for m in out["messages"]}
        # One category per assistant message; a message without tool use is planning.
        self.assertEqual(cats, {"m1": (0, "lookup"), "m2": (0, "planning"), "m3": (1, "build"),
                                "m4": (1, "tests"), "m5": (2, "git/PR")})
        # A turn takes its most frequent call category (ties: the one earlier in priority).
        self.assertEqual([t["category"] for t in out["turns"]], ["lookup", "tests", "git/PR"])
        self.assertEqual(out["turns"][1]["tools"], {"Edit": 1, "Bash": 1, "shell:tests": 1})
        self.assertEqual(out["session"]["category"], "tests")

    def test_tool_use_blocks_of_one_message_id_are_classified_together(self):
        # Claude Code writes one line per content block, all with the same message id.
        path = self.write([
            user("go"),
            assistant("m1", usage(out=1), [use("t1", "Read", file_path="/a")]),
            assistant("m1", usage(out=2), [use("t2", "Edit", file_path="/a")]),
            assistant("m2", usage(out=1), [use("t3", "mcp__session-manager__delegate", task="x")]),
        ])
        cats = {m["message_id"]: m["category"] for m in self.parse(path)["messages"]}
        self.assertEqual(cats, {"m1": "build", "m2": "delegation"})

    def test_mcp_tools_grouped_by_server(self):
        path = self.write([
            user("docs"),
            assistant("m1", usage(out=1), [use("a", "mcp__plugin_context7_context7__query-docs"),
                                           use("b", "mcp__plugin_context7_context7__resolve-library-id")]),
        ])
        out = self.parse(path)
        self.assertEqual(out["session"]["tools"], {"mcp__plugin_context7_context7": 2})
        self.assertEqual(out["messages"][0]["category"], "browser-mcp")
        self.assertIsNone(out["messages"][0]["detail"])

    def test_other_message_gets_one_sanitized_word(self):
        path = self.write([
            user("curl"),
            assistant("m1", usage(out=1), [use("a", "Bash", command="/usr/bin/curl -s https://secret.example/x")]),
        ])
        m = self.parse(path)["messages"][0]
        self.assertEqual((m["category"], m["detail"]), ("other", "curl"))

    def test_the_word_for_other_is_never_a_value(self):
        for tool, command, word in (
                ("Bash", "API_KEY=sk-secret-1\nexport API_KEY", "API_KEY"),
                ("Bash", "DB_PASSWORD='my secret 1' ./migrate.sh", "migrate.sh"),
                ("Bash", 'DB_PASSWORD="my \\"secret 1" ./migrate.sh', "migrate.sh"),
                ("Bash", "DB_PASSWORD=my\\ secret ./migrate.sh", "migrate.sh"),
                ("Bash", "KEYS=(\n  sk-secret-1\n  sk-secret-2\n)", None),
                ("Bash", "KEY=$(cat ~/keys/secret) ./migrate.sh", None),
                ("Bash", "KEY=$(printf %s $(date) sk-secret-1) ./migrate.sh", None),
                ("Bash", "KEY=${OLD:-my secret} ./migrate.sh", None),
                ("Bash", "cd app # don't\nPASS='top; secret'", None),
                ("Bash", "cd app <<\\END\nmy secret\nEND", None),
                ("Bash", "KEY=$'it\\'s my secret' ./migrate.sh", None),
                ("PowerShell", "$env:PGPASSWORD='sk-secret-1'; psql -c 'select 1'", "envPGPASSWORD"),
                ("PowerShell", "[Environment]::SetEnvironmentVariable('KEY','sk-secret-1')", None),
                ("PowerShell", "'sk-secret-1' | Set-Clipboard", None),
                ("Bash", "(cd app && ./migrate.sh --all) # don't", "migrate.sh"),
                ("Bash", 'curl -s "$URL" -H "Authorization: Bearer $(cat ~/token)" | jq .a', "curl"),
                ("PowerShell", "C:\\tools\\migrate.exe -k 'my secret'", "migrate.exe")):
            with self.subTest(command=command):
                path = self.write([user("go"), assistant("m1", usage(out=1), [use("a", tool, command=command)])])
                m = self.parse(path)["messages"][0]
                self.assertEqual((m["category"], m["detail"]), ("other", word))

    def test_counts_client_side_web_tools(self):
        path = self.write([
            user("research"),
            assistant("m1", usage(out=1), [use("w1", "WebSearch", query="q"), use("w2", "WebSearch", query="r"),
                                           use("f1", "WebFetch", url="https://x")]),
            assistant("m1", usage(out=9), [use("w1", "WebSearch", query="q")]),
            assistant("m2", usage(out=1, server_tool_use={"web_search_requests": 3, "web_fetch_requests": 0})),
        ])
        m1, m2 = self.parse(path)["messages"]
        self.assertEqual((m1["web_search_requests"], m1["web_fetch_requests"]), (2, 1))
        self.assertEqual((m2["web_search_requests"], m2["web_fetch_requests"]), (3, 0))

    def test_compact_boundary_becomes_an_estimated_compaction_row(self):
        boundary = {"type": "system", "subtype": "compact_boundary", "uuid": "abc", "sessionId": SID,
                    "cwd": "/work/demo", "timestamp": "2026-10-01T10:05:00Z",
                    "compactMetadata": {"trigger": "auto", "preTokens": 168185, "postTokens": 14878, "durationMs": 5}}
        out = self.parse(self.write([user("hi"), assistant("m1", usage(inp=1, out=2), model="claude-sonnet-5-5"),
                                     boundary, assistant("m2", usage(inp=1, out=2))]))
        rows = {m["message_id"]: m for m in out["messages"]}
        c = rows["compact:abc"]
        self.assertEqual((c["input_tokens"], c["output_tokens"], c["cache_read_tokens"]), (0, 14878, 168185))
        self.assertEqual((c["category"], c["model"], c["ts"]), ("compaction", "claude-sonnet-5-5", "2026-10-01T10:05:00Z"))
        self.assertEqual(out["session"]["message_count"], 3)

    def test_compaction_output_is_the_summary_size_when_the_summary_record_exists(self):
        summary = {"type": "user", "isCompactSummary": True, "sessionId": SID, "timestamp": "2026-10-01T10:05:01Z",
                   "message": {"role": "user", "content": "x" * 4000}}
        out = self.parse(self.write([user("hi"), assistant("m1", usage(inp=1, out=2), model="claude-sonnet-5-5"),
                                     self._boundary("s1", "2026-10-01T10:05:00Z"), summary,
                                     assistant("m2", usage(inp=1, out=2))]))
        c = {m["message_id"]: m for m in out["messages"]}["compact:s1"]
        self.assertEqual((c["input_tokens"], c["output_tokens"], c["cache_read_tokens"]), (0, 1000, 1000))

    def test_compaction_output_falls_back_to_post_tokens_without_a_summary_record(self):
        out = self.parse(self.write([user("hi"), assistant("m1", usage(inp=1, out=2), model="claude-sonnet-5-5"),
                                     self._boundary("s2", "2026-10-01T10:05:00Z"), assistant("m2", usage(inp=1, out=2))]))
        c = {m["message_id"]: m for m in out["messages"]}["compact:s2"]
        self.assertEqual((c["output_tokens"], c["cache_read_tokens"]), (100, 1000))

    def _boundary(self, uid, ts):
        return {"type": "system", "subtype": "compact_boundary", "uuid": uid, "sessionId": SID,
                "cwd": "/work/demo", "timestamp": ts,
                "compactMetadata": {"trigger": "auto", "preTokens": 1000, "postTokens": 100}}

    def test_first_call_after_compaction_moves_its_cache_write_to_a_rebuild_row(self):
        out = self.parse(self.write([
            user("hi"), assistant("m1", usage(inp=1, out=2, write=50)), self._boundary("b1", "2026-10-01T10:05:00Z"),
            assistant("m2", usage(inp=3, out=4, read=7, write=300, w5=100, w1=200), ts="2026-10-01T10:06:00Z"),
            assistant("m3", usage(inp=1, out=1, write=9))]))
        rows = {m["message_id"]: m for m in out["messages"]}
        rb, m2 = rows["compact-rebuild:b1"], rows["m2"]
        self.assertEqual((rb["category"], rb["session_id"], rb["ts"], rb["model"]), ("compaction", SID, m2["ts"], m2["model"]))
        self.assertEqual((rb["cache_write_tokens"], rb["cache_write_5m_tokens"], rb["cache_write_1h_tokens"]), (300, 100, 200))
        self.assertEqual((rb["input_tokens"], rb["output_tokens"], rb["cache_read_tokens"]), (0, 0, 0))
        self.assertEqual((m2["cache_write_tokens"], m2["cache_write_5m_tokens"], m2["cache_write_1h_tokens"]), (0, 0, 0))
        self.assertEqual((m2["input_tokens"], m2["output_tokens"], m2["cache_read_tokens"]), (3, 4, 7))
        self.assertEqual(rows["m3"]["cache_write_tokens"], 9)
        self.assertEqual(rows["m1"]["cache_write_tokens"], 50)
        self.assertEqual(sum(m["cache_write_tokens"] for m in out["messages"]), 359)

    def test_no_rebuild_row_without_a_following_call(self):
        out = self.parse(self.write([user("hi"), assistant("m1", usage(inp=1, out=2, write=50)),
                                     self._boundary("b1", "2026-10-01T10:05:00Z")]))
        self.assertFalse([m for m in out["messages"] if m["message_id"].startswith("compact-rebuild:")])

    def test_two_compactions_each_get_a_rebuild_row_and_reparse_is_stable(self):
        lines = [user("hi"), assistant("m1", usage(inp=1, out=2, write=5), model="claude-sonnet-5-5"),
                 self._boundary("b1", "2026-10-01T10:05:00Z"), assistant("m2", usage(write=40)),
                 self._boundary("b2", "2026-10-01T10:07:00Z"), assistant("m3", usage(write=60))]
        path = self.write(lines)
        out = self.parse(path)
        rb = {m["message_id"]: m["cache_write_tokens"] for m in out["messages"] if m["message_id"].startswith("compact-rebuild:")}
        self.assertEqual(rb, {"compact-rebuild:b1": 40, "compact-rebuild:b2": 60})
        self.assertEqual(out["messages"], self.parse(path)["messages"])

    def test_inherit_model_resolves_to_last_real_model(self):
        out = self.parse(self.write([user("hi"), assistant("m1", usage(inp=1), model="claude-opus-5-5"),
                                     assistant("m2", usage(inp=1), model="inherit")]))
        self.assertEqual([m["model"] for m in out["messages"]], ["claude-opus-5-5", "claude-opus-5-5"])

    def test_inherit_without_a_known_model_is_skipped(self):
        out = self.parse(self.write([user("hi"), assistant("m1", usage(inp=1), model="inherit"),
                                     assistant("m2", usage(inp=1), model="claude-opus-5-5")]))
        self.assertEqual([m["message_id"] for m in out["messages"]], ["m2"])

    def test_counts_pushback_prompts_without_uploading_text(self):
        lines = [user("build the login page"), assistant("m1", usage(out=1)),
                 user("No, that's not what I asked"), assistant("m2", usage(out=1)),
                 user("no problem, carry on with the tests"), assistant("m3", usage(out=1)),
                 user("try again"), assistant("m4", usage(out=1)),
                 user("please add a retry loop, and when the network drops again keep going with the queued work for a while"),
                 assistant("m5", usage(out=1)),
                 user("<command-name>/clear</command-name>"), assistant("m6", usage(out=1)),
                 user("Why did you delete that file?"), assistant("m7", usage(out=1))]
        out = self.parse(self.write(lines))
        self.assertEqual(out["session"]["corrections"], 3)
        self.assertNotIn("what I asked", json.dumps(out["session"]))

    def test_counts_tool_errors_interrupts_and_rejections(self):
        def err(tid, text="boom", **extra):
            line = tool_result(tid, **extra)
            line["message"]["content"][0].update({"is_error": True, "content": text})
            return line
        lines = [user("do it"),
                 assistant("m1", usage(out=1), [use("t1", "Bash", command="false"), use("t2", "mcp__github__get_issue"), use("t3", "Edit")]),
                 err("t1", "Exit code 1"), tool_result("t9"), err("t1", "Exit code 1"),
                 err("t2", "not found"),
                 err("t3", "The user doesn't want to proceed with this tool use. The tool use was rejected",
                     toolDenialKind="user-rejected"),
                 user("[Request interrupted by user for tool use]"),
                 assistant("m2", usage(out=1), [use("t4", "Bash", command="true")]),
                 err("t4", "denied", toolDenialKind="cancelled"),
                 user("[Request interrupted by user]"),
                 assistant("m3", usage(out=1))]
        out = self.parse(self.write(lines))
        ses = out["session"]
        self.assertEqual(ses["errors"], {"Bash": 1, "mcp__github": 1})
        self.assertEqual((ses["interrupts"], ses["rejections"]), (2, 2))
        by_turn = {t["turn"]: t for t in out["turns"]}
        self.assertEqual(by_turn[0]["errors"], {"Bash": 1, "mcp__github": 1})
        self.assertEqual((by_turn[0]["rejections"], by_turn[0]["interrupts"]), (1, 1))
        self.assertEqual((by_turn[1]["rejections"], by_turn[1]["interrupts"]), (1, 1))
        self.assertNotIn("boom", json.dumps(out))

    def test_wait_times_user_ci_none(self):
        notif = "<task-notification>ci done</task-notification>"
        lines = [user("go", timestamp="2026-10-01T10:00:00Z"),
                 assistant("m1", usage(out=1), [use("t1", "Bash", command="gh run watch 5"),
                                                use("t2", "mcp__session-manager__ci_wait")],
                           ts="2026-10-01T10:00:10Z"),
                 tool_result("t1", timestamp="2026-10-01T10:01:10Z"),   # 60s ci wait (shell poll)
                 tool_result("t2", timestamp="2026-10-01T10:01:20Z"),   # 70s ci wait (mcp tool)
                 assistant("m2", usage(out=1), ts="2026-10-01T10:01:30Z"),
                 user("next", timestamp="2026-10-01T10:03:30Z"),         # 120s waiting on the user
                 assistant("m3", usage(out=1), ts="2026-10-01T10:03:40Z"),
                 user(notif, timestamp="2026-10-01T10:04:40Z"),          # 60s before a notification
                 assistant("m4", usage(out=1), ts="2026-10-01T10:04:50Z")]
        ses = self.parse(self.write(lines))["session"]
        self.assertEqual((ses["wait_user_s"], ses["wait_ci_s"]), (120, 190))
        self.assertNotIn("gh run watch", json.dumps(ses))

    def test_wait_times_zero_without_gaps(self):
        ses = self.parse(self.write([user("hi"), assistant("m1", usage(out=1))]))["session"]
        self.assertEqual((ses["wait_user_s"], ses["wait_ci_s"]), (0, 0))

    def test_clean_session_reports_zero_signals(self):
        out = self.parse(self.write([user("hi"), assistant("m1", usage(out=1))]))
        self.assertEqual((out["session"]["errors"], out["session"]["interrupts"], out["session"]["rejections"]), ({}, 0, 0))

    def test_first_prompt_and_sidechain_prompts_are_not_corrections(self):
        out = self.parse(self.write([user("no, start over"), assistant("m1", usage(out=1))]))
        self.assertEqual(out["session"]["corrections"], 0)
        path = self.write([user("task", isSidechain=True, agentId="a1"), assistant("m1", usage(out=1), isSidechain=True, agentId="a1"),
                           user("wrong", isSidechain=True, agentId="a1"), assistant("m2", usage(out=1), isSidechain=True, agentId="a1")],
                          rel=SID + "/subagents/agent-a1.jsonl")
        self.assertEqual(self.parse(path)["session"]["corrections"], 0)

    def test_main_session(self):
        out = self.parse(self.write([user("hello"), assistant("m1", usage(out=1))]))
        s = out["session"]
        self.assertEqual((s["session_id"], s["parent_session_id"], s["is_subagent"], s["agent_kind"]),
                         (SID, None, False, "main"))
        self.assertEqual(s["project"], "demo")
        self.assertEqual(s["branch"], "main")
        self.assertFalse(out["messages"][0]["is_subagent"])

    def test_subagent_file_in_subagents_folder(self):
        path = self.write([
            user("search the code", isSidechain=True, agentId="abc123"),
            assistant("m1", usage(out=5), isSidechain=True, agentId="abc123"),
        ], rel=SID + "/subagents/agent-abc123.jsonl")
        out = self.parse(path)
        s = out["session"]
        self.assertEqual(s["session_id"], SID + "/abc123")
        self.assertEqual(s["parent_session_id"], SID)
        self.assertTrue(s["is_subagent"])
        self.assertEqual(s["agent_kind"], "subagent")
        self.assertTrue(all(m["is_subagent"] and m["session_id"] == SID + "/abc123" for m in out["messages"]))

    def test_subagent_detected_from_sidechain_flag_alone(self):
        path = self.write([
            user("task", isSidechain=True),
            assistant("m1", usage(out=5), isSidechain=True),
        ], rel="elsewhere/agent-zzz.jsonl")
        s = self.parse(path)["session"]
        self.assertTrue(s["is_subagent"])
        self.assertEqual(s["session_id"], SID + "/zzz")

    def test_worker_session_detected_from_first_prompt(self):
        path = self.write([
            user("You are worker session \"token-tracker\" at depth 1, managed by session abc."),
            assistant("m1", usage(out=5)),
        ])
        s = self.parse(path)["session"]
        self.assertEqual(s["agent_kind"], "worker")
        self.assertFalse(s["is_subagent"])

    def test_no_text_or_paths_leave_the_parser(self):
        path = self.write([
            user("my secret prompt"),
            assistant("m1", usage(out=5), [{"type": "text", "text": "assistant prose"},
                                           use("t1", "Read", file_path="/home/me/secret.txt")]),
            tool_result("t1"),
        ])
        blob = json.dumps(self.parse(path))
        for needle in ("secret", "assistant prose", "/work/demo", "/home/me"):
            self.assertNotIn(needle, blob)


class ChatExtractionTest(ParserTest):
    def lines(self):
        return [
            user("fix the login bug", timestamp="2026-10-01T10:00:00Z"),
            assistant("m1", usage(out=5), [
                {"type": "thinking", "thinking": "secret thoughts"},
                {"type": "text", "text": "Looking at it."},
                use("t1", "Bash", command="ls -la\n  /tmp", description="list"),
                use("t2", "Read", file_path="/work/demo/a.py"),
            ], ts="2026-10-01T10:00:05Z"),
            tool_result("t1"),
            user("<meta>", isMeta=True),
            user("now the tests"),
            assistant("m2", usage(out=5), [{"type": "text", "text": "Done."}], ts="2026-10-01T10:01:00Z"),
        ]

    def test_off_by_default_returns_no_chat(self):
        r = self.parse(self.write(self.lines()))
        self.assertNotIn("chat", r)
        self.assertNotIn("first_prompt", r["session"])

    def test_extracts_prompts_assistant_text_and_one_line_tool_summaries(self):
        r = parse_transcript(self.write(self.lines()), RULES, project, with_chat=True)
        self.assertEqual(r["session"]["first_prompt"], "fix the login bug")
        self.assertEqual([t["turn"] for t in r["chat"]], [0, 1])
        items = r["chat"][0]["items"]
        self.assertEqual([(i["role"], i["text"]) for i in items], [
            ("user", "fix the login bug"), ("assistant", "Looking at it."),
            ("tool", "Bash: ls -la /tmp"), ("tool", "Read: /work/demo/a.py")])
        self.assertEqual(items[1]["ts"], "2026-10-01T10:00:05Z")
        self.assertEqual(r["chat"][0]["ts"], "2026-10-01T10:00:00Z")
        blob = json.dumps(r["chat"])
        for banned in ("secret thoughts", "secret output", "<meta>"):
            self.assertNotIn(banned, blob)

    def test_streamed_duplicate_message_ids_are_not_repeated(self):
        lines = self.lines()
        lines.insert(2, lines[1])
        r = parse_transcript(self.write(lines), RULES, project, with_chat=True)
        self.assertEqual(len(r["chat"][0]["items"]), 4)

    def test_caps_item_turn_and_tool_summary(self):
        big = "x" * 30000
        r = parse_transcript(self.write([user(big), assistant("m1", usage(out=1), [
            {"type": "text", "text": big + "1"}, {"type": "text", "text": big + "2"}, {"type": "text", "text": big + "3"}])]), RULES, project, with_chat=True)
        items = r["chat"][0]["items"]
        self.assertEqual(len(items[0]["text"]), 20000)
        self.assertTrue(items[0]["text"].endswith("[cut]"))
        self.assertEqual(sum(len(i["text"]) for i in items if i["role"] != "note") <= 64 * 1024, True)
        self.assertTrue(any(i["role"] == "note" for i in items), "the fourth 20k item no longer fits in 64 KB")
        self.assertIn("1 more items not uploaded", items[-1]["text"])
        r2 = parse_transcript(self.write([user("hi"), assistant("m1", usage(out=1), [use("t", "Bash", command="y" * 500)])],
                                         rel="b.jsonl"), RULES, project, with_chat=True)
        self.assertEqual(len(r2["chat"][0]["items"][1]["text"]), len("Bash: ") + 160)

    def test_first_prompt_clamped_to_400(self):
        r = parse_transcript(self.write([user("a" * 900), assistant("m1", usage(out=1))]), RULES, project, with_chat=True)
        self.assertEqual(len(r["session"]["first_prompt"]), 400)


if __name__ == "__main__":
    unittest.main()


class IssueOfPromptTest(unittest.TestCase):
    def test_reads_the_issue_past_the_400_char_cut(self):
        import ctt_parser
        text = "x" * 500 + " Your issue is o/app#140. go"
        self.assertEqual(ctt_parser.issue_of_prompt(text), "o/app#140")
        self.assertEqual(ctt_parser.issue_of_prompt("see https://github.com/o/app/issues/9"), "o/app#9")
        self.assertIsNone(ctt_parser.issue_of_prompt("nothing here"))


class SessionTitleTest(ParserTest):
    def title(self, prompt, extra=(), chat=True):
        lines = [user(prompt)] + list(extra) + [assistant("m1", {"input_tokens": 1, "output_tokens": 1})]
        r = parse_transcript(self.write(lines), RULES, project, with_chat=chat)
        return r["session"].get("title")

    def test_custom_title_beats_ai_title(self):
        extra = [{"type": "ai-title", "aiTitle": "AI one"}, {"type": "custom-title", "customTitle": "settings-export"}]
        self.assertEqual(self.title("Your issue is o/a#5", extra), "settings-export")

    def test_ai_title_beats_issue_and_last_one_wins(self):
        extra = [{"type": "ai-title", "aiTitle": "Old"}, {"type": "ai-title", "aiTitle": "New"}]
        self.assertEqual(self.title("Your issue is o/a#5", extra), "New")

    def test_summary_record_counts_as_ai_title(self):
        self.assertEqual(self.title("hi", [{"type": "summary", "summary": "Fixed the thing"}]), "Fixed the thing")

    def test_issue_number_when_no_title(self):
        self.assertEqual(self.title("Your issue is o/a#159. go"), "Issue #159")

    def test_department_handover(self):
        p = "Read C:/Users/x/.claude/session-manager/departments/2026-10-19T12-29-30-350Z-claude-sync-data.md"
        self.assertEqual(self.title(p), "Department: claude-sync-data")

    def test_first_prompt_last(self):
        self.assertEqual(self.title("fix the bug"), "fix the bug")

    def test_title_not_sent_without_chat(self):
        self.assertIsNone(self.title("fix", [{"type": "ai-title", "aiTitle": "X"}], chat=False))


class SessionEndStateTest(ParserTest):
    def parse_with(self, rec):
        path = self.write([user("go"), assistant("m1", usage(inp=1, out=1))])
        with mock.patch("ctt_parser.session_manager_record", return_value=rec):
            return self.parse(path)["session"]

    def test_full_outcome(self):
        s = self.parse_with({"name": "w", "outcome": {"state": "done", "prs": [12, 15], "toolCalls": 40,
                                                       "endReason": "other", "at": 1790000000000}})
        self.assertEqual((s["sm_end_state"], s["sm_end_reason"], s["sm_tool_calls"], s["sm_prs"], s["sm_ended_at"]),
                         ("done", "other", 40, [12, 15], 1790000000000))

    def test_no_outcome_adds_no_keys(self):
        s = self.parse_with({"name": "w"})
        self.assertFalse([k for k in s if k.startswith("sm_end") or k in ("sm_tool_calls", "sm_prs", "sm_ended_at")])

    def test_wrong_types_skipped(self):
        s = self.parse_with({"outcome": {"state": "weird", "prs": "x", "toolCalls": "9", "endReason": 3, "at": "now"}})
        self.assertFalse([k for k in s if k.startswith("sm_end") or k in ("sm_tool_calls", "sm_prs", "sm_ended_at")])
        s = self.parse_with({"outcome": {"state": "failed", "prs": [1, "a", True]}})
        self.assertEqual((s["sm_end_state"], s["sm_prs"]), ("failed", [1]))


class WakeSourceTest(ParserTest):
    def wakes(self, prompts):
        lines = []
        for i, pr in enumerate(prompts):
            lines.append(pr)
            lines.append(assistant("m%d" % i, usage(inp=1, out=1)))
        out = self.parse(self.write(lines))
        return [m["wake_source"] for m in out["messages"]]

    def test_all_five_sources(self):
        got = self.wakes([
            user("please fix the bug"),
            user("<task-notification>\n<task-id>x</task-id>\n</task-notification>"),
            user('<teammate-message teammate_id="a">{"type":"idle_notification","from":"a"}</teammate-message>'),
            user('<teammate-message teammate_id="b">here is my result</teammate-message>'),
            user("<local-command-stdout>ok</local-command-stdout>"),
            user("<system-reminder>only a reminder</system-reminder>"),
            user("Stop hook feedback:\nfix it"),
            user("This session is being continued from a previous conversation."),
        ])
        self.assertEqual(got, ["user", "task-notification", "idle", "teammate", "system", "system", "system", "system"])

    def test_origin_kind_and_tool_results_do_not_start_turns(self):
        out = self.parse(self.write([
            user("go"), assistant("a", usage(inp=1, out=1), [use("t1", "Read", file_path="/x")]),
            tool_result("t1"), assistant("b", usage(inp=1, out=1)),
            user("done", origin={"kind": "task-notification"}), assistant("c", usage(inp=1, out=1)),
        ]))
        self.assertEqual([m["wake_source"] for m in out["messages"]], ["user", "user", "task-notification"])

    def test_subagent_type_from_meta_json(self):
        rel = SID + "/subagents/agent-abc.jsonl"
        path = self.write([user("task", isSidechain=True, agentId="abc"), assistant("s1", usage(inp=1, out=1))], rel)
        with open(os.path.join(self.dir, SID, "subagents", "agent-abc.meta.json"), "w") as f:
            json.dump({"agentType": "Explore", "description": "x"}, f)
        out = self.parse(path)
        self.assertEqual(out["session"]["subagent_type"], "Explore")
        self.assertEqual(out["messages"][0]["subagent_type"], "Explore")
        self.assertIsNone(self.parse(self.write([user("a"), assistant("z", usage(inp=1))]))["session"]["subagent_type"])

    def test_missing_meta_gives_none(self):
        path = self.write([user("task"), assistant("s1", usage(inp=1))], SID + "/subagents/agent-q.jsonl")
        self.assertIsNone(self.parse(path)["session"]["subagent_type"])


class WorkBranchTest(ParserTest):
    def branches(self, lines, rel=SID + ".jsonl"):
        return [m["branch"] for m in self.parse(self.write(lines, rel))["messages"]]

    def test_work_branch_fields_and_slashes(self):
        self.assertEqual(work_branch({"file_path": "/r/.worktrees/fix-a/src/x.py"}), "fix-a")
        self.assertEqual(work_branch({"notebook_path": "/r/.worktrees/nb/a.ipynb"}), "nb")
        self.assertEqual(work_branch({"path": "C:\\r\\.worktrees\\win-b\\x"}), "win-b")
        self.assertEqual(work_branch({"cwd": "/r/.worktrees/c1"}), "c1")
        self.assertEqual(work_branch({"command": "cd /r/.worktrees/cmd-d && ls"}), "cmd-d")
        self.assertIsNone(work_branch({"pattern": "/r/.worktrees/ignored"}))
        self.assertIsNone(work_branch({"command": "ls /r/worktrees/x"}))
        self.assertIsNone(work_branch({"command": "echo .worktrees"}))
        self.assertIsNone(work_branch({"command": "ls .worktrees/"}))
        self.assertIsNone(work_branch(None))

    def test_head_message_after_worktree_call_takes_the_branch(self):
        out = self.branches([
            user("go", gitBranch="HEAD"),
            assistant("m1", usage(inp=1), gitBranch="HEAD"),
            assistant("m2", usage(inp=1), [use("t1", "Read", file_path="/r/.worktrees/feat-x/a.py")], gitBranch="HEAD"),
            assistant("m3", usage(inp=1), gitBranch="HEAD"),
        ])
        self.assertEqual(out, ["HEAD", "feat-x", "feat-x"])

    def test_real_feature_branch_is_kept(self):
        out = self.branches([
            user("go"),
            assistant("m1", usage(inp=1), [use("t1", "Bash", command="cd /r/.worktrees/other")], gitBranch="my-feature"),
            assistant("m2", usage(inp=1), gitBranch="my-feature"),
        ])
        self.assertEqual(out, ["my-feature", "my-feature"])

    def test_second_worktree_takes_over(self):
        out = self.branches([
            user("go"),
            assistant("m1", usage(inp=1), [use("t1", "Edit", file_path="/r/.worktrees/one/a")]),
            assistant("m2", usage(inp=1)),
            assistant("m3", usage(inp=1), [use("t2", "Edit", file_path="/r/.worktrees/two/a")]),
            assistant("m4", usage(inp=1)),
        ])
        self.assertEqual(out, ["one", "one", "two", "two"])

    def test_subagent_seeded_from_first_prompt(self):
        out = self.branches([
            user("Work only in /r/.worktrees/sub-branch please", isSidechain=True, agentId="a"),
            assistant("s1", usage(inp=1)),
        ], SID + "/subagents/agent-a.jsonl")
        self.assertEqual(out, ["sub-branch"])
        main = self.branches([user("Work only in /r/.worktrees/sub-branch"), assistant("s1", usage(inp=1))])
        self.assertEqual(main, ["main"])
