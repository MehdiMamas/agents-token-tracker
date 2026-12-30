"""Call categories: splits shell commands, reads categories.json and names the category of each tool call."""
import json
import os
import re

RULES_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "categories.json")

_HEREDOC = re.compile(r"<<-?\s*['\"]?\w+")
_QUOTED = re.compile(r"(['\"]).*?\1")
_REDIRECT_SAFE = re.compile(r"\d*>&\d+|\d*>>?\s*(?:/dev/null|NUL)\b", re.I)
_REDIRECT_TARGET = re.compile(r"(?<![>&\d])\d*>>?\s*([^\s|;&<>]+)")
_ASSIGNMENTS = re.compile(r"(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s*)+")
_LEADING_FLAGS = re.compile(r"^(?:-\S*\s*)+")
_SCRATCH_DIR = re.compile(r"(^|/)(tmp|temp|scratchpad)(/|$)", re.I)
_SED_INPLACE = re.compile(r"\s-\w*i")
_FIND_ACTION = re.compile(r"\s-(?:delete|exec|execdir|ok)\b")
_NOT_WORD = re.compile(r"[^\w.+-]")
# What can hold a password in a command: a heredoc, quoted text (PowerShell's @' too), a comment, a list, what ${ } and $( ) give.
_HEREDOC_BODY = re.compile(r"(?<!<)<<(?!<)[^\n]*\n.*", re.S)
_TEXT = re.compile(r"@(['\"])\n.*?\n\1@|\$?'[^']*'|\$?\"(?:\\.|[^\"\\])*\"|`[^`]*`|\\[\s'\"`#]|(?:(?<=\s)|^)#[^\n]*", re.S)
_NESTED = re.compile(r"(?:=\$?|\$)\([^()]*(?:\([^()]*\)[^()]*)*\)|\$\{[^{}]*\}")
_UNCLEAR = re.compile(r"['\"`]|[=$]\(|\$\{")
_PROGRAM = re.compile(r"\$?[\w./\\:~+-]*")
_WRITERS = frozenset(("cat", "echo", "printf", "tee"))


def tool_key(name):
    """Group MCP tools by server: mcp__server__tool -> mcp__server."""
    if isinstance(name, str) and name.startswith("mcp__"):
        parts = name.split("__")
        if len(parts) > 1 and parts[1]:
            return "mcp__" + parts[1]
    return name


def split_segments(command):
    """Split a shell command at unquoted ; newline | && (a heredoc body is dropped)."""
    m = _HEREDOC.search(command)
    if m:
        nl = command.find("\n", m.end())
        if nl >= 0:
            command = command[:nl]
    parts, cur, quote, i, n = [], [], None, 0, len(command)
    while i < n:
        ch = command[i]
        if ch == "\\" and quote != "'" and i + 1 < n:
            cur.append(command[i:i + 2])
            i += 2
            continue
        if quote:
            if ch == quote:
                quote = None
        elif ch in "'\"":
            quote = ch
        elif ch in ";\n|" or (ch == "&" and command[i + 1:i + 2] == "&"):
            parts.append("".join(cur))
            cur = []
            i += 2 if ch == "&" else 1
            continue
        cur.append(ch)
        i += 1
    parts.append("".join(cur))
    return [p.strip() for p in parts if p.strip()]


def _writes_file(seg):
    return ">" in _REDIRECT_SAFE.sub("", _QUOTED.sub("", seg))


def is_scratch_path(path):
    if not isinstance(path, str) or not path.strip():
        return False
    return bool(_SCRATCH_DIR.search(path.strip().strip("'\"").replace("\\", "/")))


def clean_word(word):
    if not isinstance(word, str):
        return None
    w = re.split(r"[/\\]", word.strip("'\"(){}`$"))[-1]
    return _NOT_WORD.sub("", w)[:40] or None


def without_values(command):
    """The command without everything that can hold a value, or None when that is not clear."""
    s, before = _TEXT.sub("%", _HEREDOC_BODY.sub("", command)), None
    while s != before:
        s, before = _NESTED.sub("%", s), s
    return None if _UNCLEAR.search(s) else s


def _normalize(seg):
    """Drop leading ( { and flag words, reduce the first word to its bare name, keep the arguments."""
    s = _LEADING_FLAGS.sub("", seg.lstrip("({ \t"))
    m = re.match(r"(\S+)(.*)", s, re.S)
    if not m:
        return ""
    first, rest = m.group(1).strip("'\""), m.group(2)
    if "=" not in first:
        first = re.split(r"[/\\]", first)[-1]
    return first + rest


def _write_targets(seg, word):
    s = re.sub(r"(>>?\s*)(['\"])(.*?)\2", lambda m: m.group(1) + m.group(3).replace(" ", ""), seg)
    s = _QUOTED.sub("Q", s)
    targets = _REDIRECT_TARGET.findall(s)
    if word == "tee":
        targets += [a for a in s.split()[1:] if not a.startswith("-")]
    elif word == "sed" and not targets:
        targets = [seg.split()[-1].strip("'\"")]
    return targets


