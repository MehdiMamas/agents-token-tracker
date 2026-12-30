"""Reads one Claude Code transcript (JSONL) and returns usage rows, turn rows and a session row.

Only numbers, categories, ids and (when chat sharing is on) capped chat text leave this module: never tool output,
thinking, file paths or commands.
"""
import json
import os
import re
from datetime import datetime

from ctt_categories import tool_key

SHELL_TOOLS = ("Bash", "PowerShell")
WEB_TOOLS = {"WebSearch": "web_search_requests", "WebFetch": "web_fetch_requests"}
WORKER_MARKERS = ("You are worker session", "started by session-manager")
PROMPT_SCAN = 6000
TITLE_MAX = 200
FIRST_PROMPT_MAX = 400
SM_END_STATES = ("done", "failed", "abandoned", "needs-user")
CHAT_ITEM_MAX = 20000
CHAT_TURN_MAX = 64 * 1024
TOOL_SUMMARY_MAX = 160
CUT = "… [cut]"
TOOL_FIELDS = ("command", "description", "file_path", "path", "pattern", "url", "query", "prompt", "subagent_type", "skill", "name")
WORKTREE_FIELDS = ("file_path", "notebook_path", "path", "cwd", "command")
GENERIC_BRANCHES = ("", "HEAD", "main", "master", "develop", "dev")

_ISSUE_OWN = re.compile(r"[Yy]our issue is\s+([\w.-]+/[\w.-]+#\d+)")
_ISSUE_ANY = re.compile(r"(?<![\w./-])([\w.-]+/[\w.-]+#\d+)|github\.com/([\w.-]+/[\w.-]+)/(?:issues|pull)/(\d+)")
_DEPT = re.compile(r"session-manager[/\\]+departments[/\\]+\d{4}-\d\d-\d\dT[\d-]+Z-([\w.-]+?)\.md")
_WORKTREE_RE = re.compile(r"\.worktrees[\\/]+([^\\/\s'\"`:;|&<>()]+)")
_REMINDER = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)
_PUSHBACK_START = re.compile(
    r"^\W*(?:no\b(?!\s+(?:problem|worries|need|rush))|wrong|stop|revert|undo|that'?s not|that is not|why did you|i said"
    r"|didn'?t work|did not work|still (?:broken|not working|failing)|not what i)", re.I)
_PUSHBACK_SHORT = re.compile(
    r"\b(?:wrong|again|revert|undo|i said|why did you|didn'?t work|did not work|still (?:broken|not working|failing))\b", re.I)
_PUSHBACK_SHORT_MAX = 60
_INTERRUPT_PREFIX = "[request interrupted by user"
_REJECTION_STARTS = ("the user doesn't want to proceed with this tool use", "the user doesn't want to take this action")
_SYSTEM_STARTS = ("<local-command-", "<command-name>", "<command-message>", "<bash-input>", "<bash-stdout>", "<bash-stderr>",
                  "stop hook feedback", "this session is being continued", "[request interrupted", "caveat:",
                  "<user-prompt-submit-hook>")


# ---- small helpers -------------------------------------------------------------------------------------------------

def _int(v):
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        return 0


def _epoch(ts):
    if not isinstance(ts, str):
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _clean_title(v):
    return " ".join(v.split())[:TITLE_MAX] or None if isinstance(v, str) else None


def _cap(text, n=CHAT_ITEM_MAX):
    return text if len(text) <= n else text[:n - len(CUT)] + CUT


def add_count(counts, name, n=1):
    counts[name] = counts.get(name, 0) + n


def department_of_prompt(prompt):
    m = _DEPT.search((prompt or "")[:PROMPT_SCAN])
    return m.group(1) if m else None


def issue_of_prompt(prompt):
    head = (prompt or "")[:PROMPT_SCAN]
    m = _ISSUE_OWN.search(head)
    if m:
        return m.group(1)
    m = _ISSUE_ANY.search(head)
    if not m:
        return None
    return m.group(1) or "%s#%s" % (m.group(2), m.group(3))


def session_title(custom, ai, issue, prompt):
    if custom:
        return custom
    if ai:
        return ai
    if issue:
        return "Issue #" + issue.rsplit("#", 1)[-1]
    dept = department_of_prompt(prompt)
    if dept:
        return "Department: " + dept
    return _clean_title(prompt)


