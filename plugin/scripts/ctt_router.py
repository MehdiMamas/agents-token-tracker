"""Model-router logs: the usage log becomes message rows, the decision log becomes whitelisted events."""
import glob
import hashlib
import json
import os
import re
import time

SOURCE = "router"
DECISION_KINDS = ("turn", "worker", "agent", "escalation", "outcome")
REASON_MAX = 80
BATCH_BYTES = 48_000  # under the 50 KB upload cap
READ_MAX = 32 * 1024 * 1024  # shortcut: one read takes at most 32 MB of new log, the rest waits for the next sync
_SESSION_OK = re.compile(r"[A-Za-z0-9_-]+")


def _int(v):
    try:
        return max(0, int(v or 0))
    except (TypeError, ValueError):
        return 0


def _num(v):
    """An int, or None when the value is absent or not a number (a bool is not a number)."""
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def log_path(claude_dir):
    return os.path.join(claude_dir, "model-router", "usage.jsonl")


def decisions_dir(claude_dir):
    return os.path.join(claude_dir, "model-router", "decisions")


def read_new(path, state):
    """Complete new lines (bytes) of an append-only log since state['offset']; a partial last line waits."""
    try:
        st = os.stat(path)
    except OSError:
        return [], state
    offset, ino = _int(state.get("offset")), st.st_ino
    if st.st_size < offset or (state.get("ino") and state["ino"] != ino):
        offset = 0
    out = dict(state, offset=offset, size=st.st_size, ino=ino)
    if st.st_size == offset:
        return [], out
    try:
        with open(path, "rb") as f:
            f.seek(offset)
            data = f.read(min(st.st_size - offset, READ_MAX))
    except OSError:
        return [], state
    end = data.rfind(b"\n") + 1
    if not end:
        return [], out
    out["offset"] = offset + end
    return [ln for ln in data[:end].split(b"\n") if ln.strip()], out


def parent_project(claude_dir, sid, cache):
    """The cwd of the transcript that holds this session, '' when unknown (an unsafe id is never looked up)."""
    if sid in cache:
        return cache[sid]
    cwd = ""
    if _SESSION_OK.fullmatch(sid):
        pattern = os.path.join(glob.escape(os.path.join(claude_dir, "projects")), "*", sid + ".jsonl")
        for path in sorted(glob.glob(pattern)):
            try:
                with open(path, encoding="utf-8", errors="replace") as f:
                    for i, line in enumerate(f):
                        if i > 200:
                            break
                        try:
                            d = json.loads(line)
                        except ValueError:
                            continue
                        if isinstance(d, dict) and isinstance(d.get("cwd"), str) and d["cwd"]:
                            cwd = d["cwd"]
                            break
            except OSError:
                continue
            if cwd:
                break
    cache[sid] = cwd
    return cwd


def message_row(raw, claude_dir, resolve, cache):
    try:
        d = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(d, dict) or not d.get("ts") or not isinstance(d.get("model"), str) or not d["model"]:
        return None
    sid = str(d.get("sessionId") or "unknown")
    created = _int(d.get("cacheCreationTokens"))
    return {
        "message_id": "mr:" + hashlib.sha1(raw.strip()).hexdigest()[:16],
        "session_id": "mr:" + sid,
        "ts": d["ts"], "model": d["model"], "project": resolve(parent_project(claude_dir, sid, cache)),
        "branch": None, "turn": 0, "category": SOURCE, "is_subagent": True, "agent_kind": SOURCE,
        "input_tokens": _int(d.get("inputTokens")), "output_tokens": _int(d.get("outputTokens")),
        "cache_read_tokens": _int(d.get("cacheReadTokens")),
        "cache_write_tokens": created, "cache_write_5m_tokens": created, "cache_write_1h_tokens": 0,
        "thinking_tokens": 0, "web_search_requests": 0, "web_fetch_requests": 0, "speed": None,
    }


