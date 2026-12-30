"use client";
import m from "@/components/shell/management.module.css";
import { useState } from "react";

const btn = "min-h-9 rounded-lg border bg-card px-3 text-sm font-medium hover:bg-muted";
const MASK = "••••••••";

/** The commands text per OS: the key is masked as eight bullets until revealed. */
export const commands = (key: string, origin: string, windows: boolean) => windows
  ? `cd $HOME\\Downloads\ncurl.exe -fsS -H "Authorization: Bearer ${key}" ${origin}/api/installer -o install.py\npython install.py --key ${key}`
  : `cd ~/Downloads\ncurl -fsS -H "Authorization: Bearer ${key}" ${origin}/api/installer -o install.py\npython3 install.py --key ${key}`;

function Block({ title, windows, k, shown, origin }: { title: string; windows: boolean; k: string; shown: boolean; origin: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(commands(k || "<your key>", origin, windows)); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked: the text is selectable */ }
  };
  return (
    <div className={m.command}>
      <div className="flex items-center justify-between border-b px-3 py-2 text-sm leading-[1.5]">
        <h3>{title}</h3>
        <button type="button" className={btn} onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre>{commands(shown ? k || "<your key>" : MASK, origin, windows)}</pre>
    </div>
  );
}

export function InstallCommands({ initialKey, origin }: { initialKey: string; origin: string }) {
  const [key, setKey] = useState(initialKey);
  const [shown, setShown] = useState(false);
  // shortcut: "Forget key" signs this browser out like the menu item and empties the field; golden settles whether the old page stayed put.
  const forget = async () => { try { await fetch("/api/logout", { method: "POST", redirect: "manual" }); } catch { /* the field is cleared anyway */ } setKey(""); };
  return (
    <>
      <div className={m.key}>
        <label htmlFor="install-key">Your tracker key</label>
        <input id="install-key" className={m.field} type={shown ? "text" : "password"} placeholder="paste your key" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value.trim())} />
        <button type="button" className={btn} onClick={() => setShown((s) => !s)}>{shown ? "Hide key" : "Reveal key"}</button>
        <button type="button" className={btn} onClick={forget}>Forget key</button>
      </div>
      <p className={m.notice}>Copy includes your key even when it is hidden. Only paste the command into a terminal on a computer you trust.</p>
      <Block title="macOS / Linux (Terminal)" windows={false} k={key} shown={shown} origin={origin} />
      <Block title="Windows (PowerShell)" windows k={key} shown={shown} origin={origin} />
    </>
  );
}
