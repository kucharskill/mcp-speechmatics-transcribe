import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, delimiter, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

let command;
export function getFfmpegCommand() {
  if (command) return command;
  const candidates = [process.env.npm_execpath,
    join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
    resolve(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js"),
    ...(process.env.PATH ?? "").split(delimiter).map(directory => join(directory, "node_modules/npm/bin/npm-cli.js")),
  ].filter(Boolean);
  const npm = candidates.find(file => /npm-cli\.js$/i.test(file) && existsSync(file));
  if (!npm) throw new Error("FFmpeg provider requires npm. Install Node.js with npm available.");
  const cwd = join(tmpdir(), "transcription", "ffmpeg");
  mkdirSync(cwd, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_(package|call)$/i.test(key)));
  try {
    const output = execFileSync(process.execPath, [npm, "exec", "--yes", "--prefer-online", "--package=@seydx/node-av-ffmpeg@latest", "--", process.execPath, fileURLToPath(new URL("./ffmpeg-provider.cjs", import.meta.url))], {
      cwd, env, stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true, encoding: "utf8", timeout: 180000, maxBuffer: 1024 * 1024,
    });
    const result = JSON.parse(output.trim());
    accessSync(result.command, constants.X_OK);
    command = result.command;
    return command;
  } catch (error) {
    throw new Error(`FFmpeg provider could not resolve @seydx/node-av-ffmpeg@latest through npm exec. Check npm connectivity and optional dependencies. ${error.message}`);
  }
}
