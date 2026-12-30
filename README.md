# Agent Token Tracker

Your own dashboard of Claude Code and Codex usage: tokens, estimated cost, and your 5-hour and weekly limits, per project, model and computer. Everything is stored on your computer. No account, no server to rent.

```sh
npx agents-token-tracker
```

Setup, commands, several computers and what is stored: [npm/README.md](npm/README.md).

## How it fits together

- `plugin/`: reads the logs Claude Code and Codex already keep, and sends counts to the dashboard. Python 3.8+, standard library only.
- `src/`: the dashboard (Next.js) and its API.
- `npm/`: the `npx agents-token-tracker` command: a built-in PostgreSQL (PGlite), the background service, backups and updates.
- `host/`: the same dashboard on a PostgreSQL server of your own, for a PC that is always on.

## Contributing

Pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). For a security problem see [SECURITY.md](SECURITY.md).

MIT license.
