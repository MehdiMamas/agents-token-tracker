#!/usr/bin/env python3
"""claude-token-tracker uploader: reads Claude Code transcripts and sends token counts to the dashboard.

  tracker.py sync [--all | --session FILE] [--force] [--dry-run]   upload what is new
  tracker.py live | push-limits | update | mark-reset | bank N | status | configure | tray-setup | power
  tracker.py hook session-start | session-end | stop              called by the Claude Code hooks

Only counts, model names, tool names and project names go up (chat text only with share_chats on).
Python 3.8+ standard library only. Data lives in ~/.claude-token-tracker (or CLAUDE_TOKEN_TRACKER_DIR).
"""
import argparse
import copy
import datetime
import glob
import hashlib
import json
import math
import os
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ctt_autostart  # noqa: E402
import ctt_codex  # noqa: E402
import ctt_reader  # noqa: E402
import ctt_router  # noqa: E402
import power  # noqa: E402
from ctt_categories import load_rules  # noqa: E402
from ctt_parser import parse_transcript  # noqa: E402
from statusline import (ACCOUNT_SALT, LIMITS_PATH, claim_live, claude_json_paths, is_paused, limit_checks, limits_for, merge_snapshot,  # noqa: E402,F401
                        load_json, plan_from_tier, private_opener, read_account as _read_account, save_json, windows_sig)

HOME = os.path.expanduser("~")
DATA_DIR = os.environ.get("CLAUDE_TOKEN_TRACKER_DIR") or os.path.join(HOME, ".claude-token-tracker")
CONFIG_PATH = os.path.join(DATA_DIR, "config.json")
STATE_PATH = os.path.join(DATA_DIR, "state.json")
UPDATE_PATH = os.path.join(DATA_DIR, "update.json")
LOCK_PATH = os.path.join(DATA_DIR, "sync.lock")
LOG_PATH = os.path.join(DATA_DIR, "tracker.log")
UPLOADED_PATH = os.path.join(DATA_DIR, "uploaded.json")
INSTALL_PATH = os.path.join(DATA_DIR, "install.py")
CODEX_PATH = os.path.join(DATA_DIR, "codex.json")
LIMITS_QUEUE_PATH = os.path.join(DATA_DIR, "limits-queue.json")

MAX_BODY_BYTES = 3_500_000
BATCH_MESSAGES = 150
BATCH_SESSIONS = 40
BATCH_CHAT_CHARS = 1_500_000
CHAT_VERSION = 1
CATCHUP_EVERY = 3 * 3600
UPDATE_EVERY = 1800
UPDATE_TIMEOUT = 10
READER_RETRY = 6 * 3600  # a server that does not know a tool is asked again after this
LIMITS_EVERY = 120
LIMITS_QUEUE_MAX = 5000  # about a month of readings every 10 minutes
RETRY_EVERY = 600
LIVE_LOCK_STALE = 600
LOCK_STALE = 1800
SWITCH_WAIT = 120
POST_TIMEOUT = 60
POST_TRIES = 3
CALL_TIMEOUT = 10
INSTALL_TIMEOUT = 300
LOG_MAX = 1_048_576
# What the server accepts per list in one request (src/lib/ingest.ts); a longer list is split before sending.
LIST_CAPS = {"messages": 5000, "sessions": 5000, "turns": 20000, "chat_turns": 2000, "limits": 100, "router_events": 1000}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_WORKTREE = re.compile(r"[\\/](\.claude[\\/]worktrees|\.worktrees|\.autopilot-worktrees)([\\/].*)?$")
_verbose = False


def read_plugin_version():
    """The version in the plugin.json beside this script's folder ("0" when unreadable)."""
    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".claude-plugin", "plugin.json")
    return str(load_json(path, {}).get("version") or "0")


def read_marketplace_version():
    """The version the installer last put under the data dir's marketplace folder, or None."""
    path = os.path.join(DATA_DIR, "marketplace", "plugin", ".claude-plugin", "plugin.json")
    return load_json(path, {}).get("version")


CLIENT_VERSION = read_plugin_version()


# ------------------------------------------------------------------ log, config, state

def log(msg):
    line = "%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    try:
        os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
        if os.path.exists(LOG_PATH) and os.path.getsize(LOG_PATH) > LOG_MAX:
            os.replace(LOG_PATH, LOG_PATH + ".1")
        with open(LOG_PATH, "a", encoding="utf-8", opener=private_opener) as f:
            f.write(line + "\n")
    except OSError:
        pass
    if _verbose:
        print(msg)


def load_config():
    cfg = load_json(CONFIG_PATH, {})
    cfg.setdefault("pc_name", socket.gethostname())
    return cfg


def load_state():
    st = load_json(STATE_PATH, {})
    for key, default in (("files", {}), ("projects", {}), ("last_catchup", 0), ("router_log", {}), ("router_decisions", {})):
        st.setdefault(key, default)
    return st


def save_state(state):
    save_json(STATE_PATH, state)


def load_update_state():
    st = load_json(UPDATE_PATH, {})
    old = None
    for key in ("installed_hash", "last_update_check"):
        if key not in st:  # an older version kept these in state.json
            old = load_json(STATE_PATH, {}) if old is None else old
            if key in old:
                st[key] = old[key]
    return st


def note_update_check(**fields):
    st = load_update_state()
    st["last_update_check"] = time.time()
    st.update(fields)
    save_json(UPDATE_PATH, st)


def sweep_old_tmp(max_age=86400):
    """Removes temp files a crashed write left behind (state, limits, live) once they are a day old."""
    now = time.time()
    for pattern in ("state.json.*.tmp", "limits.json.*.tmp", "live.json.*.tmp"):
        for path in glob.glob(os.path.join(glob.escape(DATA_DIR), pattern)):
            try:
                if now - os.path.getmtime(path) > max_age:
                    os.remove(path)
            except OSError:
                pass


# ------------------------------------------------------------------ account, payload

def read_account(paths=None):
    return _read_account(paths or claude_json_paths())


def account_hash(paths=None):
    acct = read_account(paths)
    return acct["hash"] if acct else None


def base_payload(cfg, rules_version=None):
    """Fields every upload carries; the account fields only while signed in to Claude."""
    p = {"pc": cfg.get("pc_name"), "client_version": CLIENT_VERSION, "rules_version": rules_version}
    acct = read_account()
    if acct:
        for key, field in (("hash", "account"), ("email", "account_email"), ("name", "account_name"),
                           ("org", "account_org"), ("plan", "account_plan")):
            if acct.get(key):
                p[field] = acct[key]
    return p


# ------------------------------------------------------------------ network

class PayloadTooLarge(Exception):
    pass


class Rejected(Exception):
    """The server refused the upload as invalid: sending it again would never work."""


def _headers(cfg):
    return {"Content-Type": "application/json", "Authorization": "Bearer " + str(cfg.get("key") or ""),
            "User-Agent": "claude-token-tracker/" + CLIENT_VERSION}


def _url(cfg, path):
    return str(cfg.get("endpoint") or "").rstrip("/") + path


def _dump(payload):
    return json.dumps(payload, separators=(",", ":")).encode("utf-8")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib hands the key on to whatever address a redirect names, so no request that carries one follows any."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "sent on to %s, not followed; if that is your dashboard, use its address" % newurl, headers, fp)


def open_url(req, timeout):
    """For every request with a key: follows no redirect, and asks a dashboard on this PC directly
    (unlike a browser, urllib sends 127.0.0.1 through a web proxy too)."""
    local = urllib.parse.urlsplit(req.full_url).hostname in ("127.0.0.1", "localhost")
    return urllib.request.build_opener(_NoRedirect(), *([urllib.request.ProxyHandler({})] if local else [])).open(req, timeout=timeout)


