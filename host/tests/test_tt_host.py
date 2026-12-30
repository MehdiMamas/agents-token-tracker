import os
import subprocess
import sys
import tempfile
import time
import threading
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import tt_host  # noqa: E402


class HostTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.h = tt_host.Host(self.tmp.name)
        with open(self.h.path("pg.pw"), "w") as f:
            f.write("secret")
        self.h.pg = lambda tool: tool

    def dumps(self, code=0):
        def call(args, env=None, timeout=0):
            if args[0] == "pg_dump" and not code:
                with open(args[args.index("-f") + 1], "w") as f:
                    f.write("dump")
            return code, "boom"
        return call

    def old(self, n):
        os.makedirs(self.h.path("backups"), exist_ok=True)
        for i in range(n):
            open(self.h.path("backups", "tracker-2026010%d-000000.dump" % (i + 1)), "w").close()

    def test_backup_keeps_the_newest_seven(self):
        self.old(9)
        self.h.call = self.dumps()
        name = os.path.basename(self.h.backup())
        self.assertEqual(len(self.h.backups()), 7)
        self.assertEqual(self.h.backups()[-1], name)

    def test_backup_leaves_out_view_access(self):
        self.h.call = mock.Mock(side_effect=self.dumps())
        self.h.backup()
        args = self.h.call.call_args_list[0][0][0]
        self.assertEqual(args[0], "pg_dump")
        for table in ["view_keys", "view_sessions"]:
            self.assertIn("--exclude-table-data=public." + table, args)

    def test_failed_backup_removes_nothing(self):
        self.old(9)
        self.h.call = self.dumps(1)
        with self.assertRaises(tt_host.HostError):
            self.h.backup()
        self.assertEqual(len(os.listdir(self.h.path("backups"))), 9)

    def test_backup_goes_to_the_second_place_too(self):
        self.h.cfg["backup_copy_to"] = self.h.path("other")
        self.h.call = self.dumps()
        name = os.path.basename(self.h.backup())
        self.assertEqual(os.listdir(self.h.path("other")), [name])

    def test_backup_due_once_a_day(self):
        self.assertTrue(self.h.backup_due())
        self.old(1)
        self.assertFalse(self.h.backup_due())
        self.assertTrue(self.h.backup_due(time.time() + tt_host.BACKUP_EVERY + 5))

    def test_dashboard_gets_the_local_database_and_no_cloud_settings(self):
        with mock.patch.dict(os.environ, {"DATABASE_CA": "x", "VERCEL_URL": "x", "TRACKER_KEYS": "a:b", "POSTGRES_URL": "x"}):
            env = self.h.app_env()
        self.assertEqual(env["DATABASE_URL"], "postgresql://tracker:secret@127.0.0.1:47331/tracker")
        self.assertEqual(env["HOSTNAME"], "127.0.0.1")
        self.assertFalse({"DATABASE_CA", "VERCEL_URL", "TRACKER_KEYS", "POSTGRES_URL"} & set(env))

    def test_database_listens_on_loopback_in_utc(self):
        seen = []

        def call(args, env=None, timeout=0):
            seen.append(args)
            return (3 if "status" in args else 0), ""
        self.h.call = call
        self.h.start_pg()
        opts = seen[-1][seen[-1].index("-o") + 1]
        self.assertIn("listen_addresses=127.0.0.1", opts)
        self.assertIn("timezone=UTC", opts)

    def test_expose_never_uses_funnel(self):
        seen = []
        self.h.call = lambda args, env=None, timeout=0: (seen.append(args), (0, ""))[1]
        with mock.patch("shutil.which", return_value="tailscale"):
            self.h.expose(True)
            self.h.expose(False)
        self.assertEqual([a[1] for a in seen], ["serve", "serve"])
        self.assertIn("http://127.0.0.1:47330", seen[0])

    def test_broken_config_is_reported(self):
        with open(self.h.path("host.json"), "w") as f:
            f.write("{")
        with self.assertRaises(tt_host.HostError):
            tt_host.Host(self.tmp.name)

    def test_commands_at_once_keep_their_own_answers(self):
        got = {}

        def one(n):
            got[n] = self.h.call([sys.executable, "-c", "import time; print(%d, flush=True); time.sleep(0.3)" % n])

        ts = [threading.Thread(target=one, args=(n,)) for n in range(6)]
        for th in ts:
            th.start()
        for th in ts:
            th.join()
        self.assertEqual(got, {n: (0, str(n)) for n in range(6)})


if __name__ == "__main__":
    unittest.main()
