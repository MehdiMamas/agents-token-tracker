import { cookies, headers } from "next/headers";
import { Frame } from "@/components/shell/frame";
import { redirect } from "next/navigation";
import changelog from "../../../plugin-changelog.json";
import bundle from "@/generated/plugin-bundle.json";
import { COOKIE, isViewCredential } from "@/lib/auth";
import { isLocal } from "@/lib/local";
import { siteOf } from "@/lib/route";
import { InstallCommands } from "./install-commands";

export const dynamic = "force-dynamic";

const p = "text-sm leading-6 text-muted-foreground";
const code = "break-words rounded-[4px] px-[5px] py-px font-[ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace] text-[0.9em]";
const h2 = "mb-2.5 mt-7 border-t pt-5 text-lg font-semibold tracking-tight";
const Code = ({ children }: { children: React.ReactNode }) => <code className={code}>{children}</code>;

export default async function Install() {
  if (isLocal()) redirect("/"); // the npm package installs and updates the plugin itself
  const key = decodeURIComponent((await cookies()).get(COOKIE)?.value ?? "");
  if (isViewCredential(key)) redirect("/");
  const origin = siteOf(await headers());
  return (
    <>
      <Frame back />
      <main className="frame max-w-4xl space-y-5 py-8">
        <h1 className="page-heading">Install the tracker plugin</h1>
        <article className="panel p-5 sm:p-7">
          <p className={p}>
            Current plugin version <strong>{bundle.version}</strong>. You need Python 3.8+. The tracker finds the tools on the computer by itself (Claude Code, Codex). From 1.2.0 on, an installed plugin updates itself: when a session starts (at most every 30 minutes) it checks for a newer version and installs it in the background; it takes effect in your next session.
          </p>
          <h2 className={h2}>Accounts</h2>
          <p className={p}>
            Usage and limits are tracked per account. The plugin sends the email and name of the account each tool is logged in to with each upload; the dashboard shows one account at a time (pick it at the top) and its limits only count that account. If a tool is not logged in, its uploads go to an &quot;unknown&quot; account.
          </p>
          <h2 className={h2}>Tray icon</h2>
          <p className={p}>
            From 1.6.0 the installer (and the first update after it) adds a tray icon on Windows and a menu-bar icon on macOS. It is a plain Python script run from its own venv at <Code>~/.claude-token-tracker/venv</Code>, not a compiled or signed program. Click it, or choose <strong>Open dashboard</strong>, to open this dashboard already signed in; the menu also has <strong>Sync now</strong>, <strong>Pause tracking</strong>, <strong>Start at login</strong>, <strong>Check for updates</strong> and <strong>Quit tray</strong>. Where Claude Code is connected, tracking goes on after you quit the tray; elsewhere the tray is what sends the usage.
          </p>
          <ul>
            <li>Start at login: on by default. Turn it off with the menu check item (or delete the Startup shortcut on Windows, the <Code>com.mehdimamas.claude-token-tracker.tray</Code> LaunchAgent on macOS). Updates never turn it back on.</li>
            <li>Launch it by hand: Windows Start Menu → “Agent Token Tracker”; macOS <Code>~/Applications/Agent Token Tracker.app</Code> (Spotlight or Launchpad). Launching it while it already runs just opens the dashboard.</li>
            <li>Never install it: add <Code>--no-tray</Code> to the install command, or run <Code>tracker.py tray-setup --no-tray</Code> later.</li>
          </ul>
          <section>
            <h2 className={h2}>Commands</h2>
            <InstallCommands initialKey={key} origin={origin} />
            <p className={p}>
              On Windows, if <Code>python</Code> opens the Microsoft Store, install Python from python.org or use <Code>py install.py --key …</Code>. Copy always copies the real key, even while it is hidden. Then restart Claude Code, or run <Code>/reload-plugins</Code> in open sessions.
            </p>
            <p className={p}>
              Update by hand: <Code>python3 ~/.claude-token-tracker/marketplace/plugin/scripts/tracker.py update</Code>. Turn automatic updates off with <Code>--no-auto-update</Code> when installing.
            </p>
          </section>
          <h2 className={h2}>Changelog</h2>
          {changelog.map((c) => (
            <section key={c.version}>
              <h3 className="mb-1 mt-4 text-[15px] font-normal">{c.version} <span className="ml-2">{c.date}</span></h3>
              <ul className={`pl-5 ${p}`}>{c.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </section>
          ))}
        </article>
      </main>
    </>
  );
}