def session_manager_record(session_id, root=None):
    """The session-manager JSON for a session id, or None (a bad file ends the search)."""
    root = root or os.path.join(os.path.expanduser("~"), ".claude", "session-manager")
    if not session_id or re.search(r"[/\\]", session_id):
        return None
    try:
        for d in sorted(os.listdir(root)):
            p = os.path.join(root, d, session_id + ".json")
            if os.path.isfile(p):
                with open(p, encoding="utf-8") as f:
                    rec = json.load(f)
                return rec if isinstance(rec, dict) else None
    except (OSError, ValueError):
        pass
    return None


def work_branch(inp):
    """The name in the last .worktrees/<name> the tool input mentions (later fields override earlier ones)."""
    if not isinstance(inp, dict):
        return None
    found = None
    for field in WORKTREE_FIELDS:
        v = inp.get(field)
        if isinstance(v, str):
            for m in _WORKTREE_RE.finditer(v):
                found = m.group(1)
    return found


def tool_summary(name, inp):
    if isinstance(inp, dict):
        for field in TOOL_FIELDS:
            v = inp.get(field)
            if isinstance(v, str) and v.strip():
                return "%s: %s" % (name, " ".join(v.split())[:TOOL_SUMMARY_MAX])
    return name


# ---- usage ---------------------------------------------------------------------------------------------------------

def usage_numbers(usage):
    u = usage if isinstance(usage, dict) else {}
    created = u.get("cache_creation") if isinstance(u.get("cache_creation"), dict) else {}
    details = u.get("output_tokens_details") if isinstance(u.get("output_tokens_details"), dict) else {}
    server = u.get("server_tool_use") if isinstance(u.get("server_tool_use"), dict) else {}
    total = _int(u.get("cache_creation_input_tokens"))
    w5, w1 = _int(created.get("ephemeral_5m_input_tokens")), _int(created.get("ephemeral_1h_input_tokens"))
    if total > 0 and not w5 and not w1:
        w5 = total  # no TTL split recorded: the 5-minute rate applies
    return {
        "input_tokens": _int(u.get("input_tokens")), "output_tokens": _int(u.get("output_tokens")),
        "cache_read_tokens": _int(u.get("cache_read_input_tokens")),
        "cache_write_tokens": max(total, w5 + w1), "cache_write_5m_tokens": w5, "cache_write_1h_tokens": w1,
        "thinking_tokens": _int(details.get("thinking_tokens")),
        "web_search_requests": _int(server.get("web_search_requests")),
        "web_fetch_requests": _int(server.get("web_fetch_requests")),
        "speed": u["speed"] if isinstance(u.get("speed"), str) else None,
    }


def _usage_weight(u):
    return (u["output_tokens"], u["input_tokens"] + u["cache_read_tokens"] + u["cache_write_tokens"])


# ---- prompts and wake sources --------------------------------------------------------------------------------------

def _is_prompt(line):
    if line.get("type") != "user" or line.get("isMeta") or "toolUseResult" in line:
        return False
    msg = line.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    if isinstance(content, str):
        return True
    return isinstance(content, list) and any(isinstance(b, dict) and b.get("type") in ("text", "image") for b in content)


def _prompt_text(line):
    msg = line.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(b["text"] for b in content if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str))
    return ""


def wake_source(line):
    origin = line.get("origin")
    kind = origin.get("kind") if isinstance(origin, dict) else None
    text = _prompt_text(line)
    if line.get("isMeta") or not text.strip():
        return "system"
    head = text[:300].lower()
    lead = head.lstrip()
    if kind == "task-notification" or "<task-notification>" in head:
        return "task-notification"
    if "idle_notification" in head or ("<teammate-message" in head and "idle_notification" in text[:2000]):
        return "idle"
    if "<teammate-message" in head or kind in ("teammate", "peer"):
        return "teammate"
    if lead.startswith(_SYSTEM_STARTS):
        return "system"
    return "user" if _REMINDER.sub("", text).strip() else "system"


def is_pushback(text):
    t = text.strip()
    if not t or t[0] == "<":
        return False
    return bool(_PUSHBACK_START.match(t)) or (len(t) <= _PUSHBACK_SHORT_MAX and bool(_PUSHBACK_SHORT.search(t)))


