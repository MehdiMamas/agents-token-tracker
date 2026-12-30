// Packs the plugin files and install.py into src/generated/plugin-bundle.json so
// the server can hand them to installers (the repo itself is private).
//
// The bundle also carries {version, hash}: version from plugin.json, hash = sha256 of the
// files (see hashFiles; install.py computes the same on what it downloads). Claude Code only
// refreshes an installed plugin copy when the version changes, so plugin-release.json records
// the last released {version, hash} and this script fails when the files changed but the
// version did not. After bumping the version run `pnpm gen --record`.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const releasePath = join(root, "plugin-release.json");
const lf = (text) => text.replace(/\r\n/g, "\n"); // same bytes on a Windows and a Linux checkout
const files = {};
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (name === "__pycache__" || name === ".pytest_cache" || name === "tests" || name.endsWith(".pyc")) continue;
    if (statSync(full).isDirectory()) walk(full);
    else files[relative(root, full).split("\\").join("/")] = lf(readFileSync(full, "utf8"));
  }
}
walk(join(root, ".claude-plugin"));
walk(join(root, "plugin"));

function hashFiles(map) {
  const h = createHash("sha256");
  for (const path of Object.keys(map).sort()) h.update(`${path}\0${map[path]}\0`, "utf8");
  return h.digest("hex");
}

const version = JSON.parse(files["plugin/.claude-plugin/plugin.json"]).version;
const hash = hashFiles(files);

const released = existsSync(releasePath) ? JSON.parse(readFileSync(releasePath, "utf8")) : null;
if (process.argv.includes("--record")) {
  if (released && released.hash !== hash && released.version === version) {
    console.error(`plugin files changed since ${released.version} was released: bump the version in plugin/.claude-plugin/plugin.json first.`);
    process.exit(1);
  }
  writeFileSync(releasePath, JSON.stringify({ version, hash }, null, 2) + "\n");
  console.log(`recorded plugin release ${version} ${hash.slice(0, 12)}`);
} else if (released && (released.version !== version || released.hash !== hash)) {
  console.error(
    released.version === version
      ? `plugin files changed but the version is still ${version}: installed copies would never update. Bump the version in plugin/.claude-plugin/plugin.json, then run \`pnpm gen --record\`.`
      : `plugin version is ${version} but plugin-release.json says ${released.version} / different files: run \`pnpm gen --record\`.`,
  );
  process.exit(1);
}

const installer = readFileSync(join(root, "install.py"), "utf8");
mkdirSync(join(root, "src", "generated"), { recursive: true });
writeFileSync(join(root, "src", "generated", "plugin-bundle.json"), JSON.stringify({ files, installer, version, hash }));
console.log(`plugin bundle: ${Object.keys(files).length} files, version ${version}, hash ${hash.slice(0, 12)}`);
