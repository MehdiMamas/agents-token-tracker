import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))

import noreal  # noqa: E402,F401
import power  # noqa: E402

CFG = {"idle_w": 30.0, "cpu_tdp_w": 100.0, "plug_ip": None}


class Maths(unittest.TestCase):
    def test_cpu_deltas_skip_new_and_reused_pids(self):
        prev = {("a", 1): 10.0, ("b", 2): 50.0}
        cur = {("a", 1): 12.5, ("b", 2): 1.0, ("c", 3): 4.0}
        self.assertEqual(power.cpu_deltas(prev, cur), {("a", 1): 2.5})

    def test_estimate(self):
        self.assertEqual(power.estimate(0.5, 40, CFG), 30 + 50 + 40)
        self.assertEqual(power.estimate(3, 0, CFG), 130)  # share is capped at 1

    def test_model_table_and_override(self):
        self.assertEqual(power.model_defaults("Intel Core i7-13700H"), (12.0, 45.0))
        self.assertEqual(power.model_defaults("unknown cpu"), power.DEFAULT_MODEL)
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "power.json"), "w") as f:
                json.dump({"idle_w": 7, "plug_ip": "10.0.0.5", "cpu_tdp_w": -1}, f)
            c = power.load_power_config(d, model="Ryzen 9 7950X")
            self.assertEqual((c["idle_w"], c["cpu_tdp_w"], c["plug_ip"]), (7.0, 125.0, "10.0.0.5"))

    def test_vmmem_split_never_adds(self):
        win = {"chrome": 0.1, "vmmemWSL": 0.4}
        wsl = {("node", "repo-a"): 0.1, ("claude", "repo-b"): 0.3}
        out = power.split_vmmem(win, wsl)
        self.assertAlmostEqual(sum(out.values()), 0.5)
        self.assertAlmostEqual(out[("node", "repo-a")], 0.1)
        self.assertAlmostEqual(out[("claude", "repo-b")], 0.3)
        self.assertNotIn(("vmmemWSL", None), out)

    def test_vmmem_kept_when_wsl_idle(self):
        out = power.split_vmmem({"vmmemWSL": 0.2}, {})
        self.assertEqual(out, {("vmmem", None): 0.2})

    def test_department_mapping(self):
        self.assertEqual(power.department_for("/home/u/work/tracker/src", "/home/u"), "tracker")
        self.assertEqual(power.department_for("/home/u/work/tracker/.worktrees/x", "/home/u"), "tracker")
        self.assertIsNone(power.department_for("/home/u/other", "/home/u"))
        self.assertIsNone(power.department_for("/home/u/work", "/home/u"))
        self.assertIsNone(power.department_for(None, "/home/u"))

    def test_attribute_no_gpu_sums_to_estimate(self):
        rows = power.attribute({("node", "r"): 0.25, ("x", None): 0.25}, {}, 0.0, CFG)
        self.assertAlmostEqual(sum(rows.values()), power.estimate(0.5, 0, CFG))
        self.assertTrue(all(k[2] == "estimate" for k in rows))

    def test_attribute_gpu_and_plug(self):
        rows = power.attribute({("a", None): 0.5}, {"a": 0.75}, 100.0, CFG)
        self.assertAlmostEqual(rows[("a", None, "gpu")], 75.0)
        self.assertAlmostEqual(rows[(power.IDLE_ROW, None, "gpu")], 25.0)
        plug = power.attribute({("a", None): 0.5}, {"a": 0.75}, 100.0, CFG, plug_w=90.0)
        self.assertAlmostEqual(sum(plug.values()), 90.0)
        self.assertTrue(all(k[2] == "plug" for k in plug))

    def test_parse_pmon_and_windows(self):
        text = "# gpu pid type sm mem enc dec command\n# Idx # C/G % % % % name\n0 10 G 30 5 0 0 game.exe\n0 11 G - - - - x\n0 12 C 10 1 0 0 python\n"
        f = power.parse_pmon(text)
        self.assertAlmostEqual(f["game"], 0.75)  # .exe stripped to match Get-Process names
        self.assertAlmostEqual(f["python"], 0.25)
        snap = power.parse_windows(json.dumps([{"Name": "a", "Id": 1, "CPU": 2.5}, {"Name": "b", "Id": 2, "CPU": None}]))
        self.assertEqual(snap, {("a", 1): 2.5})
        self.assertIsNone(power.parse_windows("not json"))
        self.assertIsNone(power.parse_windows(""))


