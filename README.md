# Agent Token Tracker

Your own dashboard of Claude Code and Codex usage: tokens, estimated cost, and your 5-hour and weekly limits, per project, model and computer. Everything is stored on your computer. No account, no server to rent.

```sh
npx agents-token-tracker
```

Setup, commands, several computers and what is stored: [npm/README.md](npm/README.md).

## Using the dashboard

- **Overview** shows one detected account at a time. Choose a week window and use the arrows to compare earlier weeks. Chart settings switch between hours and days, individual intervals and a running total. Select an interval to see its sessions. Model mix shows the counts for each model.
- **History** searches the selected range by project, device or model. Open a session for its token breakdown. Output already includes reasoning. The dashboard owner can export every matching session as CSV, including project and device names. Keep this file private. It omits titles, prompts and chats.
- **Devices** shows the last recorded activity for each computer. A usage upload tells you when the tracker received data. A limit reading tells you when the tool measured it.
- **Sources** lists tools that have reported usage or limits. Expand a device count to check its timestamps. Devices and Sources cover all dates and accounts visible to you.

For ranges up to seven days, the second graph shows recorded limit readings. Codex shows the percentage left and Claude Code shows the percentage used. A gap means the tracker has no reading for that interval. Dollar amounts are estimates at API list prices. An unknown model shows “no price” and a total that includes unpriced tokens is partial.

## How it fits together

- `plugin/`: reads the logs Claude Code and Codex already keep, and sends counts to the dashboard. Python 3.8+, standard library only.
- `src/`: the dashboard (Next.js) and its API.
- `npm/`: the `npx agents-token-tracker` command: a built-in PostgreSQL (PGlite), the background service, backups and updates.
- `host/`: the same dashboard on a PostgreSQL server of your own, for a PC that is always on.

## Contributing

Pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). For a security problem see [SECURITY.md](SECURITY.md).

MIT license.
