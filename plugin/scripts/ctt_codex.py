"""Reads Codex's own logs (~/.codex/sessions/**/rollout-*.jsonl, older ones zstd-compressed, archived ones too).

Each log becomes the rows a Claude transcript becomes (messages, turns, a session, limit readings), under the ChatGPT account the
log itself names. Only numbers, categories and ids leave this module, plus capped chat text when chat sharing is on: never
commands, file paths, tool output or reasoning. Of auth.json only the account's salted hash, email, name and plan are used.
Imported Claude chats carry no usage and give no rows.

Work that ran in the ChatGPT cloud leaves no log here, so Codex itself is also asked for the account's limits and its tokens per day
(`codex app-server`, which uses its own sign-in: this module never reads or sends a token).
"""
import base64
import glob
import hashlib
import io
import json
import math
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time

import ctt_parser as cp
import ctt_reader
from ctt_categories import tool_key

try:
    from compression import zstd as _zstd  # Python 3.14+ (the tray's own Python)
except ImportError:
    try:
        from backports import zstd as _zstd  # installed into the tray's venv for an older Python
    except ImportError:
        _zstd = None

READER = 2  # raise it to have every log read and sent again
ASK_EVERY = 300  # seconds between two questions to Codex
CHECK_EVERY = 300  # repeat checks more often than history samples
RESEND_AFTER = 1800  # preserve the existing nonzero history samples, including on older dashboards
SAME_WINDOW_S = ctt_reader.SAME_WINDOW_S
_AUTH_CLAIM = "https://api.openai.com/auth"
_SHELLS = {"shell", "shell_command", "exec_command", "local_shell"}
_CALLS = {"spawn_agent": "Agent", "wait_agent": "Agent", "close_agent": "Agent", "resume_agent": "Agent", "list_agents": "ListAgents",
          "send_message": "SendMessage", "send_input": "SendMessage", "followup_task": "SendMessage", "interrupt_agent": "Agent",
          "request_user_input": "AskUserQuestion", "request_user_input_async": "AskUserQuestion", "update_plan": "TodoWrite"}
_FALLBACK = {"apply_patch": "Edit", "view_image": "Read", "web_search": "WebSearch"}  # older logs name these only as calls
_AUTOMATIC = {"goal", "resume", "heartbeat", "automation"}  # a turn nobody typed


def codex_dir():
    return os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")


def log_files(root=None):
    base = glob.escape(root or codex_dir())
    out = []
    for folder in ("sessions", "archived_sessions"):
        for ext in ("jsonl", "jsonl.zst"):
            out += glob.glob(os.path.join(base, folder, "**", "rollout-*." + ext), recursive=True)
    return sorted(out)


def account_hash(account_id):
    return Codex().account_hash(account_id)


def signed_in(root=None):
    """{account, account_email, account_name, account_plan} of the ChatGPT sign-in, or {} (an API key has no such account)."""
    try:
        with open(os.path.join(root or codex_dir(), "auth.json"), encoding="utf-8") as f:
            tokens = json.load(f)["tokens"]
        acct = tokens["account_id"]
    except (OSError, ValueError, KeyError, TypeError):
        return {}
    if not isinstance(acct, str) or not acct:
        return {}
    out = {"account": account_hash(acct)}
    try:
        body = tokens["id_token"].split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        auth = claims.get(_AUTH_CLAIM) if isinstance(claims.get(_AUTH_CLAIM), dict) else {}
        for key, v in (("account_email", claims.get("email")), ("account_name", claims.get("name")), ("account_plan", auth.get("chatgpt_plan_type"))):
            if isinstance(v, str) and v:
                out[key] = v
    except (KeyError, IndexError, ValueError, TypeError, AttributeError):
        pass
    return out


