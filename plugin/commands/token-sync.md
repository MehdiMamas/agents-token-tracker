---
description: Upload all Claude Code token usage not yet sent to the Agent Token Tracker dashboard
allowed-tools: Bash
---

Run this command with the Bash tool (it can take a minute on the first run), then report the JSON summary line it prints: files changed, messages sent, and messages per project. If it fails, show the error and suggest checking `~/.claude-token-tracker/config.json`.

```
"__PYTHON__" "__TRACKER__" sync --all
```