class Rules:
    def __init__(self, data):
        self.version = data.get("version", 1)
        self.labels = data.get("labels", {})
        self.priority = list(data.get("priority", []))
        self.planning = data.get("planning", "planning")
        self.default = data.get("default", "other")
        tools = data.get("tools", {})
        deleg = tools.get("delegation", {})
        self.delegation_names = set(deleg.get("names", []))
        self.delegation_prefixes = tuple(deleg.get("prefixes", []))
        self.delegation_suffixes = tuple(deleg.get("suffixes", []))
        self.build_tools = set(tools.get("build", []))
        self.lookup_tools = set(tools.get("lookup", []))
        self.shell_tools = set(tools.get("shell", []))
        self.extra_tools = {c: set(v) for c, v in tools.items() if c in self.priority and isinstance(v, list) and c not in ("build", "lookup")}
        self.extra_prefixes = {c: tuple(v.get("prefixes", [])) for c, v in tools.items() if isinstance(v, dict) and c != "delegation"}
        sh = data.get("shell", {})
        self.poll = re.compile(sh["poll"], re.I) if sh.get("poll") else None
        self.wrappers = re.compile(sh["wrappers"]) if sh.get("wrappers") else None
        self.segments = [(r["category"], re.compile(r["pattern"], re.I)) for r in sh.get("segments", [])]
        self.read_commands = set(sh.get("read_commands", []))
        self.read_commands_with = sh.get("read_commands_with", {})
        self.neutral = set(sh.get("neutral_commands", []))

    def _rank(self, cat):
        return self.priority.index(cat) if cat in self.priority else len(self.priority)

    def _unwrap(self, seg):
        s = _normalize(seg)
        if self.wrappers:
            s = _normalize(self.wrappers.sub("", s))
        return s

    def _segment(self, seg):
        """Category of one shell segment, or None when it carries no signal."""
        s = self._unwrap(seg)
        if not s or _ASSIGNMENTS.fullmatch(s):
            return None
        word = s.split(None, 1)[0]
        if word == "xargs":
            rest = re.sub(r"^xargs\s+(?:-\S+\s+)*", "", s)
            return self._segment(rest) if rest != s and rest.strip() else None
        for cat, rx in self.segments:
            if rx.search(s):
                return cat
        if word == "tee" or (word in _WRITERS and _writes_file(s)) or (word == "sed" and _SED_INPLACE.search(s)):
            targets = _write_targets(s, word)
            return "scratch" if targets and all(is_scratch_path(t) for t in targets) else "build"
        if word in self.neutral:
            return None
        need = self.read_commands_with.get(word)
        reads = (word in self.read_commands and not (word == "find" and _FIND_ACTION.search(s))) or (
            need is not None and need in s.split() and not _SED_INPLACE.search(s))
        if reads and not _writes_file(s):
            return "lookup"
        return self.default

    def shell_category(self, command):
        if not isinstance(command, str) or not command.strip():
            return self.default
        if self.poll and self.poll.search(command):
            return "ci-wait"
        cats = [c for c in map(self._segment, split_segments(command)) if c]
        if not cats:
            return self.default
        best = min(cats, key=self._rank)
        if best == "lookup" and any(c != "lookup" for c in cats):
            return self.default
        return best

    def tool_category(self, name, cmd=None):
        name = name or ""
        if name in self.delegation_names or name.startswith(self.delegation_prefixes) or name.endswith(self.delegation_suffixes):
            return "delegation"
        if name in self.build_tools:
            return "scratch" if is_scratch_path(cmd) else "build"
        if name in self.lookup_tools:
            return "lookup"
        if name in self.shell_tools:
            return self.shell_category(cmd)
        for cat, names in self.extra_tools.items():
            if name in names:
                return cat
        for cat, prefixes in self.extra_prefixes.items():
            if prefixes and name.startswith(prefixes):
                return cat
        return self.default

    def other_word(self, calls):
        """One sanitized word naming the first call that landed in the default category.

        It is uploaded, so it is never a value, which can be a password: only what still starts a command once those are out."""
        for name, cmd in calls:
            if self.tool_category(name, cmd) != self.default:
                continue
            if name not in self.shell_tools:
                return clean_word(name)
            segs = split_segments(cmd) if isinstance(cmd, str) else []
            if not segs:
                return None
            word = self._program(next((s for s in segs if self._segment(s) == self.default), segs[0]))
            return word if word in map(self._program, split_segments(without_values(cmd) or "")) else None
        return None

    def _program(self, seg):
        return clean_word(_PROGRAM.match(self._unwrap(_TEXT.sub("%", seg))).group())

    def classify(self, calls):
        if not calls:
            return self.planning
        return min((self.tool_category(n, c) for n, c in calls), key=self._rank)

    def dominant(self, cats):
        if not cats:
            return self.planning
        counts = {}
        for c in cats:
            counts[c] = counts.get(c, 0) + 1
        return min(counts, key=lambda c: (-counts[c], self._rank(c)))


def load_rules(path=None):
    with open(path or RULES_PATH, encoding="utf-8") as f:
        return Rules(json.load(f))
