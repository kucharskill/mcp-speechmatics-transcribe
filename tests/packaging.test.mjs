import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

test("release archive bundles tested media libraries for updates over stale latest dependencies", async () => {
  const root = resolve(".");
  await mkdir(join(root, ".tmp"), { recursive: true });
  const directory = await mkdtemp(join(root, ".tmp", "pack-lock-"));
  try {
    for (const name of ["package.json", "package-lock.json", "cli.js", "mcp.js", "modules", "node_modules", "README.md", "LICENSE", ".env.example"]) {
      await cp(join(root, name), join(directory, name), { recursive: true });
    }
    execFileSync(process.execPath, [join(root, "scripts/prepare-release.mjs")], { cwd: directory, stdio: "pipe" });
    const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    const archive = join(directory, ".tmp", "releases", `${pkg.name}-${pkg.version}.tgz`);
    const lock = JSON.parse(await readFile(join(directory, "package-lock.json"), "utf8"));
    const manifest = JSON.parse(execFileSync("tar", ["-xOf", archive, "package/package.json"], { encoding: "utf8" }));
    for (const name of ["mcp-extract-video-frames", "mcp-ffmpeg-runtime"]) {
      assert.equal(manifest.dependencies[name], pkg.dependencies[name]);
      if (pkg.dependencies[name] !== "latest") {
        assert.equal(pkg.dependencies[name], lock.packages[`node_modules/${name}`].version);
      }
      assert.ok(pkg.bundleDependencies.includes(name));
      const bundled = JSON.parse(execFileSync("tar", ["-xOf", archive, `package/node_modules/${name}/package.json`], { encoding: "utf8" }));
      assert.equal(bundled.version, lock.packages[`node_modules/${name}`].version);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