def _is_rejection(line, block):
    if line.get("toolDenialKind") in ("user-rejected", "cancelled"):
        return True
    c = block.get("content")
    if isinstance(c, list):
        c = " ".join(b["text"] for b in c if isinstance(b, dict) and isinstance(b.get("text"), str))
    return isinstance(c, str) and c.strip().lower().startswith(_REJECTION_STARTS)


def _is_ci_wait(rules, name, inp):
    if name in SHELL_TOOLS:
        return rules.shell_category(inp.get("command") if isinstance(inp, dict) else None) == "ci-wait"
    return name.rsplit("__", 1)[-1] in ("ci_wait", "watch_ci")


def _subagent_type(path):
    try:
        with open(os.path.splitext(path)[0] + ".meta.json", encoding="utf-8") as f:
            meta = json.load(f)
    except (OSError, ValueError):
        return None
    t = meta.get("agentType") if isinstance(meta, dict) else None
    return t.strip()[:60] or None if isinstance(t, str) else None


# ---- chat ----------------------------------------------------------------------------------------------------------

def _chat_assistant(chat, line, seen, turn):
    msg = line.get("message")
    if not isinstance(msg, dict) or msg.get("model") == "<synthetic>":
        return
    content = msg.get("content")
    if isinstance(content, str):
        content = [{"type": "text", "text": content}]
    if not isinstance(content, list):
        return
    mid = msg.get("id")
    for b in content:
        if not isinstance(b, dict):
            continue
        if b.get("type") == "text" and isinstance(b.get("text"), str):
            text = b["text"].strip()
            role, key = "assistant", (mid, "t", text)
        elif b.get("type") == "tool_use":
            text, role, key = tool_summary(b.get("name") or "unknown", b.get("input")), "tool", (mid, "u", b.get("id"))
        else:
            continue  # thinking, images and the rest never leave the machine
        if not text or (mid and key in seen):
            continue
        seen.add(key)
        chat.setdefault(turn, []).append({"role": role, "text": _cap(text), "ts": line.get("timestamp")})


def _chat_turns(chat):
    rows = []
    for t in sorted(chat):
        kept, total, dropped = [], 0, 0
        for it in chat[t]:
            if dropped or total + len(it["text"]) > CHAT_TURN_MAX:
                dropped += 1
                continue
            kept.append(it)
            total += len(it["text"])
        if not kept:
            continue
        first = kept[0]["ts"]
        if dropped:
            kept.append({"role": "note", "text": "%d more items not uploaded" % dropped, "ts": kept[-1]["ts"]})
        rows.append({"turn": t, "ts": first, "items": kept})
    return rows


# ---- the transcript ------------------------------------------------------------------------------------------------

