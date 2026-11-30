import { accessSync, constants } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export function getFfmpegCommand() {
  const { platform, arch } = process;
  const musl = platform === "linux" && !process.report.getReport().header.glibcVersionRuntime;
  const variant = `${platform}-${arch}${musl ? "-musl" : ""}`;
  try {
    const provider = createRequire(require.resolve("@seydx/node-av-ffmpeg/package.json"));
    const command = provider.resolve(`@seydx/node-av-ffmpeg-${variant}/ffmpeg${platform === "win32" ? ".exe" : ""}`);
    accessSync(command, constants.X_OK);
    return command;
  } catch {
    throw new Error(`Bundled FFmpeg is unavailable for ${variant}. Reinstall mcp-speechmatics-transcribe with npm optional dependencies enabled.`);
  }
}
