"""What a tool's reader gives the uploader. One reader per tool (Claude Code, Codex, ...), one format from all of them.

A new tool is one file with a subclass of Reader, one line in READERS (tracker.py) and one line in src/lib/tools.ts on the server.
Nothing asks the user which tools they have: found() looks, and a tool that is not there is never mentioned.

read() gives, for one log:
  messages  one row per answer of a model (MESSAGE)
  turns     one row per prompt: the tools used, errors and stops (TURN)
  session   the log as a whole (SESSION), or None when nothing was used
  chat      capped chat text, only when with_chat is on
  limits    readings of the account's limits: window_minutes, used_pct (always 0 up to 100 used), resets_at, captured_at
  account   the account id the log itself names, or None; only its salted hash is ever sent
check() says what is wrong with such an answer; the tests run it over every reader.
"""
import hashlib
import os
import re

TOKENS = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cache_write_5m_tokens", "cache_write_1h_tokens", "thinking_tokens")
MESSAGE = ("message_id", "session_id", "ts", "model", "project", "branch", "turn", "category", "detail", "is_subagent", "agent_kind", "subagent_type",
           "wake_source") + TOKENS + ("web_search_requests", "web_fetch_requests")
TURN = ("session_id", "turn", "tools", "category", "errors", "interrupts", "rejections")
SESSION = ("session_id", "parent_session_id", "project", "branch", "first_ts", "last_ts", "is_subagent", "agent_kind", "subagent_type", "category",
           "message_count", "tools", "corrections", "errors", "interrupts", "rejections", "wait_user_s", "wait_ci_s", "issue")
LIMIT = ("window_minutes", "used_pct", "resets_at", "captured_at")
SAME_WINDOW_S = 180  # two readings of one limit window name its reset within this


def check(got):
    """The problems of one read() answer as sentences; [] when it has the format."""
    out = []
    session = got.get("session")
    for name, fields, rows in (("messages", MESSAGE, got.get("messages") or []), ("turns", TURN, got.get("turns") or []),
                               ("session", SESSION, [session] if session else []), ("limits", LIMIT, got.get("limits") or [])):
        for r in rows:
            out += ["%s: %s is missing" % (name, f) for f in fields if f not in r]
    for m in got.get("messages") or []:
        out += ["messages: %s is not a count" % f for f in TOKENS if not isinstance(m.get(f), int) or m[f] < 0]
    ids = [m.get("message_id") for m in got.get("messages") or []]
    if len(ids) != len(set(ids)):
        out.append("messages: an id is there twice")
    if ids and not session:
        out.append("session: missing although there are messages")
    return sorted(set(out))


class Unreadable(Exception):
    """A log this Python cannot open: left for a run that can."""


def _stamp(path):
    st = os.stat(path)
    return [st.st_size, int(st.st_mtime)]


class Reader(object):
    """A tool that keeps its usage in log files that only grow. home(), files() and read() are all a new tool must have."""
    id = ""       # the tool's id on the server (src/lib/tools.ts), its switch in config.json and the start of every message_id: "codex:..."
    name = ""     # as people see it
    version = 1   # raise it to have every log read and sent again
    path = "/api/ingest/logs"
    by_row = False      # True: tracker.sync() sends it, comparing each row, because older rows of a log can still change
    counts_down = False  # True: this tool's own app shows what is left of a limit, not what is used

    def home(self):
        """The folder the tool keeps its files in; the tool counts as found when it exists."""
        raise NotImplementedError

    def files(self):
        raise NotImplementedError

    def read(self, path, rules, resolve_project, with_chat=False):
        raise NotImplementedError

    # what a tool may add
    def signed_in(self):
        """{account (hashed), account_email, account_name, account_plan} of the account signed in now, or {}."""
        return {}

    def account_news(self, known, account, now):
        """None, or (limit readings, tokens per day, what to remember, rechecked readings) that the tool itself knows beyond its logs."""
        return None

    # the same for all
    def found(self):
        return os.path.isdir(self.home())

    def account_hash(self, account_id):
        """The only form of an account id that leaves the machine; None gives the "not recorded" account."""
        return hashlib.sha256(("claude-token-tracker/%s:%s" % (self.id, account_id or "not recorded")).encode("utf-8")).hexdigest()

    def collect(self, state, rules, resolve_project, log=lambda m: None, with_chat=False):
        """Yields (path, account hash, log contents) for each log that is new or longer than `state` says; call done() once it is stored.

        A log names its account itself. One that does not is given the account whose limit windows reset at the same moments, and else
        the "not recorded" account: never simply the account signed in today."""
        known, waiting, later = state.setdefault("files", {}), 0, []
        weeks = state.setdefault("weeks", {})
        paths = self.files()
        for gone in set(known) - set(paths):
            del known[gone]
        for path in paths:
            try:
                stamp = _stamp(path)
                if (known.get(path) or {}).get("stamp") == stamp:
                    continue
                got = self.read(path, rules, resolve_project, with_chat)
            except Unreadable:
                waiting += 1
                continue
            except Exception as e:  # noqa: BLE001 - one bad file must not stop the rest
                log("%s: cannot read %s: %s" % (self.id, re.sub(r".*[\\/]", "", path), type(e).__name__))
                continue
            got["stamp"] = stamp
            if got["account"]:
                acct = self.account_hash(got["account"])
                ends = weeks.setdefault(acct, [])
                for l in got["limits"]:
                    if not any(w == l["window_minutes"] and abs(e - l["resets_at"]) <= SAME_WINDOW_S for w, e in ends):
                        ends.append([l["window_minutes"], l["resets_at"]])
                yield path, acct, got
            elif got["messages"] or got["limits"]:
                later.append((path, got))
            else:
                known[path] = {"stamp": stamp, "n": 0, "limits": 0}
        for path, got in later:
            yield path, _week_account(weeks, got["limits"]) or self.account_hash(None), got
        state["waiting"] = waiting


def _week_account(weeks, limits):
    """The account whose limit windows reset at the same times as these readings; None when none or several fit."""
    fits = {a for a, ends in weeks.items() for w, end in ends
            if any(l["window_minutes"] == w and abs(l["resets_at"] - end) <= SAME_WINDOW_S for l in limits)}
    return fits.pop() if len(fits) == 1 else None


def unsent(state, path, got):
    """(messages, limit readings) of a log that were not stored before; the last stored answer goes again, its tools ran after it."""
    before = state["files"].get(path) or {}
    return got["messages"][max(0, before.get("n", 0) - 1):], got["limits"][before.get("limits", 0):]


def done(state, path, got):
    state["files"][path] = {"stamp": got["stamp"], "n": len(got["messages"]), "limits": len(got["limits"])}


def note_limits(state, account, limits):
    """Keeps the newest reading of each window per account, for the tray icon."""
    now = state.setdefault("now", {}).setdefault(account, {})
    for l in limits:
        old = now.get(str(l["window_minutes"]))
        if not old or l["captured_at"] >= old["captured_at"]:
            now[str(l["window_minutes"])] = {k: l[k] for k in LIMIT}