def parse_transcript(path, rules, resolve_project, subagent_file=None, with_chat=False):
    """Stream the file once; returns {"messages", "turns", "session"[, "chat"]} or None when nothing is billable."""
    if subagent_file is None:
        subagent_file = os.path.basename(os.path.dirname(path)) == "subagents"
    session_id = agent_id = None
    sidechain = False
    branch = None
    custom = ai = None
    first_prompt = None
    issue = seed_branch = None
    messages, order, advisor_ids = {}, [], []
    compactions, pending = [], []
    last_model = None
    turn, wake = 0, "user"
    last_activity, ci_calls = None, {}
    wait_user, wait_ci = 0, 0
    corrections = interrupts = rejections = 0
    tool_errors, signals = {}, {}
    seen_results, seen_tools, tool_use_of = set(), set(), {}
    turn_tools = {}
    chat, chat_seen = {}, set()

    def sig(t):
        return signals.setdefault(t, {"errors": {}, "interrupts": 0, "rejections": 0})

    with open(path, encoding="utf-8", errors="replace") as f:
        for raw in f:
            raw = raw.strip()
            if not raw or raw[0] != "{":
                continue
            try:
                line = json.loads(raw)
            except (ValueError, RecursionError):
                continue
            if not isinstance(line, dict):
                continue
            session_id = session_id or line.get("sessionId") or None
            agent_id = agent_id or line.get("agentId") or None
            sidechain = sidechain or bool(line.get("isSidechain"))
            branch = line.get("gitBranch") or branch
            typ = line.get("type")
            if typ == "custom-title":
                custom = _clean_title(line.get("customTitle")) or custom
                continue
            if typ == "ai-title":
                ai = _clean_title(line.get("aiTitle")) or ai
                continue
            if typ == "summary":
                ai = ai or _clean_title(line.get("summary"))
                continue

            now = _epoch(line.get("timestamp"))
            msg = line.get("message") if isinstance(line.get("message"), dict) else None
            prompt = _is_prompt(line)
            if prompt:
                if now is not None and last_activity is not None and now > last_activity:
                    w = wake_source(line)
                    if w == "user":
                        wait_user += int(now - last_activity)
                    elif w == "task-notification":
                        wait_ci += int(now - last_activity)
                last_activity = None
            elif now is not None and typ in ("assistant", "user") and msg:
                last_activity = now
                content = msg.get("content")
                for b in content if isinstance(content, list) else ():
                    if not isinstance(b, dict):
                        continue
                    if b.get("type") == "tool_use" and b.get("id") and _is_ci_wait(rules, b.get("name") or "", b.get("input")):
                        ci_calls.setdefault(b["id"], now)
                    elif b.get("type") == "tool_result" and b.get("tool_use_id") in ci_calls:
                        wait_ci += max(0, int(now - ci_calls.pop(b["tool_use_id"])))

            if typ == "user" and line.get("isCompactSummary") and compactions and "summary" not in compactions[-1]:
                compactions[-1]["summary"] = len(_prompt_text(line)) // 4

            if prompt:
                text = _prompt_text(line)
                if first_prompt is None:
                    first_prompt = text
                    seed_branch = work_branch({"command": text})
                    issue = issue_of_prompt(text)
                if text.strip().lower().startswith(_INTERRUPT_PREFIX):
                    interrupts += 1
                    sig(turn)["interrupts"] += 1
                if messages:
                    turn += 1
                    if not line.get("isSidechain") and is_pushback(text):
                        corrections += 1
                wake = wake_source(line)
                if with_chat and text.strip():
                    chat.setdefault(turn, []).append({"role": "user", "text": _cap(text), "ts": line.get("timestamp")})
                continue

            if typ == "system" and line.get("subtype") == "compact_boundary":
                meta = line.get("compactMetadata") if isinstance(line.get("compactMetadata"), dict) else {}
                pre, post = _int(meta.get("preTokens")), _int(meta.get("postTokens"))
                if pre or post:
                    c = {"message_id": "compact:" + str(line.get("uuid") or line.get("timestamp") or len(compactions)),
                         "model": last_model, "ts": line.get("timestamp"), "cwd": line.get("cwd") or "",
                         "branch": line.get("gitBranch") or branch or "", "turn": turn, "pre": pre, "post": post, "after": None}
                    compactions.append(c)
                    pending.append(c)
                continue

            if typ == "user":
                content = msg.get("content") if msg else None
                for b in content if isinstance(content, list) else ():
                    if not (isinstance(b, dict) and b.get("type") == "tool_result" and b.get("is_error") is True):
                        continue
                    rid = b.get("tool_use_id") or ""
                    if rid and rid in seen_results:
                        continue
                    seen_results.add(rid)
                    key, t = tool_use_of.get(rid, ("unknown", turn))
                    if _is_rejection(line, b):
                        rejections += 1
                        sig(t)["rejections"] += 1
                    else:
                        add_count(tool_errors, key)
                        add_count(sig(t)["errors"], key)
                continue

            if typ != "assistant" or not msg:
                continue
            if with_chat:
                _chat_assistant(chat, line, chat_seen, turn)
            mid, model = msg.get("id"), msg.get("model")
            if not mid or not model or model == "<synthetic>":
                continue
            if model == "inherit":
                if not last_model:
                    continue
                model = last_model
            last_model = model
            for c in compactions:
                if c["model"] is None:
                    c["model"] = model
            usage = msg.get("usage")
            u = usage_numbers(usage)
            rec = messages.get(mid)
            if rec is None:
                rec = messages[mid] = {
                    "ts": line.get("timestamp"), "model": model, "cwd": line.get("cwd") or "",
                    "branch": line.get("gitBranch") or branch or "", "turn": turn, "wake": wake, "usage": u,
                    "web": {}, "calls": [], "work_branch": None, "parent": None}
                order.append(mid)
                for c in pending:
                    c["after"] = mid
                pending = []
            elif _usage_weight(u) > _usage_weight(rec["usage"]):
                rec["usage"] = u

            its = usage.get("iterations") if isinstance(usage, dict) else None
            n_adv = 0
            for it in its if isinstance(its, list) else ():
                if not (isinstance(it, dict) and it.get("type") == "advisor_message" and isinstance(it.get("model"), str) and it["model"]):
                    continue
                aid, au = "%s:advisor:%d" % (mid, n_adv), usage_numbers(it)
                n_adv += 1
                cur = messages.get(aid)
                if cur is None:
                    messages[aid] = {"ts": rec["ts"], "model": it["model"], "cwd": rec["cwd"], "branch": rec["branch"],
                                     "turn": rec["turn"], "wake": rec["wake"], "usage": au, "web": {}, "calls": [],
                                     "work_branch": None, "parent": mid}
                    advisor_ids.append(aid)
                elif _usage_weight(au) > _usage_weight(cur["usage"]):
                    cur["usage"] = au

            content = msg.get("content")
            for b in content if isinstance(content, list) else ():
                if not (isinstance(b, dict) and b.get("type") == "tool_use"):
                    continue
                name = b.get("name") or "unknown"
                bid = b.get("id")
                if bid:
                    if bid in seen_tools:
                        continue
                    seen_tools.add(bid)
                    tool_use_of[bid] = (tool_key(name), rec["turn"])
                inp = b.get("input") if isinstance(b.get("input"), dict) else {}
                rec["work_branch"] = work_branch(inp) or rec["work_branch"]
                tools = turn_tools.setdefault(rec["turn"], {})
                add_count(tools, tool_key(name))
                if name in WEB_TOOLS:
                    add_count(rec["web"], WEB_TOOLS[name])
                cmd = None
                if name in SHELL_TOOLS:
                    cmd = inp.get("command")
                    add_count(tools, "shell:" + rules.shell_category(cmd))
                elif name in rules.build_tools:
                    cmd = inp.get("file_path") or inp.get("notebook_path")  # only to classify, never uploaded
                rec["calls"].append((name, cmd))

    if not order:
        return None
    return _assemble(path, rules, resolve_project, subagent_file, with_chat, locals())


