import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))

import noreal  # noqa: E402,F401
import tracker  # noqa: E402


class CiSkipTest(unittest.TestCase):
    def test_runner_work_folders_are_ci(self):
        self.assertTrue(tracker.is_ci_project("-Users-me--gh-runners-runners-someone--demo-app--work-demo-app-demo-app"))
        self.assertTrue(tracker.is_ci_project("C--Users-Me--gh-runners-runners-x--work-r-r"))
        self.assertTrue(tracker.is_ci_project("-home-ci-actions-runner--work-repo-repo"))

    def test_normal_projects_are_not(self):
        self.assertFalse(tracker.is_ci_project("C--Users-Me-Projects-demo-app"))
        self.assertFalse(tracker.is_ci_project("C--Users-Me-Projects-gh-runners"))

    def test_all_transcripts_skips_ci(self):
        d = tempfile.mkdtemp()
        try:
            for name in ("C--Users-Me-Projects-app", "-Users-m--gh-runners-runners-o--r--work-r-r"):
                os.makedirs(os.path.join(d, "projects", name))
                open(os.path.join(d, "projects", name, "s.jsonl"), "w").close()
            with mock.patch.object(tracker, "claude_dir", return_value=d):
                files = tracker.all_transcripts()
            self.assertEqual([os.path.basename(os.path.dirname(f)) for f in files], ["C--Users-Me-Projects-app"])
        finally:
            shutil.rmtree(d)

    def test_workflow_agent_files_included_journal_excluded(self):
        d = tempfile.mkdtemp()
        try:
            proj = os.path.join(d, "projects", "proj")
            wf = os.path.join(proj, "s", "subagents", "workflows", "wf_1")
            os.makedirs(wf)
            ci = os.path.join(d, "projects", "-Users-m--gh-runners-runners-o--r--work-r-r", "s", "subagents", "workflows", "wf_1")
            os.makedirs(ci)
            paths = [os.path.join(proj, "s.jsonl"), os.path.join(proj, "s", "subagents", "a.jsonl"),
                     os.path.join(wf, "agent-x.jsonl"), os.path.join(wf, "journal.jsonl"), os.path.join(ci, "agent-y.jsonl")]
            for p in paths:
                open(p, "w").close()
            with mock.patch.object(tracker, "claude_dir", return_value=d):
                files = tracker.all_transcripts()
            self.assertEqual(sorted(files), sorted(paths[:3]))
            self.assertEqual(sorted(tracker.session_transcripts(paths[0])), sorted(paths[:3]))
        finally:
            shutil.rmtree(d)


if __name__ == "__main__":
    unittest.main()