class Buckets(unittest.TestCase):
    def test_rollup_average_and_wh(self):
        b = {}
        t0 = 1_000_000 * 900  # a bucket start
        power.add_sample(b, t0 + 10, 60, {("a", "r", "estimate"): 100.0})
        power.add_sample(b, t0 + 70, 60, {("a", "r", "estimate"): 50.0})
        rows = power.bucket_rows(str(t0), b[str(t0)])
        self.assertEqual(len(rows), 1)
        self.assertAlmostEqual(rows[0]["watts_avg"], 75.0)
        self.assertAlmostEqual(rows[0]["wh"], (100 * 60 + 50 * 60) / 3600.0, places=3)
        self.assertEqual((rows[0]["department"], rows[0]["source"]), ("r", "estimate"))
        self.assertEqual(power.closed(b, t0 + 100), [])
        self.assertEqual(power.closed(b, t0 + 900), [str(t0)])

    def test_top_rows_fold_into_other(self):
        b = {}
        rows = {("p%d" % i, None, "estimate"): float(i + 1) for i in range(power.TOP_ROWS + 5)}
        power.add_sample(b, 900, 60, rows)
        out = power.bucket_rows("900", b["900"])
        self.assertEqual(len(out), power.TOP_ROWS + 1)
        self.assertEqual(out[-1]["process"], power.OTHER_ROW)

    def test_offline_keeps_then_cap_drops(self):
        b = {}
        power.add_sample(b, 900, 60, {("a", None, "estimate"): 10.0})

        def fail(rows):
            raise RuntimeError("offline")

        with self.assertRaises(RuntimeError):
            power.upload(b, 5000, fail)
        self.assertIn("900", b)
        sent = []
        self.assertEqual(power.upload(b, 5000, sent.append), 1)
        self.assertEqual(b, {})
        power.add_sample(b, 900, 60, {("a", None, "estimate"): 10.0})
        power.prune(b, 900 + power.KEEP_S + 1)
        self.assertEqual(b, {})