def _assemble(path, rules, resolve_project, subagent_file, with_chat, st):
    messages, order, advisor_ids = st["messages"], st["order"], st["advisor_ids"]
    session_id = st["session_id"] or os.path.splitext(os.path.basename(path))[0]
    is_sub = bool(subagent_file or st["sidechain"])
    sub_type = None
    if is_sub:
        agent = st["agent_id"]
        if not agent:
            m = re.search(r"agent-(.+)\.jsonl$", os.path.basename(path))
            agent = m.group(1) if m else os.path.splitext(os.path.basename(path))[0]
        sid, kind, parent = session_id + "/" + agent, "subagent", session_id
        sub_type = _subagent_type(path)
    else:
        first = st["first_prompt"] or ""
        sid, parent = session_id, None
        kind = "worker" if any(w in first for w in WORKER_MARKERS) else "main"

    call_cat, by_turn = {}, {}
    for mid in order:
        call_cat[mid] = rules.classify(messages[mid]["calls"])
        by_turn.setdefault(messages[mid]["turn"], []).append(call_cat[mid])
    for aid in advisor_ids:
        call_cat[aid] = call_cat[messages[aid]["parent"]]

    turn_tools, signals = st["turn_tools"], st["signals"]
    totals, turns = {}, []
    for t in sorted(set(turn_tools) | set(signals) | set(by_turn)):
        tools = turn_tools.get(t, {})
        for k, n in tools.items():
            add_count(totals, k, n)
        s = signals.get(t) or {"errors": {}, "interrupts": 0, "rejections": 0}
        turns.append({"session_id": sid, "turn": t, "tools": tools, "category": rules.dominant(by_turn.get(t, [])),
                      "errors": s["errors"], "interrupts": s["interrupts"], "rejections": s["rejections"]})

    projects = {}

    def project_of(cwd):
        if cwd not in projects:
            projects[cwd] = resolve_project(cwd)
        return projects[cwd]

    def row(mid, rec, branch):
        u = rec["usage"]
        r = {"message_id": mid, "session_id": sid, "ts": rec["ts"], "model": rec["model"], "project": project_of(rec["cwd"]),
             "branch": branch, "turn": rec["turn"], "category": call_cat[mid], "detail": None, "is_subagent": is_sub,
             "agent_kind": kind, "subagent_type": sub_type, "wake_source": rec["wake"]}
        r.update(u)
        for field, n in rec["web"].items():
            r[field] = max(r[field], n)
        return r

    out, by_id = [], {}
    current = st["seed_branch"] if is_sub else None
    advisors_of = {}
    for aid in advisor_ids:
        advisors_of.setdefault(messages[aid]["parent"], []).append(aid)
    for mid in order:
        rec = messages[mid]
        current = rec["work_branch"] or current
        b = rec["branch"]
        if b in GENERIC_BRANCHES and current:
            b = current
        r = row(mid, rec, b)
        if call_cat[mid] == rules.default:
            r["detail"] = rules.other_word(rec["calls"])
        out.append(r)
        by_id[mid] = r
        for aid in advisors_of.get(mid, ()):
            out.append(row(aid, messages[aid], b))

    for c in st["compactions"]:
        if not c["model"]:
            continue
        usage = usage_numbers({"cache_read_input_tokens": c["pre"], "output_tokens": c.get("summary") or c["post"]})
        crow = {"message_id": c["message_id"], "session_id": sid, "ts": c["ts"], "model": c["model"], "project": project_of(c["cwd"]),
                "branch": c["branch"], "turn": c["turn"], "category": "compaction", "detail": None, "is_subagent": is_sub,
                "agent_kind": kind, "subagent_type": sub_type, "wake_source": "system"}
        crow.update(usage)
        out.append(crow)
        src = by_id.get(c["after"])
        if src and src["cache_write_tokens"]:
            rb = dict(src, message_id="compact-rebuild:" + c["message_id"][len("compact:"):], category="compaction", detail=None)
            for k in ("input_tokens", "output_tokens", "cache_read_tokens", "thinking_tokens", "web_search_requests", "web_fetch_requests"):
                rb[k] = 0
            for k in ("cache_write_tokens", "cache_write_5m_tokens", "cache_write_1h_tokens"):
                src[k] = 0
            out.append(rb)

    stamps = [r["ts"] for r in out if r["ts"]]
    first_row = out[0]
    session = {
        "session_id": sid, "parent_session_id": parent, "project": first_row["project"], "branch": first_row["branch"],
        "first_ts": min(stamps) if stamps else None, "last_ts": max(stamps) if stamps else None,
        "is_subagent": is_sub, "agent_kind": kind, "subagent_type": sub_type,
        "category": rules.dominant([call_cat[m] for m in order]), "message_count": len(out) - len(advisor_ids),
        "tools": totals, "corrections": st["corrections"], "errors": st["tool_errors"], "interrupts": st["interrupts"],
        "rejections": st["rejections"], "wait_user_s": st["wait_user"], "wait_ci_s": st["wait_ci"], "issue": st["issue"],
    }
    if not is_sub:
        _add_session_manager(session, session_manager_record(session_id))
    result = {"messages": out, "turns": turns, "session": session}
    if with_chat:
        session["first_prompt"] = st["first_prompt"][:FIRST_PROMPT_MAX] if st["first_prompt"] else None
        session["title"] = session_title(st["custom"], st["ai"], st["issue"], (st["first_prompt"] or "")[:PROMPT_SCAN])
        result["chat"] = _chat_turns(st["chat"])
    return result


def _add_session_manager(session, rec):
    # keys parent/depth/name/model/outcome confirmed against the old plugin by the golden session-manager fixture
    if not rec:
        return
    session["sm_parent"] = rec.get("parent") or None
    if isinstance(rec.get("depth"), int) and not isinstance(rec["depth"], bool):
        session["sm_depth"] = rec["depth"]
    for src, dst in (("name", "sm_name"), ("model", "sm_model")):
        if isinstance(rec.get(src), str):
            session[dst] = rec[src]
    o = rec.get("outcome")
    if not isinstance(o, dict):
        return
    if o.get("state") in SM_END_STATES:
        session["sm_end_state"] = o["state"]
    if isinstance(o.get("endReason"), str):
        session["sm_end_reason"] = o["endReason"]
    if isinstance(o.get("toolCalls"), int) and not isinstance(o["toolCalls"], bool):
        session["sm_tool_calls"] = o["toolCalls"]
    if isinstance(o.get("prs"), list):
        session["sm_prs"] = [p for p in o["prs"] if isinstance(p, int) and not isinstance(p, bool)]
    if isinstance(o.get("at"), (int, float)) and not isinstance(o["at"], bool):
        session["sm_ended_at"] = o["at"]
