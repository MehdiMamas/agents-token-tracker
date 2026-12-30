# AGENTS.md

## What it is
Shown to people as "Agent Token Tracker" (Claude Code and Codex). The repo, data folder `~/.claude-token-tracker`, plugin id and login item ids keep the old name: changing them breaks updates. A dashboard (Next.js, PostgreSQL) of Claude Code and Codex token usage per computer, project, task category and model, plus a plugin (`plugin/`, Python 3 standard library only) that sends the counts. `npm/README.md` says what is stored.

## Setup
- `pnpm install --frozen-lockfile`. Without a database the pages show an unavailable state; tests use PGlite and need none. Env vars for a server of your own: `DATABASE_URL`, `DATABASE_CA` (PEM), `TRACKER_KEYS`.
- Plugin install on a machine: `python3 install.py --key <key>` (Python 3.8+).

## Commands
- `pnpm dev`, `pnpm build`, `pnpm start`. `dev`, `build` and `typecheck` first run `scripts/gen-bundle.mjs` (`pnpm gen`).
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (vitest, `tests/`), `pnpm test:py` (plugin unit tests).

## Where things live
- Dashboard routes are `/` (Overview), `/history`, `/devices` and `/sources` under `src/app/(dash)`. Components live in `src/components/usage` and `src/components/shell`. See `src/lib/tabs.ts` for navigation. Old `/spend`, `/machines` and `/quality` URLs redirect in `src/app/(legacy)` before the dashboard checks for accounts. Earlier aliases live in `next.config.ts`.
- `src/app`: pages and API routes. `src/lib`: data, SQL, categories, limits, pricing and ingest logic. `src/components`, `src/hooks`: UI.
- `plugin/`: the uploader (`scripts/tracker.py`, `ctt_parser.py`, `statusline.py`, `tray.py`, `hooks/hooks.json`, `commands/`, `tests/`). `plugin-changelog.json` and `plugin-release.json` drive plugin releases.
- Tools (Claude Code, Codex): one reader per tool, one row format from all (`plugin/scripts/ctt_reader.py` describes and checks it; list `READERS` in `tracker.py`). Which tools run is detected on every sync; there is no mode or setting to pick, and a tool that is not on the computer is not mentioned. Claude Code is sent by `sync()`, which compares each row because older rows can change; every other tool by `push_logs()`. On the server `src/lib/tools.ts` holds one entry per tool and everything that differs between them; ask `toolOf(account)` or `useDash().tool`, never a tool's name.
- Uploads of the other tools: `src/lib/tool-logs.ts` (route `/api/ingest/logs`; Codex keeps its older `/api/ingest/codex-sessions`). Rows share Claude's tables under an account id that starts with the tool's `prefix`, so every page works for a picked account; "all" or no account in SQL means Claude accounts only (`src/lib/account-sql.ts`).
- Codex: `plugin/scripts/ctt_codex.py` reads the logs (raise `READER` to have every log sent again). Codex limits show "% left", Claude's "% used". ChatGPT cloud tasks leave no log on any computer: `Codex.account_news` asks `codex app-server` every 5 minutes for the account's limits and its tokens per UTC day (table `codex_days`); those tokens have no model, cost or session and are never added to the other figures.
- Codex windows: an unused window's reset time is "now + 7 days" and moves with every reading, so a move after 0% is a reset only when the logs show use (`realResets` in `src/lib/limits.ts`). The Week view always covers the whole week; `period` opens one limit window of it. Charts name exact models (`src/lib/model-names.ts`), not families. Raise `CARD_FORMAT` (`src/lib/card-cache.ts`) when a stored answer changes shape.
- Prices: `src/lib/pricing.ts`, exact model names only, with source URLs. An unlisted model has no price (shown as "no price"), never a similar model's. After a change run `POST /api/recompute`.
- `host/`: `tt_host.py` runs the app and PostgreSQL on one PC (tests: `python -m unittest discover -s host/tests`); `scripts/host-package.mjs` packs the `TT_STANDALONE=1` build for it.
- `npm/`: the `npx agents-token-tracker` package (`scripts/pack-npm.mjs` builds it, publishes nothing). `npm/app/update.mjs` looks on npm every 6 hours and runs the new version's own setup through npx; only for a copy that came from npm, never from a file (the name could be someone else's). Tests: `tests/npm-cli.test.ts` (not on Windows), `tests/npm-update.test.ts` (real npx, local registry).
- Limit windows: tables `limit_resets` (scheduled, early and manual resets) and `limit_banks` (claimable resets left, 0-9); math in `src/lib/limit-math.ts`, SQL in `src/lib/limits.ts`; resets also carry `dismissed`, `took_bank`, `upgraded_from_scheduled` (a removed reset stays as a dismissed row so detection does not bring it back; detectResets also finds a confirmed big drop from stored readings); routes `/api/limit-windows` (read, incl. `resets`) and `/api/limit-reset` (GET bank, POST mark, PUT bank count, DELETE ?at removes an early or manual reset); plugin commands `tracker.py mark-reset [--at ISO]` and `tracker.py bank N`.


## Gotchas
- Tracker keys are the only login; never commit or log them.
- The plugin must stay standard-library-only Python so it installs without dependencies.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