def find_codex():
    """The Codex program on this computer as a command list, or None. Never in a test run."""
    if os.environ.get("CTT_TESTING"):
        return None
    home, local = os.path.expanduser("~"), os.environ.get("LOCALAPPDATA") or ""
    places = [shutil.which("codex")]
    if os.name == "nt":
        places.append(os.path.join(local, "Programs", "OpenAI", "Codex", "bin", "codex.exe"))
    else:
        places += ["/opt/homebrew/bin/codex", "/usr/local/bin/codex", os.path.join(home, ".local", "bin", "codex")]
    if sys.platform == "darwin":
        for apps in ("/Applications", os.path.join(home, "Applications")):
            places += [os.path.join(apps, "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
                       os.path.join(apps, "Codex.app/Contents/Resources/codex")]
    return next(([p] for p in places if p and os.path.isfile(p)), None)


def ask_codex(command, timeout=20):
    """{"account/rateLimits/read": result, "account/usage/read": result} as far as Codex answered in time; {} on any failure."""
    asks = {1: "account/rateLimits/read", 2: "account/usage/read"}
    try:
        p = subprocess.Popen(command + ["app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except OSError:
        return {}
    lines, out, end = queue.Queue(), {}, time.time() + timeout

    def read():
        try:
            with p.stdout:
                for raw in p.stdout:
                    lines.put(raw)
        except (OSError, ValueError):
            pass
        lines.put(None)

    def say(o):
        p.stdin.write((json.dumps(o) + "\n").encode("utf-8"))
        p.stdin.flush()

    threading.Thread(target=read, daemon=True).start()
    try:
        say({"id": 0, "method": "initialize", "params": {"clientInfo": {"name": "agent_token_tracker", "title": "Agent Token Tracker", "version": "1"},
                                                         "capabilities": {"experimentalApi": True}}})
        while asks:
            raw = lines.get(timeout=max(0.01, end - time.time()))
            if raw is None:
                break
            try:
                m = _obj(json.loads(raw.decode("utf-8", "replace")))
            except ValueError:
                continue
            if m.get("id") == 0:
                say({"method": "initialized"})
                for i, method in asks.items():
                    say({"id": i, "method": method})
            elif m.get("id") in asks and "method" not in m:
                out[asks.pop(m["id"])] = _obj(m.get("result"))
    except (OSError, ValueError, queue.Empty):
        pass
    try:
        p.stdin.close()  # the end of its input ends the server
    except OSError:
        pass
    try:
        p.wait(5)
    except subprocess.TimeoutExpired:
        p.kill()
        p.wait()
    return out


def account_reading(answers, account, now):
    """(limit rows, {day: tokens}) of what Codex answered, only when it speaks for `account`."""
    r = _obj(answers.get("account/rateLimits/read"))
    if not isinstance(r.get("accountId"), str) or account_hash(r["accountId"]) != account:
        return [], {}
    limits, days = [], {}
    for name in ("primary", "secondary"):
        w = _obj(_obj(r.get("rateLimits")).get(name))
        pct = w.get("usedPercent")
        if type(pct) in (int, float) and math.isfinite(pct) and _num(w.get("windowDurationMins")) and _num(w.get("resetsAt")):
            limits.append({"window_minutes": int(w["windowDurationMins"]), "used_pct": float(pct), "resets_at": int(w["resetsAt"]), "captured_at": int(now)})
    buckets = _obj(answers.get("account/usage/read")).get("dailyUsageBuckets")
    for b in buckets if isinstance(buckets, list) else []:
        b = _obj(b)
        if re.match(r"^\d{4}-\d\d-\d\d$", str(b.get("startDate"))) and _num(b.get("tokens")):
            days[b["startDate"]] = _num(b["tokens"])
    return limits, days


def news(sent, limits, days):
    """What the server does not have yet, and the memory to keep once it does. An unused window has no fixed reset (it slides with
    the clock), so a reading of 0% goes only after use or once the last one has run out."""
    seen, fresh, checks = dict(sent.get("limits") or {}), [], []
    for l in limits:
        key, old = str(l["window_minutes"]), seen.get(str(l["window_minutes"]))
        if old:
            over = old["resets_at"] <= l["captured_at"]
            same = old["used_pct"] == l["used_pct"] and abs(old["resets_at"] - l["resets_at"]) <= SAME_WINDOW_S
            if not over and ((l["used_pct"] == 0 and old["used_pct"] == 0) or (same and l["captured_at"] - old["captured_at"] < RESEND_AFTER)):
                # Identify the stored window by its original reset, even when an unused reset slides.
                if l["captured_at"] - old["captured_at"] >= CHECK_EVERY:
                    checks.append({"window_minutes": l["window_minutes"], "used_pct": old["used_pct"],
                                   "resets_at": old["resets_at"], "captured_at": l["captured_at"]})
                continue
        fresh.append(l)
        seen[key] = l
    had = sent.get("days") or {}
    return fresh, [{"day": d, "tokens": n} for d, n in sorted(days.items()) if had.get(d) != n], {"limits": seen, "days": dict(had, **days)}, checks


def _open(path):
    if not path.endswith(".zst"):
        return open(path, encoding="utf-8", errors="replace")
    if _zstd is None:
        raise ctt_reader.Unreadable(path)  # a compressed log and a Python without zstd
    return io.TextIOWrapper(_zstd.open(path, "rb"), encoding="utf-8", errors="replace")


def _num(v):
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else 0


def _obj(v):
    return v if isinstance(v, dict) else {}


def _usage(u):
    """OpenAI counts cached and cache-write tokens inside the input and reasoning inside the output; a row holds them apart."""
    total, output = _num(u.get("input_tokens")), _num(u.get("output_tokens"))
    cached = min(_num(u.get("cached_input_tokens")), total)
    write = min(_num(u.get("cache_write_input_tokens")), total - cached)
    return {"input_tokens": total - cached - write, "cache_read_tokens": cached, "cache_write_tokens": write, "cache_write_5m_tokens": write,
            "cache_write_1h_tokens": 0, "output_tokens": output, "thinking_tokens": min(_num(u.get("reasoning_output_tokens")), output),
            "web_search_requests": 0, "web_fetch_requests": 0}


def _limits(p, ts):
    """The readings of one token_count event, each with the length of its own window."""
    r = p.get("rate_limits")
    at = cp._epoch(ts)
    if not isinstance(r, dict) or r.get("limit_id") not in (None, "codex") or at is None:
        return []
    out = []
    for name in ("primary", "secondary"):
        w = _obj(r.get(name))
        pct = w.get("used_percent")
        if isinstance(pct, (int, float)) and _num(w.get("window_minutes")) and _num(w.get("resets_at")):
            out.append({"window_minutes": int(w["window_minutes"]), "used_pct": float(pct), "resets_at": int(w["resets_at"]), "captured_at": int(at)})
    return out


def _text(content):
    if isinstance(content, str):
        return content
    return " ".join(c["text"] for c in content if isinstance(c, dict) and isinstance(c.get("text"), str)) if isinstance(content, list) else ""


def _command(v):
    """(shell tool name, command text) of a command list or string; the text only classifies the call."""
    if isinstance(v, list) and v:
        shell = str(v[0]).lower()
        return ("PowerShell" if "powershell" in shell or "pwsh" in shell else "Bash"), (str(v[-1]) if len(v) > 1 else str(v[0]))
    return "Bash", v if isinstance(v, str) else None


def _item_call(i):
    """(tool name, command or path) of a finished item, named as the same work is named for Claude; None for text and agent notes."""
    t = i.get("type")
    if t == "CommandExecution":
        return _command(i.get("command"))
    if t == "FileChange":
        paths = list(_obj(i.get("changes")))
        return "Edit", paths[0] if paths else None
    if t == "McpToolCall":
        return "mcp__%s__%s" % (i.get("server") or "unknown", i.get("tool") or "unknown"), None
    if t == "ImageView":
        return "Read", None
    if t == "WebSearch":
        return "WebSearch", None
    if t == "Extension":
        name = ".".join(str(i[k]) for k in ("extension", "name", "kind", "tool") if isinstance(i.get(k), str))
        return ("WebSearch" if "web" in name and "search" in name else "Codex " + (name.split(".")[-1] or "extension")), None
    return None


def _named_call(p):
    """(tool name, command) of a function call the model made."""
    name = str(p.get("name") or "unknown")
    if name in _SHELLS:
        try:
            a = json.loads(p.get("arguments") or p.get("input") or "{}")
        except (ValueError, TypeError):
            a = {}
        return _command(_obj(a).get("command") or _obj(a).get("cmd"))
    return _CALLS.get(name) or _FALLBACK.get(name) or name, None


class _Log(object):
    """What one log holds, collected line by line."""

    def __init__(self, with_chat):
        self.with_chat = with_chat
        self.meta, self.first_metas, self.ids, self.account = {}, True, [], None
        self.model, self.cwd, self.tier = None, "", None
        self.rows, self.order, self.turn, self.wake = {}, [], 0, "user"
        self.pending, self.recs = [], 0  # calls of the answer being written
        self.limits, self.newest, self.total = [], {}, None
        self.signals, self.errors = {}, {}
        self.interrupts = self.rejections = self.corrections = self.wait_user = 0
        self.last_prompt, self.first_prompt, self.chat, self.last_at, self.active = None, None, {}, None, False

    def sig(self):
        return self.signals.setdefault(self.turn, {"errors": {}, "interrupts": 0, "rejections": 0})

    def say(self, role, text, ts):
        if self.with_chat and text and text.strip():
            self.chat.setdefault(self.turn, []).append({"role": role, "text": cp._cap(text.strip()), "ts": ts})

    def line(self, kind, p, ts):
        t = p.get("type")
        if kind == "session_meta":
            if not self.meta:
                self.meta = p
                self.account = p.get("creator_account_id") if isinstance(p.get("creator_account_id"), str) else None
            if self.first_metas:
                self.ids.append(p.get("id"))  # a fork's log starts with its own line, then the lines of what it was forked from
            self.cwd = self.cwd or p.get("cwd") or ""
            self.model = self.model or p.get("model")
        elif kind == "turn_context":
            self.cwd, self.model = p.get("cwd") or self.cwd, p.get("model") or self.model
        elif kind == "token_usage_record":
            self.answer(p.get("response_id"), _obj(p.get("usage")), p.get("model"), ts)
        elif t in ("function_call", "custom_tool_call"):
            self.active = True
            self.pending.append(("call", str(p.get("name") or "unknown"), _named_call(p)))
        elif kind == "response_item" and t in ("reasoning", "message") and p.get("role") != "user":
            self.active = True
        elif t == "thread_settings_applied":
            self.tier = _obj(p.get("thread_settings")).get("service_tier")
        elif t == "task_started":
            self.start_turn(p, ts)
        elif t == "turn_aborted":
            self.interrupts += 1
            self.sig()["interrupts"] += 1
        elif t == "token_count":
            self.count(p, ts)
        elif t == "item_completed":
            self.item(_obj(p.get("item")), ts)
        elif t == "user_message":
            self.prompt(_text(p.get("message")), ts)
        self.last_at = cp._epoch(ts) or self.last_at

    def start_turn(self, p, ts):
        trigger = _obj(p.get("turn_attribution")).get("turn_trigger")
        self.wake = "system" if trigger in _AUTOMATIC else "user"
        if self.order:
            self.turn += 1
            now = cp._epoch(ts)
            if self.wake == "user" and now and self.last_at and now > self.last_at:
                self.wait_user += int(now - self.last_at)
        self.pending = []

    def prompt(self, text, ts):
        if not text.strip() or self.last_prompt == (self.turn, text):  # newer logs hold a prompt twice, as an item and as an event
            return
        self.last_prompt = (self.turn, text)
        if self.first_prompt is None:
            self.first_prompt = text
        elif cp.is_pushback(text):
            self.corrections += 1
        self.say("user", text, ts)

    def item(self, i, ts):
        t = i.get("type")
        if t == "UserMessage":
            return self.prompt(_text(i.get("content")), ts)
        if t == "AgentMessage":
            return self.say("assistant", _text(i.get("content")) or _text(i.get("text")), ts)
        call = _item_call(i)
        if not call:
            return
        # A tool runs after the answer that asked for it is counted, unless it finished while that answer was still being written.
        if self.pending or not self.order:
            self.pending.append(("item", None, call))
        else:
            self.rows[self.order[-1]]["calls"].append(("item", None, call))
        self.say("tool", cp.tool_summary(call[0], {"command": call[1]}), ts)
        code = i.get("exit_code")
        if i.get("status") == "declined":
            self.rejections += 1
            self.sig()["rejections"] += 1
        elif i.get("status") == "failed" or (isinstance(code, int) and code != 0):
            cp.add_count(self.errors, tool_key(call[0]))
            cp.add_count(self.sig()["errors"], tool_key(call[0]))

    def answer(self, rid, u, model, ts):
        self.recs += 1
        self.active = False
        calls, self.pending = self.pending, []
        n = _usage(u)
        if not rid or not (n["input_tokens"] + n["cache_read_tokens"] + n["cache_write_tokens"] + n["output_tokens"]):
            return
        key = "codex:" + str(rid)
        if key not in self.rows:
            self.order.append(key)
        self.rows[key] = {"usage": n, "model": model or self.model, "ts": ts, "cwd": self.cwd, "turn": self.turn, "wake": self.wake, "calls": calls,
                          "speed": "fast" if self.tier in ("fast", "priority") else None}

    def count(self, p, ts):
        for r in _limits(p, ts):
            seen = (r["used_pct"], r["resets_at"])
            if self.newest.get(r["window_minutes"]) != seen:  # the same reading again says nothing new
                self.newest[r["window_minutes"]] = seen
                self.limits.append(r)
        info = _obj(p.get("info"))
        total, last = info.get("total_token_usage"), info.get("last_token_usage")
        if not isinstance(total, dict) or not isinstance(last, dict):
            return
        self.first_metas = False
        # Codex before token_usage_record: the answer is only here. The running total names it, so a fork that repeats it counts once.
        # A first total larger than its own answer is what a fork inherited: that answer is counted in the log it was forked from.
        changed, self.total = (total == last if self.total is None else total != self.total), total
        if changed and not self.recs and self.active:
            root = [i for i in self.ids if i][-1:] or [self.meta.get("forked_from_id") or ""]
            if len(self.ids) == 1 and self.meta.get("forked_from_id"):
                root = [self.meta["forked_from_id"]]
            name = hashlib.sha256(json.dumps([root[0], total], sort_keys=True).encode("utf-8")).hexdigest()[:32]
            self.answer("count-" + name, last, None, ts)
            self.recs = 0


def read_log(path, rules, resolve_project, with_chat=False):
    """{"account", "messages", "turns", "session", "chat", "limits"} of one log; "messages" is empty when nothing was used."""
    s = _Log(with_chat)
    with _open(path) as f:
        for line in f:
            try:
                o = json.loads(line)
                kind, p, ts = o["type"], o["payload"], o["timestamp"]
            except (ValueError, KeyError, TypeError, RecursionError):  # a line still being written
                continue
            if isinstance(p, dict):
                s.line(kind, p, ts)
    out = {"account": s.account, "messages": [], "turns": [], "session": None, "chat": [], "limits": s.limits}
    if s.order:
        _assemble(s, path, rules, resolve_project, out)
    return out


def _calls(calls):
    """The tools of one answer: what ran, or for older logs what was asked for. Agent and question calls have no item of their own."""
    items = [c for k, _, c in calls if k == "item"]
    named = [c for k, name, c in calls if k == "call" and (name in _CALLS or not items)]
    return items + named


def _assemble(s, path, rules, resolve_project, out):
    m = s.meta
    own = str(m.get("id") or os.path.basename(path).split(".")[0])
    source = _obj(m.get("source")).get("subagent")
    spawn = _obj(_obj(source).get("thread_spawn"))
    root = m.get("session_id") or m.get("parent_thread_id") or spawn.get("parent_thread_id")
    is_sub = bool(source or m.get("parent_thread_id")) and bool(root) and root != own
    sid, parent = ("%s/%s" % (root, own), root) if is_sub else (own, None)
    kind = "subagent" if is_sub else "main"
    role = m.get("agent_role") or spawn.get("agent_role") or (source if isinstance(source, str) else None)
    sub_type = str(role)[:60] if is_sub and role else None
    branch = _obj(m.get("git")).get("branch") or ""
    by_turn, tools, totals = {}, {}, {}
    for key in s.order:
        r = s.rows[key]
        calls = _calls(r["calls"])
        cat = rules.classify(calls)
        by_turn.setdefault(r["turn"], []).append(cat)
        counts = tools.setdefault(r["turn"], {})
        for name, cmd in calls:
            cp.add_count(counts, tool_key(name))
            if name in cp.SHELL_TOOLS:
                cp.add_count(counts, "shell:" + rules.shell_category(cmd))
        row = {"message_id": key, "session_id": sid, "ts": r["ts"], "model": r["model"], "project": resolve_project(r["cwd"]), "branch": branch,
               "turn": r["turn"], "category": cat, "detail": rules.other_word(calls) if cat == rules.default else None, "is_subagent": is_sub,
               "agent_kind": kind, "subagent_type": sub_type, "wake_source": r["wake"], "speed": r["speed"]}
        row.update(r["usage"], web_search_requests=sum(1 for name, _ in calls if name == "WebSearch"))
        out["messages"].append(row)
    for t in sorted(set(by_turn) | set(s.signals)):
        for k, n in tools.get(t, {}).items():
            cp.add_count(totals, k, n)
        sig = s.signals.get(t) or {"errors": {}, "interrupts": 0, "rejections": 0}
        out["turns"].append(dict(sig, session_id=sid, turn=t, tools=tools.get(t, {}), category=rules.dominant(by_turn.get(t, []))))
    msgs = out["messages"]
    stamps = [r["ts"] for r in msgs]
    issue = cp.issue_of_prompt(s.first_prompt)
    session = out["session"] = {
        "session_id": sid, "parent_session_id": parent, "project": msgs[0]["project"], "branch": branch, "first_ts": min(stamps), "last_ts": max(stamps),
        "is_subagent": is_sub, "agent_kind": kind, "subagent_type": sub_type, "category": rules.dominant([r["category"] for r in msgs]),
        "message_count": len(msgs), "tools": totals, "corrections": 0 if is_sub else s.corrections, "errors": s.errors, "interrupts": s.interrupts,
        "rejections": s.rejections, "wait_user_s": s.wait_user, "wait_ci_s": None, "issue": issue}
    if s.with_chat:
        session["first_prompt"] = s.first_prompt[:cp.FIRST_PROMPT_MAX] if s.first_prompt else None
        session["title"] = cp.session_title(None, None, issue, (s.first_prompt or "")[:cp.PROMPT_SCAN])
        out["chat"] = [dict(c, session_id=sid) for c in cp._chat_turns(s.chat)]


class Codex(ctt_reader.Reader):
    id, name, version, path, counts_down = "codex", "Codex", READER, "/api/ingest/codex-sessions", True

    def home(self):
        return codex_dir()

    def files(self):
        return log_files()

    def read(self, path, rules, resolve_project, with_chat=False):
        return read_log(path, rules, resolve_project, with_chat)

    def signed_in(self):
        return signed_in()

    def account_news(self, known, account, now):
        command = find_codex()
        if not command:
            return None
        return news(known, *account_reading(ask_codex(command), account, now))
