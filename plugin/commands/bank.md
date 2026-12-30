---
description: Set how many free limit resets you can still claim, for the Agent Token Tracker dashboard
allowed-tools: Bash
---

Ask the user how many free resets they can still claim (0 to 9) if they did not say, then run this command with the Bash tool, replacing `N` with that number, and report what it prints.

```
"__PYTHON__" "__TRACKER__" bank N
```
