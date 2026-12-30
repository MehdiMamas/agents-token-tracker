import hashlib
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

import statusline  # noqa: E402
import tracker  # noqa: E402

UUID = "1b2c3d4e-0000-4000-8000-00000000abcd"


class AccountHashTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)

    def write(self, name, data):
        path = os.path.join(self.dir, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(data if isinstance(data, str) else json.dumps(data))
        return path

    def test_salted_hash_of_the_account_uuid(self):
        path = self.write("a.json", {"oauthAccount": {"accountUuid": UUID, "emailAddress": "x@example.com"}})
        h = tracker.account_hash([path])
        self.assertEqual(h, hashlib.sha256((tracker.ACCOUNT_SALT + UUID).encode()).hexdigest()[:32])
        self.assertNotIn(UUID.replace("-", ""), h)
        # Same account on another PC (other case, stray spaces): same hash.
        other = self.write("b.json", {"oauthAccount": {"accountUuid": " " + UUID.upper() + " "}})
        self.assertEqual(tracker.account_hash([other]), h)

    def test_missing_or_broken_files_give_none(self):
        self.assertIsNone(tracker.account_hash([os.path.join(self.dir, "missing.json")]))
        self.assertIsNone(tracker.account_hash([self.write("bad.json", "{not json")]))
        self.assertIsNone(tracker.account_hash([self.write("list.json", [1, 2])]))
        self.assertIsNone(tracker.account_hash([self.write("out.json", {"oauthAccount": None})]))
        self.assertIsNone(tracker.account_hash([self.write("empty.json", {"oauthAccount": {"accountUuid": ""}})]))

    def test_first_file_with_an_account_wins(self):
        a = self.write("a.json", {})
        b = self.write("b.json", {"oauthAccount": {"accountUuid": UUID}})
        self.assertEqual(tracker.account_hash([a, b]), tracker.account_hash([b]))

    def payload_for(self, path):
        with mock.patch.object(tracker, "claude_json_paths", lambda: [path]):
            return tracker.base_payload({"pc_name": "pc1"}, 3)

    def test_payload_carries_hash_and_profile_but_not_the_id(self):
        path = self.write("a.json", {"oauthAccount": {"accountUuid": UUID, "emailAddress": " alice@example.com ",
                                                      "displayName": "Alice", "organizationName": "Acme"}})
        p = self.payload_for(path)
        self.assertEqual(p["account"], tracker.account_hash([path]))
        self.assertEqual((p["account_email"], p["account_name"], p["account_org"]), ("alice@example.com", "Alice", "Acme"))
        self.assertNotIn(UUID, json.dumps(p))

    def test_payload_omits_empty_fields(self):
        path = self.write("a.json", {"oauthAccount": {"accountUuid": UUID, "displayName": "  "}})
        self.assertEqual(set(self.payload_for(path)), {"pc", "client_version", "rules_version", "account"})

    def test_signed_out_payload_has_no_account_keys(self):
        for data in ({}, {"oauthAccount": {"emailAddress": "alice@example.com"}}, "{broken"):
            with self.subTest(data=data):
                p = self.payload_for(self.write("a.json", data))
                self.assertEqual(set(p), {"pc", "client_version", "rules_version"})
        self.assertNotIn("account", self.payload_for(os.path.join(self.dir, "missing.json")))

    def test_read_account_fields(self):
        path = self.write("a.json", {"oauthAccount": {"accountUuid": UUID, "emailAddress": "alice@example.com",
                                                      "displayName": "x" * 300, "organizationName": 7}})
        a = tracker.read_account([path])
        self.assertEqual(a["hash"], tracker.account_hash([path]))
        self.assertEqual(a["email"], "alice@example.com")
        self.assertEqual(a["name"], "x" * 200)
        self.assertIsNone(a["org"])

    def test_plan_from_tier(self):
        from statusline import plan_from_tier as f
        self.assertEqual(f("default_claude_max_20x"), "Ultra")
        self.assertEqual(f("default_claude_ultra"), "Ultra")
        self.assertEqual(f("default_claude_max_5x"), "Max 5x")
        self.assertEqual(f("default_claude_pro"), "Pro")
        self.assertEqual(f(None, "claude_max"), "Max")
        self.assertEqual(f("default_claude_pro", "claude_pro"), "Pro")
        self.assertIsNone(f(None))
        self.assertIsNone(f("default_raven"))

    def test_plan_in_payload(self):
        path = self.write("a.json", {"oauthAccount": {"accountUuid": UUID, "organizationRateLimitTier": "default_claude_max_20x"}})
        self.assertEqual(self.payload_for(path)["account_plan"], "Ultra")

    def test_claude_config_dir_comes_first(self):
        cfg = os.path.join(self.dir, "cfg")
        os.makedirs(cfg)
        with open(os.path.join(cfg, ".claude.json"), "w", encoding="utf-8") as f:
            json.dump({"oauthAccount": {"accountUuid": UUID, "emailAddress": "test@example.com"}}, f)
        with mock.patch.dict(os.environ, {"CLAUDE_CONFIG_DIR": cfg}):
            self.assertEqual(tracker.claude_json_paths()[0], os.path.join(cfg, ".claude.json"))
            self.assertEqual(tracker.read_account()["email"], "test@example.com")

    def test_parse_is_cached_until_the_file_changes(self):
        path = self.write("a.json", {"oauthAccount": {"accountUuid": UUID, "emailAddress": "alice@example.com"}})
        real = statusline.load_json
        with mock.patch.object(statusline, "load_json", side_effect=real) as spy:
            first = tracker.read_account([path])
            tracker.read_account([path])
            tracker.account_hash([path])
            self.assertEqual(spy.call_count, 1)
            self.write("a.json", {"oauthAccount": {"accountUuid": UUID, "emailAddress": "bob.longer@example.com"}})
            self.assertEqual(tracker.read_account([path])["email"], "bob.longer@example.com")
            self.assertEqual(spy.call_count, 2)
            self.assertEqual(first["email"], "alice@example.com")


if __name__ == "__main__":
    unittest.main()
