---
description: Turn chat upload on or off for the Agent Token Tracker dashboard (on by default when no argument is given)
argument-hint: "[on|off]"
allowed-tools: Bash
---

Run this command with the Bash tool. Replace the final `on` with `off` only if `$ARGUMENTS` is `off`. Then tell the user in one line whether Upload chats is now on or off, and that when on, only they can read their chats in the dashboard's session view (tool results, thinking, images and file contents are never sent). If it fails, show the error.

```
"__PYTHON__" "__TRACKER__" configure --share-chats on
```
