"use client";
import { KeyRound } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type Access = { active: boolean; key?: string };

async function access(method: "GET" | "POST" | "DELETE", signal?: AbortSignal): Promise<Access> {
  const r = await fetch("/api/view-key", { method, headers: { "x-ctt-action": "view-key" }, cache: "no-store", signal });
  if (!r.ok) throw new Error("Could not check view access");
  return r.json();
}

// Mounted only while open. Closing drops the one-time response from memory.
export function ViewAccess({ close }: { close: () => void }) {
  const [state, set] = useState<Access | "busy" | "failed">("busy");
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    access("GET", ac.signal).then(set, () => { if (!ac.signal.aborted) set("failed"); });
    return () => ac.abort();
  }, []);
  async function change(method: "GET" | "POST" | "DELETE") {
    set("busy");
    setConfirm(false);
    try { set(await access(method)); } catch { set("failed"); }
  }
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-md -translate-1/2 space-y-4 overflow-y-auto rounded-xl border bg-popover p-5 text-sm text-popover-foreground shadow-lg">
          <Dialog.Title className="flex items-center gap-2 text-base font-semibold"><KeyRound className="size-4" />View-only access</Dialog.Title>
          <Dialog.Description className="text-muted-foreground">
            Use a separate key to view your dashboard on a phone. It shows account details, projects and usage. Chats, uploads, exports and edits are blocked.
          </Dialog.Description>
          {state === "busy" ? <p role="status">Checking access…</p> :
            state === "failed" ? <p role="alert">Could not confirm access. Check the status before trying again.</p> :
            state.key ? (
              <div className="space-y-2">
                <p role="status" className="font-medium">Save this key now. You will only see it once.</p>
                <code tabIndex={0} className="block select-all rounded-lg bg-muted p-3 font-mono text-xs break-all">{state.key}</code>
                <p className="text-muted-foreground">Enter it only on your trusted dashboard’s sign-in screen. Keep it private and out of links.</p>
              </div>
            ) : confirm ? <p role="alert">Revoke the key and sign out all its browsers? Your own access and stored usage will stay unchanged.</p> :
              state.active ? <p role="status">A view key is active. Revoke it before creating a replacement.</p> :
                <p role="status">No view key is active. Creating one leaves your network settings unchanged.</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={close}>{confirm ? "Cancel" : "Done"}</Button>
            {state === "failed" ? <Button onClick={() => change("GET")}>Check status</Button> :
              state === "busy" || state.key ? null :
                !state.active ? <Button onClick={() => change("POST")}>Create view key</Button> :
                  confirm ? <Button className="bg-red-700 text-white hover:bg-red-800" onClick={() => change("DELETE")}>Revoke now</Button> :
                    <Button variant="outline" onClick={() => setConfirm(true)}>Revoke key</Button>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
