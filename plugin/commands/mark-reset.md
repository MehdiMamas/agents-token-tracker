---
description: Tell the Agent Token Tracker dashboard that your weekly Claude limit was just reset
allowed-tools: Bash
---

Run this command with the Bash tool, then report what it prints. To mark a reset that happened earlier, add `--at` with an ISO time from the last 7 days. If it says to sign in to Claude, tell the user to sign in and run it again.

```
"__PYTHON__" "__TRACKER__" mark-reset
```
