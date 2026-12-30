"use client";
import { useState } from "react";

const btn = "rounded-md border px-3 py-1.5 text-sm leading-[1.5]";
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
    <div className="my-3 min-w-0 max-w-full rounded-lg border">
      <div className="flex items-center justify-between border-b px-3 py-2 text-sm leading-[1.5]">
        <span>{title}</span>
        <button type="button" className={btn} onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre className="overflow-x-auto p-3 font-[ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace] text-[13px] leading-[1.5]">{commands(shown ? k || "<your key>" : MASK, origin, windows)}</pre>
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
      <label className="mb-3 flex flex-wrap items-center gap-2 text-sm leading-[1.5]">
        <span className="w-full">Your tracker key (filled in from this browser; used in the commands below)</span>
        <input className="min-w-64 flex-1 rounded-md border px-2.5 py-2 text-sm leading-[1.5]" type={shown ? "text" : "password"} placeholder="paste your key" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value.trim())} />
        <button type="button" className={btn} onClick={() => setShown((s) => !s)}>{shown ? "Hide key" : "Reveal key"}</button>
        <button type="button" className={btn} onClick={forget}>Forget key</button>
      </label>
      <Block title="macOS / Linux (Terminal)" windows={false} k={key} shown={shown} origin={origin} />
      <Block title="Windows (PowerShell)" windows k={key} shown={shown} origin={origin} />
    </>
  );
}
