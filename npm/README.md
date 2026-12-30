# Agent Token Tracker

Your own dashboard of Claude Code and Codex usage: tokens, estimated cost, and your 5-hour and weekly limits, per project, model and computer. Everything is stored on your computer. No account, no server to rent.

## Set up

You need [Node.js](https://nodejs.org) 20.9 or newer, [Python](https://www.python.org/downloads/) 3.8 or newer, and Claude Code or Codex (or both). macOS and Windows; Linux should work but has not been tested.

```sh
npx agents-token-tracker
```

It opens the dashboard, reads all the usage Claude Code and Codex still have on this computer, says how much it found, and starts by itself when you log in. Run the same command again to repair it. It keeps itself up to date (see Updates).

## Commands

| Command | What it does |
| --- | --- |
| `npx agents-token-tracker open` | opens the dashboard |
| `npx agents-token-tracker status` | what is running, how much is stored, whether an update is out |
| `npx agents-token-tracker summary [file]` | writes one page with your Codex use per month, model, project and day, to send to someone; `--no-projects` leaves the project names out |
| `npx agents-token-tracker backup [file]` | saves the built-in dashboard data to one compressed file |
| `npx agents-token-tracker restore <file>` | replaces the dashboard data from a backup, then adds what is newer from this computer's logs |
| `npx agents-token-tracker stop`, `start` | until the next login, or now |
| `npx agents-token-tracker uninstall` | puts Claude Code's settings back; keeps your data unless you add `--delete-data` |

Setup options: `--no-tray` (no menu bar or tray icon), `--no-statusline`, `--pc NAME`, `--port N`, `--keep-logs`, `--yes`.

`--no-tray` and `--no-statusline` are remembered: running `npx agents-token-tracker` again brings neither back. To get the tray icon after all:

```sh
python3 "$HOME/.claude-token-tracker/marketplace/plugin/scripts/tracker.py" tray-setup --enable
```

To get the status line, run this and then `npx agents-token-tracker` again:

```sh
python3 "$HOME/.claude-token-tracker/marketplace/plugin/scripts/tracker.py" configure --statusline on
```

On Windows run them in PowerShell, with `python` in place of `python3`.

## View the dashboard on a phone

If your phone already has a trusted HTTPS connection to your dashboard, open the owner’s account menu and choose **View-only access** → **Create view key**. Enter the key in the sign-in form on the phone. The dashboard shows it once. Keep it private and out of links. Creating a key leaves the network, startup and upload settings unchanged.

The phone can see the owner’s usage, account details, project and computer names. It cannot read uploaded chats or prompt previews, make changes, upload, export, download backups or manage keys.

Choose **Forget key** on the phone to sign out that browser. Choose **Revoke key** in the owner’s menu to end access for all browsers using it on their next request. Data already displayed can still be seen. You can then create another key.

## Backups

**Keep backups private.** The built-in database backup contains usage history, project and computer names, account email addresses, sign-in key hashes and any chats you uploaded. The tracker compresses the file without encrypting it.

The backup leaves out the dashboard cache, temporary sign-in codes, view keys, view sessions and database schema version. It does not copy the app, settings files, the original sign-in key or the logs on your computer.

By default, backups go in `~/.claude-token-tracker/server/backups`. After a successful automatic update, the tracker keeps the newest three `before-auto-update-*` files there. You manage the other files, including manual backups and copies made before manual updates and restores.

A copy on the same disk is lost if the disk fails. Use `npx agents-token-tracker backup <file>` to save a copy on a separate, protected drive. If you use your own database, use its backup tools.

## When something is wrong

- **It does not start**: run `npx agents-token-tracker` again. That replaces the app and keeps your data: it makes a backup first, or copies the database folder when the old app can no longer make one.
- **Another program uses its port**: `npx agents-token-tracker --port 47700` moves it. If you share it, the command prints what to change in Tailscale.
- **The database is damaged**: `npx agents-token-tracker restore <file>` loads a backup into a new database and keeps the damaged one. Backups from before each update and each restore are in `~/.claude-token-tracker/server/backups`.

After a restore, this computer sends its usage again, so what is newer than the backup comes back as far as Claude Code still has it; the readings of your limits and of power use from that time do not, as each is sent only once. On a new computer it first asks whether this is one of the computers in the backup (or say so with `--pc NAME`), as usage under two names counts twice. Other computers that send to this one have to send again as well; the command for that is printed.

## Updates

The dashboard looks for a new version on npm every 6 hours and sets it up by itself. It saves a [backup](#backups) first, and if the new version does not start, the one before comes back. Your history, settings, key and the link to your other computers stay as they are. Computers that joined get their part from the main one.

`npx agents-token-tracker@latest --no-auto-update` updates once and then leaves it to you; `--auto-update` turns it on again. A copy that was set up from a file does not update itself: run `npx agents-token-tracker@latest` once to change that.

## Several computers, one dashboard

Install [Tailscale](https://tailscale.com/download) on each one and sign in to the same account. Then, on the main one:

```sh
npx agents-token-tracker share
```

It opens the dashboard's port to your own Tailscale devices only. With another https address that reaches this computer, add it: `share https://my-pc.example.com`.

It prints the command and the key for the other computers. Each one that joins sends its whole usage history to the main one (not its chats, unless "Upload chats" is turned on there). While the main one is off, the others keep their usage and send it later. Claude Code deletes its own logs after 30 days, so usage that waits longer than that is lost unless you said yes to keeping them longer.

`npx agents-token-tracker share --off` ends it: the key is replaced, so no other computer can open the dashboard any more, and the way through Tailscale is closed.

## What it stores

Counts, model names, tool names, project names, git branches, the GitHub issue that a session's first prompt names, session ids and times, and the email and name of the Claude account in use. Also the names of the programs that use the most power on this computer, with an estimate of how much. From Codex, when it is on this computer: the same counts, names and times as for Claude, its limits, the account's tokens per day as OpenAI counts them (asked through Codex's own sign-in, which the tracker never reads or sends), and the email, name and plan of the ChatGPT account, never chat text (off with `tracker.py configure --codex off`). No prompts, replies, code or file contents, unless you turn on "Upload chats" in the tray menu.

The dashboard only listens on this computer. Without `share` it asks for no password and trusts whoever reaches it on `127.0.0.1`, so anyone who can log in to this computer could open it.

Never put a plain port forward in front of it, such as `tailscale serve --tcp` or `ssh -R`: everyone at the other end would get in without a key. To reach it from elsewhere, use `share` and only the command it prints.

Outside connections: Anthropic, to read your current limits with Claude Code's own sign-in; PyPI, once, for the tray icon; npm, every 6 hours and when you run `status`, to see whether there is a newer version (not with `--no-auto-update`, except for `status`).

## What it changes

- `~/.claude/settings.json`: adds the plugin and a status line. Your own status line still runs, and `uninstall` puts it back.
- `~/.claude-token-tracker`: the app, the database and your settings.
- One login entry for the dashboard and one for the tray icon.

It uses about 150 to 250 MB of memory.

MIT license. The package includes Next.js, React, node-postgres and [PGlite](https://pglite.dev), each under its own license.
