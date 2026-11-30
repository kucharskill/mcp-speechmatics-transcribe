import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rm } from "node:fs/promises";
import { resolveBinary } from "mcp-ffmpeg-runtime";

const execute = promisify(execFile);
let runtime;
export async function runFfmpeg(args) {
  try {
    runtime ??= resolveBinary("ffmpeg").catch(error => { runtime = undefined; throw new Error(`FFmpeg provider is unavailable: ${error.message}`); });
    const { command } = await runtime;
    return await execute(command, ["-nostdin", "-hide_banner", "-nostats", ...args], { windowsHide: true, shell: false, maxBuffer: 16 * 1024 * 1024 });
  }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("FFmpeg provider binary could not be started. Check npm connectivity and optional dependencies.");
    throw error;
  }
}
export async function convertAudio(input, output) {
  const args = ["-loglevel", "error", "-y", "-i", input, "-map", "0:a:0"];
  try { await runFfmpeg([...args, "-c:a", "copy", output]); return "copy"; }
  catch (error) { if (/FFmpeg provider/.test(error.message)) throw error; }
  try { await runFfmpeg([...args, "-c:a", "libmp3lame", "-q:a", "2", output]); return "encoded"; }
  catch (error) {
    await rm(output, { force: true });
    if (/FFmpeg provider/.test(error.message)) throw error;
    if (/matches no streams|does not contain any stream/i.test(error.stderr ?? "")) throw new Error("No audio stream was found in the input file.");
    throw new Error(`FFmpeg could not convert the file: ${error.stderr?.trim() || error.message}`);
  }
}
