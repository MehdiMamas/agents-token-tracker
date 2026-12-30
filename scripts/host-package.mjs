// node scripts/host-package.mjs [outDir]: turns .next/standalone (built with TT_STANDALONE=1) into a folder the local host
// (host/tt_host.py) can run anywhere: pnpm's links become plain folders, static files go in, native image code stays out
// (the app has no next/image), so one package runs on Windows and macOS. Refuses to pack secrets.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = join(root, ".next", "standalone");
const out = resolve(process.argv[2] ?? join(root, "build", "host", "app"));
const SKIP = /^(sharp|@img\/.*|detect-libc)$/;
if (!existsSync(join(src, "server.js"))) throw new Error("no standalone build: run TT_STANDALONE=1 next build first");
if (existsSync(out) && !existsSync(join(out, "server.js")) && readdirSync(out).length) throw new Error(`${out} is not an app folder, not replacing it`);

const list = (dir) => !existsSync(dir) ? [] : readdirSync(dir).flatMap((n) => n.startsWith(".") ? [] : n.startsWith("@") ? readdirSync(join(dir, n)).map((m) => `${n}/${m}`) : [n]);
const version = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
const copy = (from, to) => { mkdirSync(dirname(to), { recursive: true }); cpSync(from, to, { recursive: true, dereference: true, filter: (p) => basename(p) !== "node_modules" || p === from }); };

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(src, "server.js"), join(out, "server.js"));
cpSync(join(src, "package.json"), join(out, "package.json"));
cpSync(join(src, ".next"), join(out, ".next"), { recursive: true, dereference: true, filter: (p) => basename(p) !== "node_modules" });
cpSync(join(root, ".next", "static"), join(out, ".next", "static"), { recursive: true });
if (existsSync(join(root, "public"))) cpSync(join(root, "public"), join(out, "public"), { recursive: true });

// Packages the app itself imports sit on top; everything they need is hoisted beside them, or nested when versions differ.
const top = join(src, "node_modules"), flat = new Map();
const place = (name, dir, parent) => {
  if (SKIP.test(name) || !existsSync(join(dir, "package.json"))) return;
  const real = realpathSync(dir), have = flat.get(name);
  if (have === real) return;
  const to = have ? join(out, "node_modules", parent, "node_modules", name) : join(out, "node_modules", name);
  if (!have) flat.set(name, real);
  else if (version(have) === version(real)) return;
  copy(real, to);
  let deps = dirname(real); // .pnpm/<pkg>/node_modules, holding the package and links to its own dependencies
  if (name.startsWith("@")) deps = dirname(deps);
  for (const d of list(deps)) if (d !== name) place(d, join(deps, d), name);
};
for (const name of list(top)) place(name, join(top, name), "");
// Turbopack writes hashed links for external packages; make them real folders too.
for (const name of list(join(src, ".next", "node_modules"))) copy(realpathSync(join(src, ".next", "node_modules", name)), join(out, ".next", "node_modules", name));

const bad = [];
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/^\.env|\.pem$|\.dump$|\.sqlite$|\.node$/.test(e.name)) bad.push(p); } };
walk(out);
if (bad.length) { rmSync(out, { recursive: true, force: true }); throw new Error(`refusing to pack: ${bad.join(", ")}`); }
console.log(`packed ${flat.size} packages into ${out}`);