class UploadEdgeCases(unittest.TestCase):
    def queue(self, n):
        b = {}
        for i in range(n):
            power.add_sample(b, i * power.BUCKET_S, 60, {("p%d" % j, None, "estimate"): 5.0 for j in range(2)})
        return b

    def test_1200_buckets_go_out_as_3_chunks(self):
        b = self.queue(600)  # 2 rows each = 1,200 rows
        posts = []
        n = power.upload(b, 10 ** 9, posts.append)
        self.assertEqual(n, 1200)
        self.assertEqual([len(p) for p in posts], [500, 500, 200])
        self.assertEqual(b, {})

    def test_failure_in_second_chunk_keeps_the_rest(self):
        b = self.queue(600)
        posts = []

        def send(rows):
            if posts:
                raise RuntimeError("offline")
            posts.append(rows)

        with self.assertRaises(RuntimeError):
            power.upload(b, 10 ** 9, send)
        self.assertEqual(len(b), 350)  # first chunk (250 buckets) removed

    def test_failed_upload_backs_off_15_minutes(self):
        class Stub(object):
            def __init__(self, cfg):
                pass

            def sample(self):
                return None

        orig = power.Sampler
        power.Sampler = Stub
        try:
            clock = [10 ** 6]
            sleeps, sends = [], []

            def send(rows):
                sends.append(clock[0])
                raise RuntimeError("offline")

            d = tempfile.mkdtemp()
            power.save_buckets(os.path.join(d, "power-buckets.json"),
                               {"990000": {"covered": 60.0, "rows": {"a\t\testimate": 600.0}}})

            def sleep(s):
                sleeps.append(s)
                clock[0] += 60

            power.run_loop(d, send, stop=lambda: clock[0] > 10 ** 6 + 40 * 60, sleep=sleep, now=lambda: clock[0])
        finally:
            power.Sampler = orig
        self.assertEqual(sends, [10 ** 6, 10 ** 6 + power.BUCKET_S, 10 ** 6 + 2 * power.BUCKET_S])

    def test_tab_in_process_name_stored_with_space(self):
        b = {}
        power.add_sample(b, 900, 60, {("a\tb\nc", "d\te", "estimate"): 10.0})
        out = power.bucket_rows("900", b["900"])
        self.assertEqual(len(out), 1)
        self.assertEqual((out[0]["process"], out[0]["department"]), ("a b c", "d e"))

    def test_once_leaves_open_buckets_queued(self):
        class Stub(object):
            def sample(self):
                return 60.0, {("a", None, "estimate"): 10.0}

        d = tempfile.mkdtemp()
        path = os.path.join(d, "power-buckets.json")
        power.save_buckets(path, {"0": {"covered": 60.0, "rows": {"old\t\testimate": 600.0}}})
        sent = []
        n = power.run_once(Stub(), path, sent.append, now=lambda: 5000.0)
        self.assertEqual(n, 1)
        left = power.load_buckets(path)
        self.assertEqual(list(left), ["4500"])  # the closed bucket "0" is gone, the open one stays


class SamplerTest(unittest.TestCase):
    def test_first_sample_and_gap_skipped_no_gpu(self):
        clock = [1000.0]
        snaps = [({("a", 1): 0.0}, {}), ({("a", 1): 6.0}, {}), ({("a", 1): 7.0}, {})]
        s = power.Sampler(CFG, home="/h", now=lambda: clock[0])
        s.ncpu = 1
        orig = (power.linux_snapshot, power.windows_snapshot, power.nvidia_watts, power.is_wsl, power.plug_watts)
        it = iter(snaps)
        plat = mock.patch.object(sys, "platform", "linux")  # macOS reads ps instead (v4 GenPyB5: "macOS uses mac_snapshot")
        plat.start()
        self.addCleanup(plat.stop)
        power.linux_snapshot = lambda home: next(it)
        power.windows_snapshot = lambda: None
        power.nvidia_watts = lambda: None
        power.is_wsl = lambda: False
        power.plug_watts = lambda ip: None
        try:
            if os.name == "nt":
                self.skipTest("linux path")
            self.assertIsNone(s.sample())          # first sample primes
            clock[0] += 60
            dt, rows = s.sample()                  # 6 cpu-seconds in 60 s on 1 core = 10%
            self.assertEqual(dt, 60)
            self.assertAlmostEqual(rows[("a", None, "estimate")], 10.0)
            self.assertAlmostEqual(rows[(power.IDLE_ROW, None, "estimate")], 30.0)
            clock[0] += power.MAX_GAP_S + 1        # sleep: not counted
            self.assertIsNone(s.sample())
        finally:
            (power.linux_snapshot, power.windows_snapshot, power.nvidia_watts, power.is_wsl, power.plug_watts) = orig

    @unittest.skipUnless(hasattr(os, "sysconf"), "needs /proc and sysconf")
    def test_linux_snapshot_reads_proc(self):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "42"))
            with open(os.path.join(d, "42", "stat"), "w") as f:
                f.write("42 (my proc) S " + " ".join(["0"] * 10) + " 300 100 " + " ".join(["0"] * 10))
            snap, dept = power.linux_snapshot("/h", proc=d)
            self.assertEqual(list(snap), [("my proc", 42)])
            self.assertAlmostEqual(snap[("my proc", 42)], 400 / float(os.sysconf("SC_CLK_TCK")))




