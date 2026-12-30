// Builds the npm package into out/npm and packs it into out/agents-token-tracker-<version>.tgz. Publishes nothing.
//   node scripts/pack-npm.mjs [--no-build]
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const out = join(root, "out", "npm"), web = join(out, "app", "web"), built = join(root, ".next", "standalone");
const json = (p) => JSON.parse(readFileSync(p, "utf8"));
const pkg = json(join(root, "npm", "package.json"));

if (!process.argv.includes("--no-build")) {
  rmSync(join(root, ".next"), { recursive: true, force: true });
  execFileSync("pnpm", ["build"], { cwd: root, stdio: "inherit", env: { ...process.env, CTT_STANDALONE: "1", DATABASE_URL: "", POSTGRES_URL: "" }, shell: process.platform === "win32" });
}
rmSync(out, { recursive: true, force: true });
cpSync(join(root, "npm"), out, { recursive: true });

// The app without pnpm's links: every package once, flat. Images are never resized here, so sharp (per-OS binaries) stays out.
const DROP = /^(sharp|@img\/.*|semver|detect-libc)$/;
mkdirSync(web, { recursive: true });
for (const f of ["server.js", "package.json"]) cpSync(join(built, f), join(web, f));
cpSync(join(built, ".next"), join(web, ".next"), { recursive: true, dereference: true, filter: (p) => basename(p) !== "node_modules" });
cpSync(join(root, ".next", "static"), join(web, ".next", "static"), { recursive: true });
if (existsSync(join(root, "public"))) cpSync(join(root, "public"), join(web, "public"), { recursive: true });
const names = (dir) => readdirSync(dir).filter((n) => !n.startsWith(".")).flatMap((n) => (n.startsWith("@") ? readdirSync(join(dir, n)).map((m) => `${n}/${m}`) : [n]));
const versions = {};
const store = join(built, "node_modules", ".pnpm");
for (const entry of readdirSync(store)) {
  const dir = join(store, entry, "node_modules");
  if (entry === "node_modules" || !existsSync(dir)) continue;
  for (const name of names(dir)) {
    const from = join(dir, name);
    if (DROP.test(name) || lstatSync(from).isSymbolicLink()) continue;
    const v = json(join(from, "package.json")).version;
    if (versions[name] && versions[name] !== v) throw new Error(`two versions of ${name}: ${versions[name]} and ${v}`);
    versions[name] = v;
    cpSync(from, join(web, "node_modules", name), { recursive: true });
    const real = realpathSync(join(root, "node_modules", ".pnpm", entry, "node_modules", name));
    for (const f of readdirSync(real)) if (/^(licen[sc]e|notice)/i.test(f) && statSync(join(real, f)).isFile()) cpSync(join(real, f), join(web, "node_modules", name, f));
  }
}
// Turbopack's hashed names for external packages ("pg-ad45e98b…") become one-line packages that load the real one.
const hashed = join(built, ".next", "node_modules");
if (existsSync(hashed)) for (const name of names(hashed)) {
  const target = json(join(realpathSync(join(hashed, name)), "package.json")).name;
  const dir = join(web, ".next", "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "0.0.0", main: "index.js" }));
  writeFileSync(join(dir, "index.js"), `module.exports = require(${JSON.stringify(target)});\n`);
}

// The built-in database, without its optional extensions and source maps.
const pglite = realpathSync(join(root, "node_modules", "@electric-sql", "pglite"));
cpSync(pglite, join(out, "app", "pglite"), { recursive: true, filter: (p) => !/(\.tar\.gz|\.map|\.cjs|\.d\.c?ts)$/.test(p) && !/[\\/](contrib|live|vector|worker|node_modules|src)$/.test(relative(pglite, p)) });
execFileSync(process.execPath, ["--input-type=module", "-e", `
  import { writeFileSync } from "node:fs"; import { pathToFileURL } from "node:url";
  const { PGlite } = await import(pathToFileURL(process.argv[1]).href);
  const db = new PGlite(); const n = (await db.query("select current_setting('server_version_num')::int / 10000 as v")).rows[0].v; await db.close();
  writeFileSync(process.argv[2], JSON.stringify({ version: process.argv[3], postgres: String(n) }));
`, join(out, "app", "pglite", "dist", "index.js"), join(out, "app", "version.json"), pkg.version]);

// The plugin, as install.py finds it beside itself.
const skip = (p) => !/[\\/](__pycache__|tests|\.pytest_cache)$|\.pyc$/.test(p);
for (const f of ["install.py", ".claude-plugin", "plugin"]) cpSync(join(root, f), join(out, f), { recursive: true, filter: skip });

// npm never packs folders named node_modules: they travel as _modules and the setup renames them back.
const moved = [], all = [];
(function walk(dir) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (lstatSync(p).isSymbolicLink()) throw new Error(`link in the package: ${p}`);
    if (!statSync(p).isDirectory()) { all.push(p); continue; }
    walk(p);
    if (n === "node_modules") moved.push(p);
  }
})(join(out, "app"));
writeFileSync(join(out, "app", "modules.json"), JSON.stringify(moved.map((p) => relative(join(out, "app"), dirname(p)).split("\\").join("/"))));

// This computer's paths, written into the build by Next, say nothing useful elsewhere.
const escaped = root.replaceAll("\\", "\\\\");
const paths = [...new Set([escaped.replaceAll("\\", "\\\\"), escaped, root, root.replaceAll("\\", "/"), root.replaceAll("/", "\\/")])]; // longest first: inside a string of a string, inside a string, as it is
for (const p of all) {
  if (!/\.(js|json|mjs|html|rsc|txt|map)$/.test(p)) continue;
  const text = readFileSync(p, "utf8");
  const clean = paths.reduce((t, r) => t.replaceAll(r, "/app"), text);
  if (clean !== text) writeFileSync(p, clean);
}
for (const p of moved) renameSync(p, join(dirname(p), "_modules")); // deepest first

// Nothing personal, no secrets, nothing for one OS only.
const bad = [];
const user = basename(process.env.HOME ?? process.env.USERPROFILE ?? "");
const words = join(root, "scripts", "private-words.mjs"); // only where the maintainer builds
const own = existsSync(words) ? Object.values((await import(pathToFileURL(words).href)).PERSONAL).map((r) => r.source) : [];
const personal = new RegExp([user && `[/\\\\]${user}[/\\\\]`, "[a-z0-9._-]+@gmail\\.com", "vercel\\.app/?[\"'`]", "npg_[a-z0-9]{8}", "aivencloud", ...own].filter(Boolean).join("|"), "i");
(function check(dir) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { check(p); continue; }
    if (/\.(node|dylib|dll|exe|so)$/.test(n) || /^\.env/.test(n)) bad.push(`${relative(out, p)}: not allowed in the package`);
    if (/\.(wasm|data|woff2?|ico|png)$/.test(n)) continue;
    const m = personal.exec(readFileSync(p, "latin1").replace(/[a-z0-9._-]+@gmail\.com/gi, (a) => (/[\\/]_modules[\\/]/.test(p) ? "" : a))); // open-source authors sign their own packages
    if (m) bad.push(`${relative(out, p)}: ${m[0]}`);
  }
})(out);
if (bad.length) { console.error("Not packed:\n" + bad.join("\n")); process.exit(1); }

const [info] = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", join(root, "out")], { cwd: out, encoding: "utf8", maxBuffer: 1 << 28, shell: process.platform === "win32" }));
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
console.log(`${join("out", info.filename)}: ${mb(info.size)} to download, ${mb(info.unpackedSize)} unpacked, ${info.entryCount} files`);
