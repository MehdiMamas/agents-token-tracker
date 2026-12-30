# Contributing

1. Fork the repo and make a branch from `main`.
2. Install: Node.js 22, Python 3.8+, then `corepack enable` and `pnpm install --frozen-lockfile`.
3. Make one change per pull request, with a test for it.
4. Run the checks below and open the pull request. Say what changed and why; for a visual change add before and after screenshots, with made-up data.

```sh
pnpm typecheck
pnpm lint
pnpm test                                          # dashboard, API and the npx command
python -m unittest discover -s plugin/tests        # the part that reads the logs
python -m unittest discover -s host/tests
```

To try your version as a user would get it: `node scripts/pack-npm.mjs`, then `npx -y -p ./out/agents-token-tracker-<version>.tgz agents-token-tracker`. That replaces the tracker you have on this computer; it makes a backup first.

## What to send how

- A bug or a wish: open an issue. A design change too, with a picture of what you mean.
- A change you made: open a pull request. For something large, open an issue first so that nobody builds it twice.

## How tools are found

The tracker looks at what is on the computer and reads that. There are no modes and nothing to pick: with one tool it shows that tool, with several it keeps them apart by account, and it says nothing about a tool that is not there. Changes must keep it so. Please do not add a version or a switch for one tool.

Each tool has a reader. All readers give the same rows, and everything after that (uploading, storing, the pages) works from those rows only.

## Adding a tool

1. `plugin/scripts/ctt_<tool>.py`: a subclass of `Reader` from `ctt_reader.py` with
   - `id` and `name`,
   - `home()`: the folder the tool keeps its files in; the tool counts as present when it exists,
   - `files()`: its log files,
   - `read(path, rules, resolve_project, with_chat)`: the rows of one log. The top of `ctt_reader.py` describes them, `ctt_codex.py` is an example.
   - If the tool can tell: `signed_in()` (the account's hash, name and plan) and `account_news()` (limits beyond the logs).
2. Add it to `READERS` in `plugin/scripts/tracker.py`.
3. Add one entry to `TOOLS` in `src/lib/tools.ts`, with a `prefix` of its own.
4. Add its models' prices to `src/lib/pricing.ts`.
5. Tests: a made-up log in `plugin/tests/test_readers.py`, where `check()` must find nothing wrong with your rows.

What a row must keep to: each `message_id` starts with your tool's id and stays the same each time the log is read, so nothing is counted twice; input, cached input and cache writes are counted apart; `used_pct` is always how much is used, also when the tool itself shows what is left; account ids leave the computer only as a hash, and commands, paths and tool output never do.

## Rules

- Never put real usage, account names, emails, keys or computer names in code, tests, issues or screenshots.
- `plugin/` uses Python's standard library only, so that it installs anywhere.
- After a change in `plugin/`: raise `version` in `plugin/.claude-plugin/plugin.json`, add a line to `plugin-changelog.json` and run `pnpm gen --record`.
- A model without a listed price has no price. Add prices to `src/lib/pricing.ts` with the address of the official page.
- `AGENTS.md` describes the code for people and coding agents.

By contributing you agree that your work is under the MIT license.