def post(cfg, payload, path="/api/ingest"):
    """Sends one JSON body: 3 tries (2, 4, 6 s apart) for server and network trouble, none for a refusal."""
    body, last = _dump(payload), None
    for attempt in range(POST_TRIES):
        req = urllib.request.Request(_url(cfg, path), data=body, headers=_headers(cfg), method="POST")
        try:
            with open_url(req, POST_TIMEOUT) as resp:
                raw = resp.read()
            try:
                save_json(UPLOADED_PATH, {"at": time.time()})
            except OSError:
                pass
            return json.loads(raw.decode("utf-8")) if raw.strip() else {}
        except urllib.error.HTTPError as e:
            text = e.read()[:300].decode("utf-8", "replace") if hasattr(e, "read") else ""
            msg = "server refused upload: HTTP %s %s" % (e.code, text)
            if e.code == 413:
                raise PayloadTooLarge(msg)
            if e.code == 400:
                raise Rejected(msg)
            if e.code == 403:
                log("this PC name belongs to another person: set your own with tracker.py configure --pc <name>")
                raise Rejected(msg)
            if 400 <= e.code < 500:
                raise RuntimeError(msg)
            last = "HTTP %s" % e.code
        except (urllib.error.URLError, OSError) as e:
            last = str(e)
        if attempt < POST_TRIES - 1:
            time.sleep(2 * (attempt + 1))
    raise RuntimeError("upload failed: %s" % last)


def http_get(cfg, path):
    req = urllib.request.Request(_url(cfg, path), headers=_headers(cfg))
    with open_url(req, UPDATE_TIMEOUT) as resp:
        return resp.read()


def _body_size(payload):
    return len(_dump(payload))


def _lists(payload):
    return {k: v for k, v in payload.items() if isinstance(v, list) and len(v) > 1}


def _too_big(payload, limit):
    return _body_size(payload) > limit or any(len(payload.get(k) or ()) > cap for k, cap in LIST_CAPS.items())


def _split_post(payload):
    """The biggest list cut in two: the first half keeps every field, the second only the plain ones."""
    key = max(_lists(payload), key=lambda k: len(_dump(payload[k])))
    half = len(payload[key]) // 2
    first = dict(payload, **{key: payload[key][:half]})
    second = {k: v for k, v in payload.items() if not isinstance(v, list)}
    second[key] = payload[key][half:]
    return first, second


def post_chunked(cfg, payload, limit, send):
    """Sends payload as one or more requests no bigger than limit bytes (and the server's list caps).
    A 413 halves the biggest list and tries again. Returns how many requests were sent."""
    if _lists(payload) and _too_big(payload, limit):
        a, b = _split_post(payload)
        return post_chunked(cfg, a, limit, send) + post_chunked(cfg, b, limit, send)
    try:
        send(cfg, payload)
        return 1
    except PayloadTooLarge:
        if not _lists(payload):
            raise
    a, b = _split_post(payload)
    return post_chunked(cfg, a, limit, send) + post_chunked(cfg, b, limit, send)


# ------------------------------------------------------------------ transcripts, projects

def claude_dir():
    return os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude")


def is_ci_project(name):
    return "-work-" in name + "-" and ("gh-runners" in name or "actions-runner" in name)


def _project_dir_of(path):
    rel = os.path.relpath(path, os.path.join(claude_dir(), "projects"))
    return rel.split(os.sep)[0]


def _subagent_files(stem):
    pat = glob.escape(stem)
    j = os.path.join  # native separators: on Windows a "/" pattern returns mixed paths, so one file got two state keys
    return glob.glob(j(pat, "subagents", "*.jsonl")) + glob.glob(j(pat, "subagents", "workflows", "*", "agent-*.jsonl"))


def all_transcripts():
    base = glob.escape(os.path.join(claude_dir(), "projects"))
    j = os.path.join
    found = glob.glob(j(base, "*", "*.jsonl")) + glob.glob(j(base, "*", "*", "subagents", "*.jsonl")) + \
        glob.glob(j(base, "*", "*", "subagents", "workflows", "*", "agent-*.jsonl"))
    return [p for p in found if not is_ci_project(_project_dir_of(p))]


def session_transcripts(path):
    out = [path] if os.path.exists(path) else []
    return out + _subagent_files(os.path.splitext(path)[0])


def repo_name_from_url(url):
    url = (url or "").strip().rstrip("/")
    if url.endswith(".git"):
        url = url[:-4]
    return re.split(r"[/:\\]", url)[-1] or None


def project_resolver(cache):
    """cwd -> project name: the git remote's repo name, else the folder name. Answers are kept in cache."""
    def resolve(cwd):
        if not cwd:
            return "unknown"
        if cwd in cache:
            return cache[cwd]
        base = _WORKTREE.sub("", cwd) or cwd
        name = None
        if os.path.isdir(base):
            try:
                r = subprocess.run(["git", "-C", base, "remote", "get-url", "origin"], stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, timeout=10, creationflags=NO_WINDOW)
                if r.returncode == 0:
                    name = repo_name_from_url(r.stdout.decode("utf-8", "replace"))
            except (OSError, subprocess.SubprocessError):
                pass
        cache[cwd] = name or os.path.basename(base.rstrip("/\\")) or base
        return cache[cwd]
    return resolve


def file_stamp(st):
    return [st.st_size, int(st.st_mtime)]