class RunLoopStop(unittest.TestCase):
    def test_returns_when_stop_is_set(self):
        d = tempfile.mkdtemp()
        calls = []
        power.run_loop(d, lambda rows: None, stop=lambda: True, sleep=lambda s: calls.append(s))
        self.assertEqual(calls, [])


class LoopRounds(unittest.TestCase):
    def test_paused_round_takes_no_sample_and_resumes(self):
        d = tempfile.mkdtemp()
        paused = iter([True, False])
        stops = iter([False, False, True])
        slept, retries = [], []
        with mock.patch.object(power, "tick") as tick:
            why = power.run_loop(d, lambda rows: self.fail("nothing to upload"), stop=lambda: next(stops),
                                 sleep=slept.append, paused=lambda: next(paused), each_round=retries.append)
        self.assertEqual(why, "stopped")
        self.assertEqual(slept[0], power.SAMPLE_EVERY)  # the paused round only waited
        self.assertEqual(tick.call_count, 1)  # the round after the resume sampled
        self.assertEqual(len(retries), 1)  # and only that one may start an upload
        self.assertTrue(power.loop_lock_free(d))


class ReviewTwo(unittest.TestCase):
    def _buckets(self, n):
        b = {}
        for i in range(n):
            power.add_sample(b, i * power.BUCKET_S + 1, 60, {("p%d" % k, None, "estimate"): 10.0 for k in range(100)})
        return b

    def test_rejected_chunk_dropped_and_next_sent(self):
        b = self._buckets(30)  # 21 rows a bucket after folding: two chunks
        calls = []

        def send(rows):
            calls.append(len(rows))
            if len(calls) == 1:
                raise power.Rejected("HTTP 400")
        power.upload(b, 100 * power.BUCKET_S, send)
        self.assertGreater(len(calls), 1)
        self.assertEqual(b, {})

    def test_rejected_chunk_dropped_without_stderr(self):
        import unittest.mock as m
        b = self._buckets(2)

        def send(rows):
            raise power.Rejected("HTTP 400")
        with m.patch.object(power.sys, "stderr", None):  # pythonw on Windows
            power.upload(b, 100 * power.BUCKET_S, send)
        self.assertEqual(b, {})

    def test_server_error_keeps_chunk(self):
        b = self._buckets(2)

        def send(rows):
            raise RuntimeError("HTTP 500")
        with self.assertRaises(RuntimeError):
            power.upload(b, 100 * power.BUCKET_S, send)
        self.assertEqual(len(b), 2)

    def test_exe_suffix_stripped_from_gpu_names(self):
        text = "# gpu pid type sm mem enc dec command\n    0  1 C 30 1 - - chrome.exe\n    0  2 C 10 1 - - CHROME.EXE\n"
        self.assertEqual({k.lower() for k in power.parse_pmon(text)}, {"chrome"})
        self.assertNotIn("chrome.exe", power.parse_pmon(text))

