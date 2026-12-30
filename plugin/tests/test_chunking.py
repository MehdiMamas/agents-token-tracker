import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401
sys.path.insert(0, os.path.join(HERE, "..", ".."))

import tracker  # noqa: E402


def rows(n, pad=100):
    return [{"id": i, "x": "a" * pad} for i in range(n)]


class ChunkingTest(unittest.TestCase):
    def run_chunks(self, payload, limit=tracker.MAX_BODY_BYTES, refuse_over=None):
        sent = []

        def send(cfg, p):
            if refuse_over is not None and tracker._body_size(p) > refuse_over:
                raise tracker.PayloadTooLarge("413")
            sent.append(p)

        n = tracker.post_chunked({}, payload, limit, send)
        return n, sent

    def test_small_payload_is_one_request(self):
        n, sent = self.run_chunks({"pc": "A", "messages": rows(5)})
        self.assertEqual((n, len(sent)), (1, 1))

    def test_splits_by_bytes_and_keeps_every_row(self):
        payload = {"pc": "A", "messages": rows(300), "sessions": rows(2)}
        n, sent = self.run_chunks(payload, limit=8000)
        self.assertGreater(n, 3)
        for p in sent:
            self.assertLessEqual(tracker._body_size(p), 8000)
            self.assertEqual(p["pc"], "A")
        self.assertEqual(sorted(m["id"] for p in sent for m in p.get("messages", [])), list(range(300)))
        self.assertEqual(sum(len(p.get("sessions", [])) for p in sent), 2)

    def test_413_halves_and_retries(self):
        payload = {"pc": "A", "messages": rows(64)}
        n, sent = self.run_chunks(payload, refuse_over=2500)
        self.assertGreater(n, 1)
        self.assertEqual(sum(len(p["messages"]) for p in sent), 64)

    def test_unsplittable_413_raises(self):
        with self.assertRaises(tracker.PayloadTooLarge):
            self.run_chunks({"pc": "A", "messages": rows(1)}, refuse_over=10)


if __name__ == "__main__":
    unittest.main()