def sig(item):
    return hashlib.sha1(json.dumps(item, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()[:16]


# ------------------------------------------------------------------ sync

class _Lock(object):
    """sync.lock: one sync at a time per PC. A lock older than `stale` seconds belongs to a dead process."""

    def __init__(self, wait, stale):
        self.wait, self.stale, self.held = wait, stale, False

    def __enter__(self):
        os.makedirs(DATA_DIR, exist_ok=True)
        deadline = time.time() + self.wait
        while True:
            try:
                fd = os.open(LOCK_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(fd, str(os.getpid()).encode())
                os.close(fd)
                self.held = True
                return self
            except FileExistsError:
                pass
            try:
                if time.time() - os.stat(LOCK_PATH).st_mtime > self.stale:
                    os.remove(LOCK_PATH)
                    continue
            except OSError:
                continue
            if time.time() >= deadline:
                return self
            time.sleep(2)

    def __exit__(self, *exc):
        if self.held:
            try:
                os.remove(LOCK_PATH)
            except OSError:
                pass


class _Batch(object):
    """Rows waiting for one request, with the state to save once that request is accepted."""

    def __init__(self):
        self.messages, self.sessions, self.turns, self.chat, self.chat_chars = [], [], [], [], 0
        self.files, self.router = {}, None

    def due(self):
        return (len(self.messages) >= BATCH_MESSAGES or len(self.sessions) >= BATCH_SESSIONS
                or self.chat_chars >= BATCH_CHAT_CHARS)


def sync(paths, force=False, dry_run=False, wait=None, stale=LOCK_STALE, stamp_catchup=False):
    if wait is None:
        wait = 120 if len(paths) < 20 else 5
    with _Lock(wait, stale) as lock:
        if not lock.held:
            return {"skipped": True}
        cfg = load_config()  # not before the lock: this PC may have moved to another server during the wait
        if not dry_run and not (cfg.get("endpoint") and cfg.get("key")):
            raise SystemExit("Not configured: run tracker.py configure --endpoint URL --key KEY")
        sweep_old_tmp()
        return _sync_locked(cfg, paths, force, dry_run, stamp_catchup)


def check_server(cfg):
    """Ends a running sync once config.json names another server (this PC moved), has no key (an uninstall removed it) or says no chats."""
    now = load_config()
    if _url(now, "") != _url(cfg, "") or not now.get("key"):
        raise RuntimeError("this PC no longer sends to %s" % _url(cfg, ""))
    if cfg.get("share_chats") is True and now.get("share_chats") is not True:
        raise RuntimeError("chat upload was turned off, the next sync sends the rest without chats")


def send(cfg, payload):
    check_server(cfg)
    return post(cfg, payload)


def save_progress(cfg, state):
    """save_state for a running sync. One that lost its lock ends here once this PC moved: the new server has none of what it sent."""
    check_server(cfg)
    save_state(state)
    try:
        os.utime(LOCK_PATH)  # still at work, so nobody takes the lock for a dead process's
    except OSError:
        pass


def _diff(new, old):
    """The items of new (id -> item) whose signature differs from the one stored in old (id -> sig)."""
    return {k: sig(v) for k, v in new.items()}, [v for k, v in new.items() if old.get(k) != sig(v)]


def _sync_locked(cfg, paths, force, dry_run, stamp_catchup):
    state = load_state()
    if force and stamp_catchup:  # --all: the model router's log and decisions too, from their first line on
        state.update(router_log={}, router_decisions={})
    rules = load_rules()
    share = cfg.get("share_chats") is True
    resolve = project_resolver(state["projects"])
    totals = {"files_scanned": 0, "files_changed": 0, "messages_sent": 0, "sessions_sent": 0, "router_rows": 0,
              "projects": {}, "router_events": 0}
    batch = _Batch()

    def flush():
        nonlocal batch
        b, batch = batch, _Batch()
        if b.messages or b.sessions or b.turns or b.chat:
            payload = dict(base_payload(cfg, rules.version), sessions=b.sessions, turns=b.turns, messages=b.messages)
            if b.chat:
                payload["chat_turns"] = b.chat
            if not dry_run:
                post_chunked(cfg, payload, MAX_BODY_BYTES, send)
        if dry_run:
            return
        state["files"].update(b.files)
        if b.router is not None:
            state["router_log"] = b.router
        if b.files or b.router is not None:
            save_progress(cfg, state)

    for path in paths:
        totals["files_scanned"] += 1
        try:
            stamp = file_stamp(os.stat(path))
        except OSError:
            continue
        old = state["files"].get(path) or {}
        stale_rules = old.get("rules") != rules.version
        stale_chat = share and old.get("chat_version") != CHAT_VERSION
        if not force and not stale_rules and not stale_chat and old.get("stamp") == stamp:
            continue
        try:
            parsed = parse_transcript(path, rules, resolve, with_chat=share)
        except Exception as e:  # noqa: BLE001 - one bad file must not stop the rest
            log("parse error %s: %s" % (path, e))
            continue
        prior = {} if force or stale_rules else old
        new = {"stamp": stamp, "rules": rules.version, "msgs": {}, "turns": {}, "session": None}
        if parsed:
            totals["files_changed"] += 1
            sid = parsed["session"]["session_id"]
            new["msgs"], send_m = _diff({m["message_id"]: m for m in parsed["messages"]}, prior.get("msgs") or {})
            new["turns"], send_t = _diff({str(t["turn"]): t for t in parsed["turns"]}, prior.get("turns") or {})
            new["session"] = sig(parsed["session"])
            send_s = [parsed["session"]] if new["session"] != prior.get("session") else []
            send_c = []
            if share:
                chat = {str(c["turn"]): c for c in parsed.get("chat") or []}
                new["chat"], send_c = _diff(chat, {} if stale_chat else prior.get("chat") or {})
                send_c = [dict(c, session_id=sid) for c in send_c]
                new["chat_version"] = CHAT_VERSION
                if stale_chat and not send_s:
                    send_s = [parsed["session"]]
            for m in send_m:
                totals["projects"][m["project"]] = totals["projects"].get(m["project"], 0) + 1
            totals["messages_sent"] += len(send_m)
            totals["sessions_sent"] += len(send_s)
            batch.messages += send_m
            batch.turns += send_t
            batch.sessions += send_s
            batch.chat += send_c
            batch.chat_chars += sum(len(json.dumps(c)) for c in send_c)
        batch.files[path] = new
        if batch.due():
            flush()

    try:
        claude = claude_dir()
        rstate = state["router_log"]
        lines, rnew = ctt_router.read_new(ctt_router.log_path(claude), rstate)
        cache = {}
        rows = [r for r in (ctt_router.message_row(ln, claude, resolve, cache) for ln in lines) if r]
        seen = copy.deepcopy(rstate.get("sessions") or {})
        srows = ctt_router.session_rows(rows, seen)
        if seen:
            rnew["sessions"] = seen
        totals["router_rows"] = len(rows)
        totals["messages_sent"] += len(rows)
        totals["sessions_sent"] += len(srows)
        batch.messages += rows
        batch.sessions += srows
        batch.router = rnew
    except Exception as e:  # noqa: BLE001 - the router log is optional
        log("router log error: %s" % e)
    flush()
    totals["router_events"] = send_router_events(cfg, state, rules, dry_run)
    if stamp_catchup and not dry_run:
        state["last_catchup"] = time.time()
        save_progress(cfg, state)
    return totals


def send_router_events(cfg, state, rules, dry_run=False):
    """Uploads new router decision events (the first run after an upgrade re-reads all of them once)."""
    try:
        read_from = {} if not state.get("router_outcomes_backfilled") else state.get("router_decisions") or {}
        events, offsets = ctt_router.read_decisions(claude_dir(), read_from)
        if dry_run:
            return len(events)
        for chunk in ctt_router.batches(events):
            send(cfg, dict(base_payload(cfg, rules.version), router_events=chunk))
        state["router_decisions"] = offsets
        state["router_outcomes_backfilled"] = True
        save_progress(cfg, state)
        return len(events)
    except Exception as e:  # noqa: BLE001
        log("router decisions error: %s" % e)
        return 0


# ------------------------------------------------------------------ the tools on this computer

class Claude(ctt_reader.Reader):
    id, name, by_row = "claude", "Claude Code", True

    def home(self):
        return os.path.join(claude_dir(), "projects")

    def files(self):
        return all_transcripts()

    def read(self, path, rules, resolve_project, with_chat=False):
        got = parse_transcript(path, rules, resolve_project, with_chat=with_chat) or {"messages": [], "turns": [], "session": None}
        return dict({"account": None, "limits": [], "chat": []}, **got)  # a transcript names no account, and limits come from the status line


READERS = [Claude(), ctt_codex.Codex()]


def found_readers(cfg):
    """The tools this computer has, looked up each time: one that is installed later is picked up by itself."""
    return [r for r in READERS if cfg.get(r.id) is not False and r.found()]


def reader_path(reader):
    return CODEX_PATH if reader.id == "codex" else os.path.join(DATA_DIR, reader.id + ".json")


def forget_logs():
    """The next sync reads and sends every log of these tools again."""
    for r in READERS:
        if not r.by_row and (r.id == "codex" or os.path.exists(reader_path(r))):
            save_json(reader_path(r), {})


def _post_logs(cfg, reader, body):
    post(cfg, dict(body, tool=reader.id), reader.path)


def _push_account(cfg, reader, state, me, rules):
    """What the tool itself says of the account's limits and tokens per day: it also knows the work that ran in the cloud and left no log here."""
    now, acct, last = time.time(), me.get("account"), state.get("asked") or {}
    if not acct or (last.get("account") == acct and 0 <= now - float(last.get("at") or 0) < ctt_codex.ASK_EVERY):
        return
    known = last if last.get("account") == acct else {}
    news = reader.account_news(known, acct, now)
    if news is None:
        return
    state["asked"] = dict(known, account=acct, at=now)  # also after a failure: not again before ASK_EVERY
    limits, days, sent, checks = news
    if limits or days or checks:
        body = {"pc": cfg.get("pc_name"), "client_version": CLIENT_VERSION, "account": acct}
        if limits or days:
            body.update(me, rules_version=rules.version, messages=[], sessions=[], turns=[], chat_turns=[], limits=limits, account_days=days)
        if checks:
            body["limit_checks"] = checks
        _post_logs(cfg, reader, body)
        state["asked"].update(sent)
        ctt_reader.note_limits(state, acct, limits)


def push_logs(cfg, reader, force=False):
    """Sends what is new in one tool's logs (everything with force), each log under its own account and never mixed with another tool's.
    Returns the answers sent; never raises."""
    if cfg.get(reader.id) is False or is_paused() or not _configured(cfg) or not reader.found():
        return 0
    sent = 0
    try:
        with _Lock(0, LIVE_LOCK_STALE) as lock:
            if not lock.held:
                return 0
            state = load_json(reader_path(reader), {})
            share, rules = cfg.get("share_chats") is True, load_rules()
            made_by = [reader.version, rules.version, share]  # another reader, rules or chat setting changes what a log gives
            if force or state.get("endpoint") != cfg["endpoint"] or state.get("reader") != made_by:
                state = {"endpoint": cfg["endpoint"], "reader": made_by, "files": {}, "weeks": state.get("weeks") or {}}
            if time.time() < float(state.get("retry_at") or 0):
                return 0
            state.pop("retry_at", None)
            projects, me = state.setdefault("projects", {}), reader.signed_in()
            waiting = {}  # account -> (rows of one request, the logs they came from)

            def flush(acct):
                rows, logs = waiting.pop(acct)
                body = dict({"pc": cfg.get("pc_name"), "client_version": CLIENT_VERSION, "rules_version": rules.version, "account": acct}, **rows)
                if me.get("account") == acct:
                    body.update(me)
                if any(rows.values()):
                    try:
                        post_chunked(cfg, body, MAX_BODY_BYTES, lambda c, p: _post_logs(c, reader, p))
                    except Rejected as e:  # one refused log must not hold up the rest; it is tried again next time
                        log("%s: %s" % (reader.id, e))
                        return 0
                for path, got in logs:
                    ctt_reader.done(state, path, got)
                ctt_reader.note_limits(state, acct, rows["limits"])
                save_json(reader_path(reader), state)
                return len(rows["messages"])

            try:
                for path, acct, got in reader.collect(state, rules, project_resolver(projects), log, with_chat=share):
                    messages, limits = ctt_reader.unsent(state, path, got)
                    rows, logs = waiting.setdefault(acct, ({"messages": [], "sessions": [], "turns": [], "chat_turns": [], "limits": []}, []))
                    rows["messages"] += messages
                    rows["limits"] += limits
                    if messages:
                        rows["sessions"].append(got["session"])
                        rows["turns"] += got["turns"]
                        rows["chat_turns"] += got["chat"]
                    logs.append((path, got))
                    if len(rows["messages"]) >= BATCH_MESSAGES or len(json.dumps(rows["chat_turns"])) >= BATCH_CHAT_CHARS:
                        sent += flush(acct)
                for acct in list(waiting):
                    sent += flush(acct)
                try:
                    _push_account(cfg, reader, state, me, rules)
                except Rejected as e:
                    log("%s account: %s" % (reader.id, e))
            except RuntimeError as e:
                if "HTTP 404" not in str(e):
                    raise
                state["retry_at"] = time.time() + READER_RETRY
                log("%s: this server does not take its usage yet" % reader.id)
            save_json(reader_path(reader), state)
    except Exception as e:  # noqa: BLE001 - one tool must never hold up another
        log("%s upload failed: %s" % (reader.id, e))
    return sent


def push_all_logs(cfg, force=False):
    """{tool: answers sent} of every tool found here that push_logs() sends."""
    return {r.id: push_logs(cfg, r, force) for r in found_readers(cfg) if not r.by_row}


def reader_limits(reader, now):
    """{"five_hour": used %, "seven_day": used %} of the account a tool is signed in to, from its newest readings that still count."""
    acct = reader.signed_in().get("account")
    seen = (load_json(reader_path(reader), {}).get("now") or {}).get(acct) or {}
    out = {}
    for window, minutes in (("five_hour", 300), ("seven_day", 10080)):
        l = seen.get(str(minutes)) or {}
        if isinstance(l.get("resets_at"), (int, float)) and l["resets_at"] > now:
            out[window] = l["used_pct"]
    return out


# ------------------------------------------------------------------ limits, resets

USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
USAGE_EVERY = 600


def oauth_token(now):
    """Claude Code's sign-in token (macOS Keychain, else <claude dir>/.credentials.json); None when missing or expired.
    Never refreshed here: Claude Code owns the refresh, and a refresh by us would sign it out."""
    raw = None
    # a custom CLAUDE_CONFIG_DIR may hold another account whose Keychain item has another name: its file only, so the label matches
    if sys.platform == "darwin" and not os.environ.get("CTT_TESTING") and not os.environ.get("CLAUDE_CONFIG_DIR"):
        try:
            raw = subprocess.run(["security", "find-generic-password", "-s", "Claude Code-credentials", "-w"],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10).stdout
        except (OSError, subprocess.SubprocessError):
            raw = None
    if not raw:
        try:
            with open(os.path.join(claude_dir(), ".credentials.json"), "rb") as f:
                raw = f.read()
        except OSError:
            return None
    try:
        c = json.loads(raw)["claudeAiOauth"]
        exp = c.get("expiresAt")
    except (ValueError, KeyError, TypeError, AttributeError):
        return None
    if isinstance(exp, (int, float)) and exp / 1000 <= now:
        return None
    return c.get("accessToken") or None


def _fetch_usage(token):
    req = urllib.request.Request(USAGE_URL, headers={"Authorization": "Bearer " + token, "anthropic-beta": "oauth-2025-04-20",
                                                     "User-Agent": "claude-token-tracker/" + CLIENT_VERSION})
    with open_url(req, 15) as r:
        return json.loads(r.read().decode("utf-8"))


def usage_windows(body):
    """{five_hour|seven_day: {used_pct, resets_at}} from the endpoint; resets rounded to the minute like the status line's."""
    out = {}
    for name in ("five_hour", "seven_day"):
        w = body.get(name) if isinstance(body, dict) else None
        if not isinstance(w, dict) or type(w.get("utilization")) not in (int, float) or not math.isfinite(w["utilization"]):
            continue
        try:
            reset = datetime.datetime.fromisoformat(str(w.get("resets_at")).replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
        out[name] = {"used_pct": min(100.0, max(0.0, float(w["utilization"]))), "resets_at": int(round(reset / 60) * 60)}
    return out


def poll_usage(now, fetch=None):
    """Every USAGE_EVERY: read the limits from Anthropic, so PCs without a status line (desktop app, Tutti) still report them."""
    path = os.path.join(DATA_DIR, "usage-poll.json")
    last = load_json(path, {}).get("at")
    if isinstance(last, (int, float)) and 0 <= now - last < USAGE_EVERY:
        return 0
    save_json(path, {"at": now})
    account = account_hash()
    token = oauth_token(now)
    if not token:
        return 0
    try:
        fresh = usage_windows((fetch or _fetch_usage)(token))
    except (OSError, ValueError) as e:
        log("usage poll failed: %s" % e)
        return 0
    if not fresh or account != account_hash():
        return 0
    snap = merge_snapshot(load_json(LIMITS_PATH, {}), fresh, now, load_config().get("pc_name"), account)
    save_json(LIMITS_PATH, snap)
    return len(fresh)


def _new_limit_rows():
    """(rows, signature) of the current reading; no rows when it was already uploaded or one went out a moment ago."""
    try:
        poll_usage(time.time())
    except Exception as e:  # noqa: BLE001 - the poll never blocks uploading what the status line saved
        log("usage poll error: %s" % e)
    snap = limits_for(load_json(LIMITS_PATH, {}), account_hash())
    windows = {k: v for k, v in (snap.get("windows") or {}).items() if k in ("five_hour", "seven_day") and isinstance(v, dict)}
    if not windows or windows_sig(windows) == snap.get("uploaded_sig"):
        return [], None
    if time.time() - float(snap.get("limits_pushed_at") or 0) < LIMITS_EVERY:
        return [], None
    return [{"window": k, "used_pct": v.get("used_pct"), "resets_at": v.get("resets_at"),
             "captured_at": v.get("captured_at", snap.get("captured_at"))} for k, v in sorted(windows.items())], windows_sig(windows)


def _load_queue():
    q = load_json(LIMITS_QUEUE_PATH, [])
    return q if isinstance(q, list) else []


def queue_limits(cfg, rows=None):
    """Keeps a reading the server could not take, with the account it belongs to: limits.json only holds the latest one."""
    rows = _new_limit_rows()[0] if rows is None else rows
    if not rows:
        return 0
    who = {k: v for k, v in base_payload(cfg).items() if k.startswith("account")}
    queue = _load_queue()
    same = lambda r: [r["window"], r["used_pct"], r["resets_at"]]  # noqa: E731
    last = {(q["who"].get("account"), q["row"]["window"]): same(q["row"]) for q in queue}
    new = [{"who": who, "row": r} for r in rows if last.get((who.get("account"), r["window"])) != same(r)]
    if new:
        save_json(LIMITS_QUEUE_PATH, (queue + new)[-LIMITS_QUEUE_MAX:])
    return len(new)


def send_queued_limits(cfg):
    queue, sent = _load_queue(), 0
    while queue:
        who, chunk = queue[0]["who"], []
        while queue and queue[0]["who"] == who and len(chunk) < LIST_CAPS["limits"]:
            chunk.append(queue.pop(0)["row"])
        payload = {k: v for k, v in base_payload(cfg, load_rules().version).items() if not k.startswith("account")}
        try:
            post(cfg, dict(payload, limits=chunk, **who))
            sent += len(chunk)
        except Rejected as e:
            log("queued limits dropped: %s" % e)
        save_json(LIMITS_QUEUE_PATH, queue)
    return sent


def push_limit_checks(cfg):
    """No history or offline queue entry. Until a successful post the latest check remains in limits.json."""
    account = account_hash()
    snap = limits_for(load_json(LIMITS_PATH, {}), account)
    checks = limit_checks(snap, time.time())
    if not checks or snap.get("pc") != cfg.get("pc_name"):
        return 0
    post(cfg, {"pc": cfg.get("pc_name"), "client_version": CLIENT_VERSION, "account": account, "limit_checks": checks})
    current = load_json(LIMITS_PATH, {})
    if current.get("account") == account and current.get("uploaded_sig") == snap.get("uploaded_sig"):
        current["checks_pushed_at"] = max(current.get("checks_pushed_at") or 0, *(c["captured_at"] for c in checks))
        save_json(LIMITS_PATH, current)
    return len(checks)


def push_limits(cfg):
    queued = send_queued_limits(cfg)  # oldest first; still offline: raises before the current reading is lost, see run_live
    rows, signature = _new_limit_rows()
    if not rows:
        return queued + push_limit_checks(cfg)
    try:
        payload = dict(base_payload(cfg, load_rules().version), limits=rows)
        post(cfg, payload)
    except RuntimeError:
        queue_limits(cfg, rows)
        raise
    snap = load_json(LIMITS_PATH, {})
    if snap.get("account") != payload.get("account"):  # switched during the request
        return queued + len(rows)
    snap["uploaded_sig"] = signature
    snap["uploaded_pct"] = {r["window"]: r["used_pct"] for r in rows}
    snap["limits_pushed_at"] = time.time()
    save_json(LIMITS_PATH, snap)
    return queued + len(rows)


def keep_limits(cfg):
    """After a failed upload: queue the current reading, never raising."""
    try:
        queue_limits(cfg)
    except Exception as e:  # noqa: BLE001
        log("limits not queued: %s" % e)


def limit_reset_call(cfg, method, body):
    """POST (mark a reset) or PUT (set the bank) to /api/limit-reset. Returns (status, parsed JSON); 0 when unreachable."""
    req = urllib.request.Request(_url(cfg, "/api/limit-reset"), data=_dump(body), headers=_headers(cfg), method=method)
    try:
        with open_url(req, CALL_TIMEOUT) as resp:
            return resp.status, _json_or_empty(resp.read())
    except urllib.error.HTTPError as e:
        return e.code, _json_or_empty(e.read() if hasattr(e, "read") else b"")
    except (urllib.error.URLError, OSError):
        return 0, {}


def _json_or_empty(raw):
    try:
        v = json.loads(raw.decode("utf-8"))
        return v if isinstance(v, dict) else {}
    except ValueError:
        return {}


def parse_at(text):
    """An ISO time as UTC 'YYYY-MM-DDTHH:MM:SSZ'; no zone means this PC's local time. None when it is not a time."""
    try:
        t = datetime.datetime.fromisoformat(re.sub(r"Z$", "+00:00", text.strip()))
    except (ValueError, AttributeError):
        return None
    if t.tzinfo is None:
        t = t.astimezone()
    return t.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def run_reset_command(method, extra):
    """Shared by mark-reset and bank. Returns (exit code, message)."""
    cfg = load_config()
    if not (cfg.get("endpoint") and cfg.get("key")):
        return 1, "Not configured: run configure with --endpoint and --key first."
    body = base_payload(cfg, load_rules().version)
    if "account" not in body:
        return 1, "Sign in to Claude first; the reset belongs to an account"
    body.update(extra)
    status, out = limit_reset_call(cfg, method, body)
    if status != 200:
        return 1, "The dashboard refused it: HTTP %s %s" % (status or "no answer", out.get("error", ""))
    if method == "PUT":
        return 0, "Resets in the bank: %s" % out.get("available")
    change = out.get("change")
    note = {"kept": "Not added: a reset within 10 minutes of that time is already recorded",
            "merged": "Reset marked (merged with the reset already detected near that time)"}.get(change, "Reset marked")
    return 0, "%s. Resets in the bank: %s" % (note, out.get("available"))


# ------------------------------------------------------------------ update

def run_update(check_only=False):
    """Returns (ok, message). Installs the newest plugin when the server's hash differs from the installed one."""
    cfg = load_config()
    if not (cfg.get("endpoint") and cfg.get("key")):
        return False, "not configured"
    if cfg.get("auto_update") is False and not check_only:
        return True, "auto-update is off (auto_update=false in config.json)"
    try:
        info = json.loads(http_get(cfg, "/api/plugin-version").decode("utf-8"))
        remote = info.get("hash")
        if not remote:
            return False, "server sent no plugin hash"
        if load_update_state().get("installed_hash") == remote:
            if not check_only:
                note_update_check()
            return True, "up to date (version %s)" % info.get("version")
        if check_only:
            return True, "update available: %s -> %s" % (read_plugin_version(), info.get("version"))
        script = http_get(cfg, "/api/installer")
        if b"def main" not in script:
            return False, "installer download looks wrong; not running it"
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(INSTALL_PATH, "wb") as f:
            f.write(script)
        now = load_config()
        if (now.get("endpoint"), now.get("key")) != (cfg["endpoint"], cfg["key"]):  # the installer would write the old ones back
            return False, "not installed: this PC moved to another server or was uninstalled during the download"
        env = {k: v for k, v in os.environ.items() if k != "CTT_ENDPOINT"}
        env["CTT_KEY"] = cfg["key"]
        r = subprocess.run([sys.executable, INSTALL_PATH, "--endpoint", cfg["endpoint"], "--no-backfill", "--tray-background"],
                           env=env, cwd=DATA_DIR, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, timeout=INSTALL_TIMEOUT, creationflags=NO_WINDOW)
        out = (r.stdout or b"").decode("utf-8", "replace").replace(cfg["key"], "***")
        if r.returncode != 0:
            return False, "installer exited %s: %s" % (r.returncode, out.strip()[-500:])
        note_update_check(installed_hash=remote)
        return True, "updated to %s (takes effect in the next session)" % info.get("version")
    except Exception as e:  # noqa: BLE001 - an update must never crash a session
        return False, "update failed: %s: %s" % (type(e).__name__, str(e)[:300].replace(cfg.get("key") or "\0", "***"))


# ------------------------------------------------------------------ processes and hooks

def spawn_detached(args, script=None):
    if os.environ.get("CTT_TESTING") == "1":
        raise RuntimeError("real spawn in tests: %s" % args)
    cmd = [sys.executable, script or os.path.abspath(__file__)] + list(args)
    kw = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "close_fds": True}
    if os.name == "nt":
        flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        try:
            subprocess.Popen(cmd, creationflags=flags | 0x01000000, **kw)  # + CREATE_BREAKAWAY_FROM_JOB
        except OSError:
            subprocess.Popen(cmd, creationflags=flags, **kw)
    else:
        subprocess.Popen(cmd, start_new_session=True, **kw)


def _configured(cfg):
    return bool(cfg.get("endpoint") and cfg.get("key"))


def start_power_collector(cfg):
    if is_paused() or not _configured(cfg) or not power.loop_lock_free(DATA_DIR):
        return
    spawn_detached(["power", "--loop", "--quiet"])


def run_hook(event):
    try:
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")  # Python before 3.15 reads it in the code page on Windows
    except (AttributeError, ValueError):
        pass
    try:
        data = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        data = {}
    data = data if isinstance(data, dict) else {}
    tp = data.get("transcript_path") if isinstance(data.get("transcript_path"), str) else None
    paused = is_paused()
    if paused and event != "session-start":
        return 0
    cfg = load_config()
    if event == "session-end":
        if tp:
            spawn_detached(["sync", "--session", tp, "--quiet"])
    elif event == "stop":
        if tp and _configured(cfg) and claim_live(time.time()):
            spawn_detached(["live", "--session", tp, "--quiet"])
    elif event == "session-start":
        now = time.time()
        if not paused and now - float(load_state().get("last_catchup") or 0) >= CATCHUP_EVERY:
            spawn_detached(["sync", "--all", "--catchup", "--quiet"])
        last = load_update_state().get("last_update_check")
        if cfg.get("auto_update") is not False and (not isinstance(last, (int, float)) or now - last >= UPDATE_EVERY):
            spawn_detached(["update", "--quiet"])
        try:
            start_power_collector(cfg)
        except Exception as e:  # noqa: BLE001 - never fail the hook
            log("power collector not started: %s" % e)
    return 0


def run_live(session, all_files=False, quiet=False):
    cfg = load_config()
    if not _configured(cfg):
        return 1
    if is_paused():
        return 0
    try:
        result = sync(all_transcripts() if all_files else session_transcripts(session or ""), wait=0, stale=LIVE_LOCK_STALE)
        if not result.get("skipped"):
            result["limits_sent"] = push_limits(load_config())
    except Exception as e:  # noqa: BLE001
        log("live upload failed: %s" % e)
        keep_limits(cfg)
        result = None
    if result is None or not result.get("skipped"):
        for tool, n in push_all_logs(load_config()).items():
            if n:
                log("%s: %d rows sent" % (tool, n))
    if result is None:
        return 1
    if result.get("messages_sent") or result.get("limits_sent") or result.get("skipped"):
        log("live: %s" % json.dumps(result))
    return 0


# ------------------------------------------------------------------ power

def power_sender(cfg):
    """send(rows) for the power collector; raises so the buckets stay queued, power.Rejected to drop a bad chunk."""
    def send(rows):
        if is_paused():
            raise RuntimeError("tracking is paused")
        now_cfg = load_config()
        if not _configured(now_cfg):
            raise RuntimeError("no endpoint or key in the config")
        body = {"pc": now_cfg.get("pc_name"), "client_version": CLIENT_VERSION, "buckets": rows}
        try:
            post(now_cfg, body, "/api/ingest/power")
        except Rejected as e:
            raise power.Rejected(str(e))
    return send


def _new_version_script():
    new = read_marketplace_version()
    if not new:
        return None
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    path = os.path.join(os.path.dirname(root), str(new), "scripts", "tracker.py")
    return path if os.path.exists(path) else None


def _code_changed_probe():
    """A callable for the power loop: true once a newer plugin is installed and this process should hand over."""
    me = os.path.abspath(__file__)
    files = [me, os.path.join(os.path.dirname(me), "power.py")]
    start_version = read_plugin_version()
    last_hash = load_update_state().get("installed_hash")
    seen = {"stamps": None, "pending": None}

    def stamps():
        out = []
        for p in files:
            try:
                st = os.stat(p)
            except OSError:
                return None
            out.append((st.st_mtime_ns, st.st_size))
        return out

    seen["stamps"] = stamps()

    def changed():
        h = load_update_state().get("installed_hash")
        if h != last_hash and h is not None and _new_version_script():
            return True
        if read_plugin_version() != start_version:
            return True
        now = stamps()
        if now is None:
            return False
        if now == seen["stamps"]:
            seen["pending"] = None
            return False
        if seen["pending"] == now:
            return True
        seen["pending"] = now
        return False
    return changed


def _respawn_power_loop():
    script = _new_version_script()
    try:
        if script is None and not os.path.exists(os.path.abspath(__file__)):
            log("power collector not restarted: no script to start it from")
            return
        spawn_detached(["power", "--loop", "--quiet"], script=script)
    except Exception as e:  # noqa: BLE001
        log("power collector not restarted: %s" % e)


def _retry_uploads():
    """For the headless power loop: without the tray nothing else would retry while Claude Code is idle."""
    due = {"at": time.time() + RETRY_EVERY}

    def each_round(now):
        if now >= due["at"]:
            due["at"] = now + RETRY_EVERY
            try:
                spawn_detached(["live", "--all", "--quiet"])
            except Exception as e:  # noqa: BLE001
                log("retry not started: %s" % e)
    return each_round


def run_power(args):
    cfg = load_config()
    send = power_sender(cfg)
    if args.once:
        buckets = os.path.join(DATA_DIR, "power-buckets.json")
        sampler = power.Sampler(power.load_power_config(DATA_DIR))
        power.run_once(sampler, buckets)  # primes the counters; the second sample has something to compare
        time.sleep(5)
        n = power.run_once(sampler, buckets, send, lock_wait=power.ONCE_LOCK_WAIT_S)
        log("power --once: %d rows" % n)
        return 0
    if not _configured(cfg):
        return 1
    if is_paused():
        return 0
    why = power.run_loop(DATA_DIR, send, log=log, code_changed=_code_changed_probe(),
                         paused=lambda: is_paused() or not _configured(load_config()), require_lock=True, each_round=_retry_uploads())
    if why == "code_changed":
        _respawn_power_loop()
    return 0


# ------------------------------------------------------------------ tray

def _save_tray_keys(new):
    """Only the tray's own keys: this PC can have moved or been uninstalled in the minutes that pip took."""
    cfg = load_config()
    for key in ("tray_error", "tray_autostart", "tray_setup"):
        cfg.pop(key, None)
        if key in new:
            cfg[key] = new[key]
    save_json(CONFIG_PATH, cfg)


def _forget_key():
    """An install.py downloaded before 1.19 leaves the key at an uninstall, and a collector that still runs would upload with it."""
    cfg = load_json(CONFIG_PATH, {})
    if cfg.pop("key", None):
        save_json(CONFIG_PATH, cfg)
        print("Key removed from %s." % CONFIG_PATH)


def run_tray_setup(args):
    def stop_tray():
        ctt_autostart.send_command("quit")
        time.sleep(1.5)
    if args.uninstall:  # only install.py --uninstall asks for this
        _forget_key()
        ctt_autostart.uninstall_tray(stop_tray)
        print("Tray removed (shortcuts, LaunchAgent, app bundle, venv).")
        return 0
    cfg = load_config()
    if args.no_tray:
        cfg["tray"] = False
        save_json(CONFIG_PATH, cfg)
        if ctt_autostart.venv_ready():  # it was set up before
            ctt_autostart.uninstall_tray(stop_tray)
        print("Tray icon off (--no-tray).")
        return 0
    if args.enable:
        cfg.pop("tray", None)
        save_json(CONFIG_PATH, cfg)
    if cfg.get("tray") is False:
        print("Tray icon is off (--no-tray). Turn it on with: tracker.py tray-setup --enable")
        return 0
    if not ctt_autostart.needs_first_setup(cfg) and not (args.finish or args.enable):
        if ctt_autostart.venv_ready():
            ctt_autostart.refresh_entries()
        return 0
    if args.background and not args.finish:
        spawn_detached(["tray-setup", "--finish", "--quiet"])
        return 0
    ok, line = ctt_autostart.finish_setup(cfg, _save_tray_keys, ctt_autostart.start_tray)
    log("tray-setup: %s" % line)
    print(line)
    return 0


# ------------------------------------------------------------------ CLI

def _when(t):
    return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(t)) if isinstance(t, (int, float)) and t else None


def run_status():
    cfg = load_config()
    state = load_state()
    upd = load_update_state()
    acct = account_hash()
    snap = load_json(LIMITS_PATH, {})
    limits = limits_for(snap, acct)
    last = upd.get("last_update_check")
    try:
        running = ctt_autostart.tray_running()
    except Exception:  # noqa: BLE001
        running = False
    print(json.dumps({
        "config": CONFIG_PATH, "endpoint": cfg.get("endpoint"), "pc_name": cfg.get("pc_name"),
        "key_set": bool(cfg.get("key")), "version": CLIENT_VERSION, "auto_update": cfg.get("auto_update") is not False,
        "last_update_check": _when(last),
        "files_tracked": len(state["files"]), "last_catchup": _when(state.get("last_catchup")), "python": sys.version.split()[0],
        "transcripts": os.path.join(claude_dir(), "projects"), "limits": limits.get("windows") or None,
        "account": acct[:8] if acct else None,
        "account_changed": bool(snap.get("account") and snap.get("account") != acct),
        "share_chats": cfg.get("share_chats") is True, "tracking_paused": is_paused(),
        "tools": [r.name for r in found_readers(cfg)], "codex_logs_waiting": load_json(CODEX_PATH, {}).get("waiting", 0),
        "tray": cfg.get("tray") is not False, "tray_running": running, "tray_error": cfg.get("tray_error"),
    }, indent=2))
    return 0


def forget_uploads():
    """Another server has none of what was sent to the old one: the next sync sends this PC's whole history again."""
    state = load_json(STATE_PATH, {})
    save_json(STATE_PATH, {k: v for k, v in state.items() if k in ("projects", "installed_hash", "last_update_check")})
    snap = load_json(LIMITS_PATH, {})
    if snap.pop("uploaded_sig", None):
        save_json(LIMITS_PATH, snap)
    forget_logs()


def _moves(cfg, args):
    """True when the options name another server than the saved one."""
    old = str(cfg.get("endpoint") or "").rstrip("/")
    return bool(old and args.endpoint) and old != args.endpoint.rstrip("/")


def _move(cfg, args):
    """Another server gets this PC's whole history, but not what was chosen for the old one."""
    forget_uploads()
    name = cfg.get("pc_name") or socket.gethostname()
    names = cfg["pc_names"] = {**(cfg.get("pc_names") or {}), str(cfg["endpoint"]).rstrip("/"): name}
    cfg["pc_name"] = names.get(args.endpoint.rstrip("/"), name)  # back under another name, the history would count twice there
    if cfg.pop("share_chats", None) is True and not args.share_chats:  # it can be someone else's dashboard
        print("Upload chats is now off, as this is another dashboard. To turn it on, type /share-chats in Claude Code.")
    if cfg.pop("auto_update", None) is False and not args.auto_update:  # off for a dashboard that updates the plugin itself
        print("Automatic updates are now on. Turn them off with: tracker.py configure --auto-update off")


def run_configure(args):
    if args.endpoint and not args.key:
        args.key = os.environ.get("CTT_KEY")  # from install.py: other users of this computer can read a command line
    if bool(args.endpoint) != bool(args.key):
        sys.exit("--endpoint and --key go together")
    if not any((args.endpoint, args.pc, args.share_chats, args.auto_update, args.statusline, args.codex)):
        sys.exit("configure needs --endpoint and --key, or an option to change")
    if not _moves(load_json(CONFIG_PATH, {}), args):  # an update keeps the server and never waits here
        return _save_options(args)
    if os.path.exists(LOCK_PATH):
        print("Waiting for a running upload to end (2 minutes at most)...", flush=True)
    with _Lock(SWITCH_WAIT, LOCK_STALE) as lock:  # a running upload would write back what forget_uploads removes
        if not lock.held:
            sys.exit("This PC keeps its current server: an upload to it is still running, or was cut off in the last 30 minutes. "
                     "Try again later.")
        return _save_options(args)


def _save_options(args):
    cfg = load_json(CONFIG_PATH, {})
    if _moves(cfg, args):
        _move(cfg, args)
    elif args.endpoint and not cfg.get("endpoint") and os.path.exists(STATE_PATH):
        forget_uploads()  # config.json is gone: what was sent can have gone to another server, and a second time counts once
    if args.endpoint:
        cfg["endpoint"], cfg["key"] = args.endpoint.rstrip("/"), args.key
    if args.pc:
        cfg["pc_name"] = args.pc
    for field, value in (("share_chats", args.share_chats), ("auto_update", args.auto_update), ("statusline", args.statusline), ("codex", args.codex)):
        if value:
            cfg[field] = value == "on"
    save_json(CONFIG_PATH, cfg)
    print("Saved %s (pc_name=%s, share_chats=%s)" % (CONFIG_PATH, cfg.get("pc_name") or socket.gethostname(),
                                                    cfg.get("share_chats") is True))
    return 0


def _check_server(endpoint, key):
    """Who the key belongs to on that server. Raises ValueError with the reason when this PC should not move there."""
    parts = urllib.parse.urlsplit(endpoint)
    loopback = parts.hostname in ("127.0.0.1", "localhost", "::1")
    if parts.scheme != "https" and not (parts.scheme == "http" and loopback):
        raise ValueError("the address must start with https:// (http:// only for this PC itself)")
    target = {"endpoint": endpoint, "key": key}
    try:
        who = json.loads(http_get(target, "/api/whoami").decode("utf-8"))
        plugin = json.loads(http_get(target, "/api/plugin-version").decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise ValueError("it does not accept this key" if e.code == 401 else "it answered HTTP %s" % e.code)
    except (urllib.error.URLError, OSError) as e:
        raise ValueError("it cannot be reached (%s)" % str(getattr(e, "reason", e))[:120])
    except ValueError:
        who = plugin = None
    if not (isinstance(who, dict) and who.get("person") and isinstance(plugin, dict) and plugin.get("hash")):
        raise ValueError("it is not a token tracker")
    return who


def run_switch(args):
    """Moves this PC's uploads to another server, only once that server accepts the key. Otherwise nothing changes."""
    cfg = load_json(CONFIG_PATH, {})
    if args.back:
        prev = cfg.get("previous_server") or {}
        endpoint, key = prev.get("endpoint"), prev.get("key")
        if not (endpoint and key):
            print("No earlier server is saved.", file=sys.stderr)
            return 1
    else:
        endpoint, key = (args.endpoint or "").rstrip("/"), args.key or cfg.get("key")
        if not (endpoint and key):
            print("switch needs --endpoint URL (and --key KEY when this PC has none)", file=sys.stderr)
            return 2
    now = cfg.get("endpoint")
    try:
        who = _check_server(endpoint, key)
    except ValueError as e:
        print("Not switched, still on %s: %s" % (now or "no server", e), file=sys.stderr)
        return 1
    with _Lock(120, LOCK_STALE) as lock:  # never in the middle of an upload
        if not lock.held:
            print("Not switched, still on %s: an upload is running, try again" % now, file=sys.stderr)
            return 1
        cfg = load_json(CONFIG_PATH, {})
        if (cfg.get("endpoint"), cfg.get("key")) != (endpoint, key):
            if _configured(cfg):
                cfg["previous_server"] = {"endpoint": cfg["endpoint"], "key": cfg["key"]}
            cfg["endpoint"], cfg["key"] = endpoint, key
        if args.resend:  # forget what the old server has, so the next sync sends all history
            state = load_state()
            state.update(files={}, router_log={}, router_decisions={}, last_catchup=0)
            state.pop("router_outcomes_backfilled", None)
            save_state(state)
            forget_logs()
        limits = load_json(LIMITS_PATH, {})
        if limits.pop("uploaded_sig", None) is not None:  # the new server has not seen the latest reading
            save_json(LIMITS_PATH, limits)
        save_json(CONFIG_PATH, cfg)
        if os.name != "nt":
            os.chmod(CONFIG_PATH, 0o600)
    log("switched from %s to %s" % (now, endpoint))
    print("Uploads now go to %s as %s.%s" % (endpoint, who.get("name") or who["person"], " All history will be sent again." if args.resend else ""))
    return 0


def build_parser():
    ap = argparse.ArgumentParser(prog="tracker.py", description="claude-token-tracker uploader")
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("hook").add_argument("event", choices=["session-end", "session-start", "stop"])
    s = sub.add_parser("sync")
    s.add_argument("--all", action="store_true")
    s.add_argument("--session")
    s.add_argument("--force", action="store_true")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--catchup", action="store_true")
    s.add_argument("--quiet", action="store_true")
    sub.add_parser("reclassify").add_argument("--quiet", action="store_true")
    lv = sub.add_parser("live")
    lv.add_argument("--session")
    lv.add_argument("--all", action="store_true")
    lv.add_argument("--quiet", action="store_true")
    sub.add_parser("push-limits").add_argument("--session")
    u = sub.add_parser("update")
    u.add_argument("--check", action="store_true")
    u.add_argument("--quiet", action="store_true")
    sub.add_parser("mark-reset").add_argument("--at")
    sub.add_parser("bank").add_argument("n", type=int, choices=range(10), metavar="N")
    sub.add_parser("status")
    t = sub.add_parser("tray-setup")
    for flag in ("--finish", "--background", "--no-tray", "--enable", "--uninstall", "--quiet"):
        t.add_argument(flag, action="store_true")
    p = sub.add_parser("power")
    for flag in ("--loop", "--once", "--quiet"):
        p.add_argument(flag, action="store_true")
    c = sub.add_parser("configure")
    c.add_argument("--endpoint")
    c.add_argument("--key")
    c.add_argument("--pc")
    c.add_argument("--share-chats", choices=["on", "off"])
    c.add_argument("--auto-update", choices=["on", "off"])
    c.add_argument("--codex", choices=["on", "off"])
    w = sub.add_parser("switch")
    w.add_argument("--endpoint")
    w.add_argument("--key")
    w.add_argument("--resend", action="store_true")
    w.add_argument("--back", action="store_true")
    c.add_argument("--statusline", choices=["on", "off"])  # read by install.py, also when an update runs it
    return ap


def run_sync_command(args):
    started = time.time()
    try:
        if args.session:
            paths = session_transcripts(args.session)
        else:
            paths = all_transcripts()
        totals = sync(paths, force=args.force, dry_run=args.dry_run, stamp_catchup=bool(args.all))
    except Exception as e:  # noqa: BLE001
        log("sync failed: %s" % e)
        if not args.dry_run:
            keep_limits(load_config())
            push_all_logs(load_config(), force=args.force)
        if not args.quiet:
            print("sync failed: %s" % e, file=sys.stderr)
        return 1
    if not args.dry_run and not totals.get("skipped"):
        try:
            totals["limits_sent"] = push_limits(load_config())
        except Exception as e:  # noqa: BLE001
            log("limits upload failed: %s" % e)
        totals["logs_sent"] = push_all_logs(load_config(), force=args.force)
    totals["seconds"] = round(time.time() - started, 1)
    log("sync %s: %s" % ("all" if args.all else args.session, json.dumps(totals)))
    return 0


def main(argv=None):
    global _verbose
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    ap = build_parser()
    args = ap.parse_args(argv)
    _verbose = not getattr(args, "quiet", False)
    cmd = args.cmd
    if cmd is None:
        ap.print_help()
        return 0
    if cmd == "hook":
        return run_hook(args.event)
    if cmd == "reclassify":
        args.cmd, args.all, args.session, args.force, args.dry_run, args.catchup = "sync", True, None, True, False, False
        cmd = "sync"
    if cmd == "sync":
        return run_sync_command(args)
    if cmd == "live":
        return run_live(args.session, args.all, args.quiet)
    if cmd == "push-limits":
        cfg = load_config()
        if not _configured(cfg):
            return 1
        try:
            if args.session:
                sync(session_transcripts(args.session))
            result = {"limits_sent": push_limits(load_config())}
        except Exception as e:  # noqa: BLE001
            log("push-limits failed: %s" % e)
            return 1
        log("push-limits: %s" % json.dumps(result))
        return 0
    if cmd == "update":
        ok, msg = run_update(check_only=args.check)
        log("update%s: %s" % (" --check" if args.check else "", msg))
        if not ok and not args.check:
            try:
                note_update_check()
            except OSError:
                pass
        if not ok and not args.quiet:
            print(msg, file=sys.stderr)
        return 0 if ok or args.quiet else 1
    if cmd in ("mark-reset", "bank"):
        extra, method = {}, "PUT"
        if cmd == "bank":
            extra["available"] = args.n
        else:
            method = "POST"
            if args.at:
                at = parse_at(args.at)
                if not at:
                    print("--at must be an ISO time, like 2026-11-14T09:30:00Z", file=sys.stderr)
                    return 2
                extra["at"] = at
        code, msg = run_reset_command(method, extra)
        print(msg, file=sys.stdout if code == 0 else sys.stderr)
        return code
    if cmd == "status":
        return run_status()
    if cmd == "tray-setup":
        return run_tray_setup(args)
    if cmd == "power":
        return run_power(args)
    if cmd == "configure":
        return run_configure(args)
    if cmd == "switch":
        return run_switch(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
