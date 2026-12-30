// The running server's private channel: a named pipe (Windows) or a socket file. Holding it is also the lock that keeps
// a second process off the database folder, which PGlite itself does not check.
import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const DATA_DIR = join(homedir(), ".claude-token-tracker"); // the Python plugin's folder
export const SERVER_DIR = join(DATA_DIR, "server");

export function channelPath(dir = SERVER_DIR, platform = process.platform) {
  const id = createHash("sha256").update(resolve(dir)).digest("hex").slice(0, 16);
  if (platform === "win32") return `\\\\.\\pipe\\claude-token-tracker-${id}`;
  const file = join(dir, "control.sock");
  return Buffer.byteLength(file) < 100 ? file : join(tmpdir(), `ctt-${id}.sock`); // macOS allows 104 bytes
}

/** The server answered with an error, or did not answer: worth showing as it is. */
export class ServerError extends Error {}

/** One request, one answer; null when no server is listening, {} when it ended before it could answer. */
export function call(cmd, args = {}, { dir = SERVER_DIR, timeout = 5000 } = {}) {
  return new Promise((done, fail) => {
    let text = "", there = false;
    const s = connect(channelPath(dir), () => { there = true; s.write(JSON.stringify({ cmd, ...args }) + "\n"); });
    if (timeout) s.setTimeout(timeout, () => s.destroy(new ServerError("The dashboard did not answer.")));
    s.setEncoding("utf8").on("data", (d) => { text += d; });
    s.on("error", (e) => (["ENOENT", "ECONNREFUSED"].includes(e.code) ? done(null) : fail(e)));
    s.on("close", () => {
      if (!text) return done(there ? {} : null);
      const r = JSON.parse(text);
      if (r.error) fail(new ServerError(r.error));
      else done(r);
    });
  });
}

/** Takes the channel; null when another server already has it. `handle(request)` returns the answer. */
export async function listen(handle, dir = SERVER_DIR) {
  const path = channelPath(dir);
  const server = createServer((c) => {
    let text = "";
    c.on("error", () => {});
    c.setEncoding("utf8").on("data", async (d) => {
      text += d;
      if (!text.includes("\n")) return;
      const line = text;
      text = "";
      let out;
      try { out = await handle(JSON.parse(line)); } catch (e) { out = { error: e instanceof Error ? e.message : String(e) }; }
      c.end(JSON.stringify(out ?? {}));
    });
  });
  const take = () => new Promise((ok, no) => { server.once("error", no); server.listen(path, () => { server.off("error", no); ok(); }); });
  if (process.platform === "win32") {
    try { await take(); return server; } catch (e) { if (e.code === "EADDRINUSE") return null; throw e; }
  }
  // A crash leaves the socket file. One process at a time looks whether it still answers and replaces it: of two that find it
  // dead at the same moment, the second would remove the first one's new socket, and both would open the database.
  const turn = path + ".turn";
  for (let i = 1; ; i++) {
    try { mkdirSync(turn); break; } catch (e) { if (e.code !== "EEXIST") throw e; }
    if (i % 200 === 0) rmSync(turn, { recursive: true, force: true }); // after 10 s: left by a crash as well
    await new Promise((r) => setTimeout(r, 50));
  }
  try {
    const alive = await new Promise((r) => { const s = connect(path, () => { s.destroy(); r(true); }); s.on("error", () => r(false)); });
    if (alive) return null;
    rmSync(path, { force: true });
    await take();
    return server;
  } finally { rmSync(turn, { recursive: true, force: true }); }
}
