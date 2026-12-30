import { cookies, headers } from "next/headers";
import m from "@/components/shell/management.module.css";
import s from "@/components/usage/usage.module.css";
import { Frame } from "@/components/shell/frame";
import { redirect } from "next/navigation";
import changelog from "../../../plugin-changelog.json";
import bundle from "@/generated/plugin-bundle.json";
import { COOKIE, isViewCredential } from "@/lib/auth";
import { isLocal } from "@/lib/local";
import { siteOf } from "@/lib/route";
import { InstallCommands } from "./install-commands";

export const dynamic = "force-dynamic";

const Code = ({ children }: { children: React.ReactNode }) => <code className={m.inline}>{children}</code>;

export default async function Install() {
  if (isLocal()) redirect("/"); // the npm package installs and updates the plugin itself
  const key = decodeURIComponent((await cookies()).get(COOKIE)?.value ?? "");
  if (isViewCredential(key)) redirect("/");
  const origin = siteOf(await headers());
  return (
    <>
      <Frame back />
      <main className={"frame " + m.page}>
        <header>
          <h1 className="page-heading">Install the tracker plugin</h1>
          <p className={m.lead}>Version {bundle.version} · Python 3.8 or later · Detects Claude Code and Codex automatically</p>
        </header>
        <div className={m.install}>
          <section className={s.card + " " + s.pad + " " + m.stack}>
            <div>
              <h2>Install or update</h2>
              <p className={s.muted}>Your browser fills in the key. Run the command for your operating system.</p>
            </div>
            <InstallCommands initialKey={key} origin={origin} />
            <p className={s.muted}>If Windows opens Microsoft Store, install Python from python.org or use <Code>py install.py --key …</Code>. For Claude Code, restart it or run <Code>/reload-plugins</Code> in open sessions.</p>
          </section>
          <aside className={s.card + " " + s.pad + " " + m.guide}>
            <section>
              <h2>Accounts</h2>
              <p>Each upload includes the signed-in account’s name and email. A signed-out tool reports an unknown account. Pick one account at the top of Overview to see its usage and limits.</p>
            </section>
            <section>
              <h2>Tray and sign-in</h2>
              <p>The Windows tray or macOS menu bar icon starts at login by default. Open the dashboard signed in, sync, pause tracking or check for updates from its menu.</p>
              <p>Turn off <strong>Start at login</strong> in that menu. Updates preserve the choice. To skip the tray, add <Code>--no-tray</Code> to the install command. The Claude Code plugin can keep sending usage after you quit the tray. On other setups, the tray sends the usage.</p>
              <details>
                <summary>Launch or remove the tray</summary>
                <p>Open Agent Token Tracker from the Windows Start menu or <Code>~/Applications/Agent Token Tracker.app</Code> on macOS. Reopening it brings up the dashboard.</p>
                <p>The tray runs a Python script from <Code>~/.claude-token-tracker/venv</Code> without a signed binary. To remove it later, run <Code>tracker.py tray-setup --no-tray</Code>.</p>
              </details>
            </section>
            <section>
              <h2>Plugin updates</h2>
              <p>At session start, the plugin checks for updates at most once every 30 minutes. Background updates apply to the next session. Add <Code>--no-auto-update</Code> when installing to turn them off.</p>
              <details>
                <summary>Update manually</summary>
                <p><Code>python3 ~/.claude-token-tracker/marketplace/plugin/scripts/tracker.py update</Code></p>
              </details>
            </section>
          </aside>
        </div>
        <details className={s.card + " " + s.pad + " " + m.guide}>
          <summary>Changelog</summary>
          {changelog.map((c) => (
            <section key={c.version}>
              <h3>{c.version} · {c.date}</h3>
              <ul>{c.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </section>
          ))}
        </details>
      </main>
    </>
  );
}
