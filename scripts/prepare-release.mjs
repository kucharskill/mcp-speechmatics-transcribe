import { execFileSync } from "node:child_process";
import { mkdir, readFile, appendFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const destination = ".tmp/releases";
await mkdir(destination, { recursive: true });
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
if (lock.name !== pkg.name || lock.version !== pkg.version ||
    JSON.stringify(lock.packages[""].dependencies) !== JSON.stringify(pkg.dependencies)) {
  throw new Error("Release dependency lock does not match package.json.");
}
// Bundle the tested media libraries so upgrades cannot reuse stale latest dependencies.
const packedResult = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, "pack", "--json", "--ignore-scripts", "--pack-destination", destination,
], { encoding: "utf8" }));
const packed = Array.isArray(packedResult) ? packedResult[0] : packedResult[pkg.name];
const expected = [
  "package.json", "cli.js", "mcp.js", "README.md", "LICENSE", ".env.example",
  "modules/audio-events.js", "modules/cli-protocol.js",
  "modules/config.js", "modules/history.js", "modules/markdown.js",
  "modules/media-preparation.js",
  "modules/media-process.js", "modules/transcription-worker.js", "modules/startup-diagnostics.js",
  "modules/timeline.js",
  "modules/time-format.js",
  "modules/options.js", "modules/segments.js", "modules/speechmatics.js",
  "modules/subtitles.js", "modules/token-status.js", "modules/tools.js", "modules/transcribe.js", "modules/usage.js",
].sort();
const bundledFiles = packed.files.filter(({ path }) => path.startsWith("node_modules/"));
const actual = packed.files.map(({ path }) => path).filter(path => !path.startsWith("node_modules/")).sort();
for (const { path } of bundledFiles) {
  const packagePath = /^node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0];
  if (!packagePath || !lock.packages[packagePath] || /(?:^|\/)(?:\.env(?:\.(?!example$).*)?|AGENTS\.md|\.local|\.git|\.npmrc)$/.test(path)) {
    throw new Error(`Unexpected bundled file: ${path}`);
  }
}
for (const name of pkg.bundleDependencies ?? []) {
  const installed = JSON.parse(await readFile(`node_modules/${name}/package.json`, "utf8"));
  if (installed.version !== lock.packages[`node_modules/${name}`]?.version ||
      !bundledFiles.some(({ path }) => path === `node_modules/${name}/package.json`)) {
    throw new Error(`Bundled dependency does not match the tested lock: ${name}`);
  }
}
if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error(`Unexpected files in the npm archive: ${JSON.stringify({ missing: expected.filter(path => !actual.includes(path)), extra: actual.filter(path => !expected.includes(path)) })}`);
if (packed.name !== pkg.name || packed.version !== pkg.version) throw new Error("Package metadata mismatch.");
const archive = join(destination, packed.filename);
const integrity = "sha512-" + createHash("sha512").update(await readFile(archive)).digest("base64");
if (integrity !== packed.integrity) throw new Error("Archive integrity mismatch.");
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `archive=${archive}\n`);
console.log(JSON.stringify({ archive, integrity, files: actual }, null, 2));