def session_rows(rows, seen):
    """One session row per router session in rows; seen carries the running count and time span between syncs."""
    by = {}
    for r in rows:
        by.setdefault(r["session_id"], []).append(r)
    out = []
    for sid, rs in by.items():
        cur = seen.get(sid) or {}
        stamps = [r["ts"] for r in rs]
        first = min(stamps + ([cur["first"]] if cur.get("first") else []))
        last = max(stamps + ([cur["last"]] if cur.get("last") else []))
        count = cur.get("count", 0) + len(rs)
        seen[sid] = {"count": count, "first": first, "last": last}
        out.append({
            "session_id": sid, "parent_session_id": sid[3:], "project": rs[0]["project"], "branch": None,
            "first_ts": first, "last_ts": last, "is_subagent": True, "agent_kind": SOURCE, "category": SOURCE,
            "tools": {}, "message_count": count,
        })
    return out


def _short(v):
    """A reason without the parenthesised prompt excerpt, one line, 80 characters."""
    if not isinstance(v, str) or not v:
        return None
    return re.sub(r"\s*\(.*$", "", v.replace("\n", " "), flags=re.S).strip()[:REASON_MAX] or None


def _name(v, n=100):
    return v[:n] if isinstance(v, str) and v else None


def event_row(raw):
    """A decision-log line reduced to a whitelist of fields (no prompt text); None when it is not usable."""
    try:
        d = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(d, dict) or d.get("event") not in DECISION_KINDS:
        return None
    sid, t = d.get("session"), d.get("t")
    if not isinstance(sid, str) or not sid or isinstance(t, bool) or not isinstance(t, (int, float)) or t <= 0:
        return None
    try:
        ts = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t / 1000)) + ".%03dZ" % (int(t) % 1000)
    except (OverflowError, ValueError, OSError):
        return None
    skipped = d.get("skipped")
    ev = {
        "session_id": sid[:100], "ts": ts, "kind": d["event"], "turn": _num(d.get("turn")),
        "role": _name(d.get("role"), 20), "tier": _name(d.get("tier"), 20), "model": _name(d.get("model")),
        "requested_model": _name(d.get("previous")), "stated_tier": _name(d.get("statedTier"), 20),
        "classifier_model": _name(d.get("classifierModel")), "reason": _short(d.get("reason")),
        "skipped": bool(skipped), "skip_reason": _name(skipped) if isinstance(skipped, str) else None,
        "subagent_type": _name(d.get("subagentType") or d.get("agentType"), 60),
        "template": _name(d.get("template"), 40), "job_id": _name(d.get("jobId"), 40),
        "child_agent_id": _name(d.get("childAgentId")), "child_session": _name(d.get("childSession")),
        "parent_session": _name(d.get("parentSession")),
    }
    esc = d.get("escalation")
    if isinstance(esc, dict):
        ev.update(esc_rule=_name(esc.get("rule"), 40), esc_from=_name(esc.get("from")), esc_to=_name(esc.get("to")),
                  esc_step=_num(esc.get("step")))
    if d["event"] == "outcome":
        prs = d.get("prs")
        ev.update(
            state=_name(d.get("state"), 20), end_state=_name(d.get("endState"), 20),
            tool_calls=_num(d.get("toolCalls")), tool_errors=_num(d.get("toolErrors")),
            duration_ms=_num(d.get("durationMs")), pr_url=_name(d.get("prUrl"), 200),
            turn_reason=_name(d.get("turnReason"), 20),
            prs=([p for p in prs if isinstance(p, (int, float)) and not isinstance(p, bool)][:20] or None)
            if isinstance(prs, list) else None)
    return {k: v for k, v in ev.items() if v is not None}


def read_decisions(claude_dir, state):
    """New decision events from every *.jsonl in the decisions folder, with the per-file offsets to save."""
    folder = decisions_dir(claude_dir)
    try:
        names = sorted(n for n in os.listdir(folder) if n.endswith(".jsonl"))
    except OSError:
        return [], dict(state)
    events, new = [], {}
    for n in names:
        lines, st = read_new(os.path.join(folder, n), state.get(n) or {})
        events += [e for e in map(event_row, lines) if e]
        new[n] = {"offset": st.get("offset", 0), "ino": st.get("ino")}
    return events, new


def batches(events, cap=BATCH_BYTES):
    """Split events into lists whose compact JSON stays under cap bytes."""
    out, cur, size = [], [], 2
    for ev in events:
        n = len(json.dumps(ev, separators=(",", ":")).encode("utf-8")) + 1
        if cur and size + n > cap:
            out.append(cur)
            cur, size = [], 2
        cur.append(ev)
        size += n
    if cur:
        out.append(cur)
    return out
