import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rm } from "node:fs/promises";
import { getFfmpegCommand } from "./ffmpeg.js";

const execute = promisify(execFile);
export async function runFfmpeg(args) {
  try { return await execute(getFfmpegCommand(), ["-nostdin", "-hide_banner", "-nostats", ...args], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }); }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("Bundled FFmpeg could not be started. Reinstall mcp-speechmatics-transcribe with optional dependencies enabled.");
    throw error;
  }
}
export async function convertAudio(input, output) {
  const args = ["-loglevel", "error", "-y", "-i", input, "-map", "0:a:0"];
  try { await runFfmpeg([...args, "-c:a", "copy", output]); return "copy"; }
  catch (error) { if (/Bundled FFmpeg/.test(error.message)) throw error; }
  try { await runFfmpeg([...args, "-c:a", "libmp3lame", "-q:a", "2", output]); return "encoded"; }
  catch (error) {
    await rm(output, { force: true });
    if (/Bundled FFmpeg/.test(error.message)) throw error;
    if (/matches no streams|does not contain any stream/i.test(error.stderr ?? "")) throw new Error("No audio stream was found in the input file.");
    throw new Error(`FFmpeg could not convert the file: ${error.stderr?.trim() || error.message}`);
  }
}