class Guard(unittest.TestCase):
    def _fake(self):
        class S:
            def sample(self):
                return 60, {("p", None, "estimate"): 10.0}
        return S()

    def test_blank_process_name_sent_as_unknown(self):
        b = {}
        power.add_sample(b, 1, 60, {("   ", None, "estimate"): 10.0})
        bucket = list(b.values())[0]
        rows = power.bucket_rows(list(b)[0], bucket)
        self.assertEqual([r["process"] for r in rows], ["(unknown)"])
        self.assertEqual(len(bucket["rows"]), 1)  # the in-memory key is unchanged

    def test_tmp_file_is_per_process(self):
        import unittest.mock as m
        d = tempfile.mkdtemp()
        path = os.path.join(d, "b.json")
        seen = []
        real = os.replace
        with m.patch.object(power.os, "replace", lambda a, b: (seen.append(a), real(a, b))):
            power.save_buckets(path, {"1": {}})
        self.assertEqual(seen, [path + ".%d.tmp" % os.getpid()])
        self.assertEqual(os.listdir(d), ["b.json"])

    def test_403_is_rejected_and_chunk_dropped(self):
        import io
        import unittest.mock as m
        import urllib.error
        import tracker
        err = urllib.error.HTTPError("http://x", 403, "Forbidden", {}, io.BytesIO(b'{"error":"pc a belongs to another person"}'))
        cfg = {"endpoint": "http://x", "key": "k", "pc_name": "a"}
        logged = []
        with m.patch.object(tracker.urllib.request, "urlopen", side_effect=err), m.patch.object(tracker, "load_config", return_value=cfg), \
                m.patch.object(tracker, "log", logged.append), m.patch.object(tracker, "is_paused", lambda: False):
            send = tracker.power_sender(cfg)
            b = {}
            power.add_sample(b, 1, 60, {("p", None, "estimate"): 10.0})
            power.upload(b, 100 * power.BUCKET_S, send)
        self.assertEqual(b, {})
        self.assertTrue(any("belongs to another person" in x for x in logged))

    def test_two_writers_in_threads_keep_every_bucket(self):
        import threading
        d = tempfile.mkdtemp()
        path = os.path.join(d, "b.json")
        base = int(time.time() // power.BUCKET_S) * power.BUCKET_S

        def writer(offset):
            for i in range(15):
                power.run_once(self._fake(), path, now=lambda: base - (2 * i + offset) * power.BUCKET_S + 5)
        ts = [threading.Thread(target=writer, args=(o,)) for o in (0, 1)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertEqual(len(power.load_buckets(path)), 30)

    def test_lock_timeout(self):
        d = tempfile.mkdtemp()
        path = os.path.join(d, "b.json")
        clock = [0.0]
        with power.buckets_lock(path):
            with self.assertRaises(power.LockTimeout):
                with power.buckets_lock(path, wait=1, sleep=lambda s: clock.__setitem__(0, clock[0] + 5), now=lambda: clock[0]):
                    self.fail("must not get the lock")

    def test_run_once_skips_the_round_while_locked(self):
        import unittest.mock as m
        d = tempfile.mkdtemp()
        path = os.path.join(d, "b.json")
        orig = power.buckets_lock

        def short(p, wait=None):
            return orig(p, wait=0.3)
        with orig(path), m.patch.object(power, "buckets_lock", short), m.patch.object(power, "warn") as w:
            self.assertEqual(power.run_once(self._fake(), path), 0)
        self.assertTrue(w.called)
        self.assertFalse(os.path.exists(path))

    def test_run_loop_survives_a_lock_file_error(self):
        import unittest.mock as m
        d = tempfile.mkdtemp()
        logged = []
        stops = iter([False, False, True])
        with m.patch.object(power, "buckets_lock", side_effect=OSError("read-only")):
            power.run_loop(d, lambda rows: None, log=logged.append, stop=lambda: next(stops), sleep=lambda s: None)
        self.assertEqual(len(logged), 2)
        self.assertIn("round skipped", logged[0])

    def test_once_waits_60_seconds_for_the_lock(self):
        import unittest.mock as m
        d = tempfile.mkdtemp()
        path = os.path.join(d, "b.json")
        clock = [0.0]
        waited = []

        def sleeper(s):
            clock[0] += 5
            waited.append(s)
        real = power.buckets_lock

        def lock(p, wait=power.LOCK_WAIT_S):
            return real(p, wait=wait, sleep=sleeper, now=lambda: clock[0])
        with real(path), m.patch.object(power, "buckets_lock", lock), m.patch.object(power, "warn"):
            self.assertEqual(power.run_once(self._fake(), path), 0)
            short = clock[0]
            clock[0] = 0.0
            self.assertEqual(power.run_once(self._fake(), path, lock_wait=power.ONCE_LOCK_WAIT_S), 0)
        self.assertLessEqual(short, 15)
        self.assertGreaterEqual(clock[0], 60)
        self.assertEqual(power.ONCE_LOCK_WAIT_S, 60)

    def test_windows_branch_uses_msvcrt(self):
        import types
        import unittest.mock as m
        calls = []
        state = {"fail": 2}

        def locking(fd, mode, n):
            calls.append(mode)
            if mode == 1 and state["fail"] != 0:  # LK_NBLCK
                state["fail"] -= 1
                raise OSError("locked")
        fake = types.SimpleNamespace(LK_NBLCK=1, LK_UNLCK=0, locking=locking)
        path = os.path.join(tempfile.mkdtemp(), "b.json")
        with m.patch.dict(sys.modules, {"msvcrt": fake}), m.patch.object(power, "os", types.SimpleNamespace(name="nt")):
            with power.buckets_lock(path, sleep=lambda s: None):
                pass
            self.assertEqual(calls, [1, 1, 1, 0])  # two retries, then the lock, then the unlock
            clock = [0.0]
            calls[:] = []
            state["fail"] = -1  # never gets the lock
            with self.assertRaises(power.LockTimeout):
                with power.buckets_lock(path, wait=1, sleep=lambda s: clock.__setitem__(0, clock[0] + 2), now=lambda: clock[0]):
                    pass
            self.assertTrue(calls and set(calls) == {1})


HOLDER = ("import sys, time; sys.path.insert(0, %r); import power\n"
          "with power.loop_lock(sys.argv[1]) as got:\n"
          "    print('held' if got else 'busy', flush=True)\n"
          "    sys.stdin.readline()\n")


class LoopLock(unittest.TestCase):
    def hold(self, d):
        """Holds the loop lock in a separate process until its stdin closes."""
        proc = subprocess.Popen([sys.executable, "-c", HOLDER % os.path.join(HERE, "..", "scripts"), d],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, universal_newlines=True)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.stdout.close)
        self.addCleanup(proc.stdin.close)
        self.assertEqual(proc.stdout.readline().strip(), "held")
        return proc

    def test_second_run_loop_returns_at_once_with_a_log_line(self):
        d = tempfile.mkdtemp()
        proc = self.hold(d)
        logged = []
        self.assertFalse(power.loop_lock_free(d))
        power.run_loop(d, lambda rows: None, log=logged.append, stop=lambda: False,
                       sleep=lambda s: self.fail("must not sleep"))
        self.assertEqual(len(logged), 1)
        self.assertIn("held by another collector", logged[0])
        proc.stdin.close()
        proc.wait()
        self.assertTrue(power.loop_lock_free(d))

    def test_unopenable_lock_file_runs_the_loop_unlocked(self):
        d = tempfile.mkdtemp()
        rounds = []
        with mock.patch.object(power, "_loop_rounds", lambda *a: rounds.append(1)), \
                mock.patch("builtins.open", side_effect=OSError("denied")):
            power.run_loop(d, lambda rows: None)
        self.assertEqual(rounds, [1])
        with mock.patch("builtins.open", side_effect=OSError("denied")):
            self.assertFalse(power.loop_lock_free(d))

    def test_unopenable_lock_file_headless_does_not_start(self):
        d = tempfile.mkdtemp()
        logged = []
        with mock.patch.object(power, "_loop_rounds", side_effect=AssertionError("no round")), \
                mock.patch("builtins.open", side_effect=OSError("denied")):
            why = power.run_loop(d, lambda rows: None, log=logged.append, require_lock=True)
        self.assertEqual(why, "busy")
        self.assertEqual(logged, ["power: loop lock cannot be opened, not starting"])

    def test_unlock_error_is_warned_and_lock_released(self):
        d = tempfile.mkdtemp()
        proc = self.hold(d)
        self.assertFalse(power.loop_lock_free(d))  # before: held by the other process
        proc.stdin.close()
        proc.wait()
        warned = []
        real_unlock = power._unlock

        def failing_unlock(fh):
            bad = mock.Mock()
            bad.fileno.side_effect = OSError("bad handle")
            real_unlock(bad)  # the unlock itself fails; closing the file releases the lock
        with mock.patch.object(power, "warn", warned.append), mock.patch.object(power, "_unlock", failing_unlock):
            with power.loop_lock(d) as got:
                self.assertTrue(got)
        self.assertEqual(warned, ["power: unlock failed: bad handle"])
        self.assertTrue(power.loop_lock_free(d))  # after: released

    def test_two_simultaneous_starts_second_exits_at_once(self):
        d = tempfile.mkdtemp()
        logged = []
        with power.loop_lock(d) as first:  # the first collector is running
            self.assertTrue(first)
            power.run_loop(d, lambda rows: None, log=logged.append, sleep=lambda s: self.fail("must not sleep"))
        self.assertEqual(len(logged), 1)
        self.assertTrue(power.loop_lock_free(d))

    def test_lock_is_released_when_the_loop_returns(self):
        d = tempfile.mkdtemp()
        power.run_loop(d, lambda rows: None, stop=lambda: True)
        self.assertTrue(power.loop_lock_free(d))
        stops = iter([False, True])
        power.run_loop(d, lambda rows: None, stop=lambda: next(stops), sleep=lambda s: None)
        self.assertTrue(power.loop_lock_free(d))

    def test_waiting_loop_retries_every_minute_and_takes_over(self):
        d = tempfile.mkdtemp()
        proc = self.hold(d)
        logged, slept = [], []

        def sleep(s):
            slept.append(s)
            if len(slept) == 3:  # the other collector dies
                proc.stdin.close()
                proc.wait()
        stops = iter([False, True])  # first call after the loop took the lock: run one round, then stop
        rounds = []
        orig = power._loop_rounds
        power._loop_rounds = lambda *a: rounds.append(1)
        try:
            power.run_loop(d, lambda rows: None, log=logged.append, stop=lambda: False, sleep=sleep, wait_for_lock=True)
        finally:
            power._loop_rounds = orig
        self.assertEqual(slept, [60, 60, 60])
        self.assertEqual(len([m for m in logged if "held by another collector" in m]), 1)  # said once
        self.assertEqual(rounds, [1])

    def test_waiting_loop_gives_up_when_stopped(self):
        d = tempfile.mkdtemp()
        self.hold(d)
        stopped = []
        power.run_loop(d, lambda rows: None, stop=lambda: bool(stopped), sleep=lambda s: stopped.append(s), wait_for_lock=True)
        self.assertEqual(stopped, [60])

    def test_stale_loop_releases_and_returns(self):
        d = tempfile.mkdtemp()
        logged = []
        changed = iter([False, True])
        rounds = []
        power.run_loop(d, lambda rows: rows, log=logged.append, stop=lambda: False,
                       sleep=lambda s: rounds.append(s), code_changed=lambda: next(changed))
        self.assertEqual(len(rounds), 1)  # one full round, then the change is noticed
        self.assertTrue(any("code changed" in m for m in logged))
        self.assertTrue(power.loop_lock_free(d))

    def test_stale_loop_returns_code_changed_reason(self):
        d = tempfile.mkdtemp()
        changed = iter([False, True])
        why = power.run_loop(d, lambda rows: rows, stop=lambda: False, sleep=lambda s: None, code_changed=lambda: next(changed))
        self.assertEqual(why, "code_changed")
        self.assertEqual(power.run_loop(d, lambda rows: rows, stop=lambda: True), "stopped")


if __name__ == "__main__":
    unittest.main()


# Recorded from an Apple M4 MacBook Air (values only, trimmed). Amperage/Voltage are unsigned 64-bit like the real ones.
IOREG_BATTERY = (
    '  | {\n  |   "ExternalConnected" = No\n  |   "Voltage" = 12937\n  |   "InstantAmperage" = 18446744073709550872\n'
    '  |   "PowerTelemetryData" = {"SystemLoad"=%s,"AccumulatedSystemLoad"=8201649169,"SystemPowerIn"=%s,'
    '"BatteryPower"=18446744073709540745}\n  |   "IsCharging" = No\n  | }\n')
MAC_PS = ("  610 599:40.09 WindowServer\n71251 350:26.01 claude\n  873 0:00.50 Google Chrome Helper (Renderer)\n"
          " 1289 1-02:03:04 Otter\nnot a line\n   55 abc node\n")


class MacCollector(unittest.TestCase):
    def test_battery_system_load_is_milliwatts(self):
        self.assertAlmostEqual(power.parse_mac_battery(IOREG_BATTERY % (10871, 0)), 10.871)

    def test_battery_falls_back_to_amperage_times_voltage(self):
        # -744 mA at 12.937 V while discharging
        self.assertAlmostEqual(power.parse_mac_battery(IOREG_BATTERY % (0, 0)), 744 * 12937 / 1e6)

    def test_adapter_power_in_when_not_discharging(self):
        text = (IOREG_BATTERY % (0, 31000)).replace("18446744073709550872", "1500")
        self.assertAlmostEqual(power.parse_mac_battery(text), 31.0)

    def test_no_telemetry_means_none(self):
        self.assertIsNone(power.parse_mac_battery(""))
        self.assertIsNone(power.parse_mac_battery('"Voltage" = 12937\n"InstantAmperage" = 0\n'))

    def test_ps_parsing_keeps_names_with_spaces_and_skips_junk(self):
        snap = power.parse_mac_ps(MAC_PS)
        self.assertEqual(snap[("WindowServer", 610)], 599 * 60 + 40.09)
        self.assertEqual(snap[("Google Chrome Helper (Renderer)", 873)], 0.5)
        self.assertEqual(snap[("Otter", 1289)], 86400 + 2 * 3600 + 3 * 60 + 4)
        self.assertEqual(len(snap), 4)
        self.assertIsNone(power.parse_cpu_time("x:y"))

    def test_apple_chip_defaults(self):
        self.assertEqual(power.model_defaults("Apple M4"), (3.0, 15.0))
        self.assertEqual(power.model_defaults("Apple M3 Pro"), (6.0, 30.0))
        self.assertEqual(power.model_defaults("Apple M2 Ultra"), (8.0, 60.0))

    def _sample(self, watts):
        clock = [1000.0]
        snaps = iter([({("a", 1): 0.0}, {}), ({("a", 1): 6.0}, {})])
        s = power.Sampler(CFG, home="/h", now=lambda: clock[0])
        s.ncpu = 1
        with mock.patch.object(sys, "platform", "darwin"), mock.patch.object(power, "mac_snapshot", lambda: next(snaps)), \
                mock.patch.object(power, "windows_snapshot", lambda: None), mock.patch.object(power, "is_wsl", lambda: False), \
                mock.patch.object(power, "nvidia_watts", lambda: None), mock.patch.object(power, "plug_watts", lambda ip: None), \
                mock.patch.object(power, "mac_watts", lambda: watts):
            self.assertIsNone(s.sample())
            clock[0] += 60
            return s.sample()[1]

    def test_measured_total_is_split_and_marked_plug(self):
        rows = self._sample(12.0)
        self.assertAlmostEqual(sum(rows.values()), 12.0)
        self.assertEqual({k[2] for k in rows}, {"plug"})
        self.assertIn(("a", None, "plug"), rows)

    def test_no_reading_falls_back_to_the_estimate(self):
        rows = self._sample(None)
        self.assertEqual({k[2] for k in rows}, {"estimate"})
        self.assertAlmostEqual(rows[("a", None, "estimate")], 10.0)
