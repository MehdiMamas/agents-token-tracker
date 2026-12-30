import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401

from ctt_categories import load_rules, split_segments, tool_key  # noqa: E402

CASES = json.load(open(os.path.join(HERE, "category_cases.json"), encoding="utf-8"))
RULES = load_rules()


class CategoryTest(unittest.TestCase):
    def test_bash_commands(self):
        for case in CASES["bash"]:
            with self.subTest(command=case["command"]):
                self.assertEqual(RULES.shell_category(case["command"]), case["category"])

    def test_calls_precedence(self):
        for case in CASES["calls"]:
            with self.subTest(calls=case["calls"]):
                self.assertEqual(RULES.classify([tuple(c) for c in case["calls"]]), case["category"])

    def test_no_tool_use_is_planning(self):
        self.assertEqual(RULES.classify([]), "planning")

    def test_every_category_has_a_label(self):
        for c in RULES.priority + [RULES.planning]:
            self.assertIn(c, RULES.labels)

    def test_dominant_breaks_ties_by_priority(self):
        self.assertEqual(RULES.dominant(["lookup", "lookup", "build"]), "lookup")
        self.assertEqual(RULES.dominant(["lookup", "build"]), "build")
        self.assertEqual(RULES.dominant([]), "planning")

    def test_split_segments_respects_quotes_and_heredocs(self):
        self.assertEqual(split_segments('grep "a|b" f && ls'), ['grep "a|b" f', "ls"])
        self.assertEqual(split_segments("cat <<EOF > f\ngit push\nEOF"), ["cat <<EOF > f"])

    def test_tool_key_groups_mcp_by_server(self):
        self.assertEqual(tool_key("mcp__claude-in-chrome__navigate"), "mcp__claude-in-chrome")
        self.assertEqual(tool_key("mcp__plugin_context7_context7__query-docs"), "mcp__plugin_context7_context7")
        self.assertEqual(tool_key("Edit"), "Edit")

    def test_scratch_path(self):
        from ctt_categories import is_scratch_path
        for p in ["/tmp/a", "/private/tmp/x/y", "C:\\Users\\u\\Temp\\a", "/a/scratchpad/b", "/a/temp/b"]:
            self.assertTrue(is_scratch_path(p), p)
        for p in ["/repo/src/a.ts", "/repo/tmpl/a", "", None]:
            self.assertFalse(is_scratch_path(p), p)


if __name__ == "__main__":
    unittest.main()
