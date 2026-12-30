import io
import json
import os
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401

import tracker  # noqa: E402

KEY = "ctt_secret_key_value"
CFG = {"endpoint": "https://example.test", "key": KEY, "pc_name": "pc1"}
ACCT = {"hash": "h" * 32, "email": "a@example.com"}


class FakeResp:
    status = 200

    def __init__(self, body):
        self.body = json.dumps(body).encode()

    def read(self):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def run(argv, acct=ACCT, resp=None):
    seen = []

    def fake_open(req, timeout=None):
        seen.append(req)
        return FakeResp(resp or {"available": 1, "change": "inserted"})

    out, err = io.StringIO(), io.StringIO()
    with mock.patch.object(tracker, "load_config", return_value=dict(CFG)), \
            mock.patch.object(tracker, "read_account", return_value=acct), \
            mock.patch.object(tracker.urllib.request, "urlopen", fake_open), \
            redirect_stdout(out), redirect_stderr(err):
        code = tracker.main(argv)
    return code, seen, out.getvalue(), err.getvalue()


class MarkResetTest(unittest.TestCase):
    def test_mark_reset_posts_with_account_and_key_only_in_header(self):
        code, seen, out, err = run(["mark-reset", "--at", "2026-11-10T12:00:00Z"])
        self.assertEqual(code, 0)
        req = seen[0]
        self.assertEqual(req.get_method(), "POST")
        self.assertEqual(req.full_url, "https://example.test/api/limit-reset")
        self.assertEqual(req.get_header("Authorization"), "Bearer " + KEY)
        body = json.loads(req.data)
        self.assertEqual(body["account"], ACCT["hash"])
        self.assertEqual(body["at"], "2026-11-10T12:00:00Z")
        self.assertNotIn(KEY, req.data.decode())
        self.assertNotIn(KEY, out + err)

    def test_mark_reset_without_at_sends_no_time(self):
        code, seen, _, _ = run(["mark-reset"])
        self.assertEqual(code, 0)
        self.assertNotIn("at", json.loads(seen[0].data))

    def test_bad_at_is_refused_without_a_call(self):
        code, seen, _, err = run(["mark-reset", "--at", "yesterday"])
        self.assertEqual(code, 2)
        self.assertEqual(seen, [])
        self.assertIn("--at", err)

    def test_bank_puts_the_count(self):
        code, seen, out, _ = run(["bank", "3"], resp={"available": 3})
        self.assertEqual(code, 0)
        req = seen[0]
        self.assertEqual(req.get_method(), "PUT")
        self.assertEqual(req.full_url, "https://example.test/api/limit-reset")
        body = json.loads(req.data)
        self.assertEqual(body["available"], 3)
        self.assertEqual(body["account"], ACCT["hash"])
        self.assertIn("3", out)

    def test_signed_out_prints_the_message_and_calls_nothing(self):
        for argv in (["mark-reset"], ["bank", "1"]):
            code, seen, _, err = run(argv, acct=None)
            self.assertEqual(code, 1)
            self.assertEqual(seen, [])
            self.assertIn("Sign in to Claude first", err)

    def test_server_refusal_exits_1(self):
        import urllib.error
        def boom(req, timeout=None):
            raise urllib.error.HTTPError(req.full_url, 403, "no", {}, io.BytesIO(b'{"error":"not allowed"}'))
        err = io.StringIO()
        with mock.patch.object(tracker, "load_config", return_value=dict(CFG)), \
                mock.patch.object(tracker, "read_account", return_value=ACCT), \
                mock.patch.object(tracker.urllib.request, "urlopen", boom), \
                redirect_stderr(err), redirect_stdout(io.StringIO()):
            code = tracker.main(["bank", "1"])
        self.assertEqual(code, 1)
        self.assertIn("403", err.getvalue())
        self.assertNotIn(KEY, err.getvalue())


if __name__ == "__main__":
    unittest.main()
