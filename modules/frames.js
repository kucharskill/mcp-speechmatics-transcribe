import { mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { originalTime } from "./timeline.js";
import { formatTime } from "./time-format.js";
import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { describeSample, selectFrames } from "./frame-selection.js";
import { runFfmpeg } from "./media-process.js";

export function frameFilter(timeline, options) {
  const segments = timeline.segments;
  const retained = segments.map((s) => `gte(t,${s.originalStart})*lt(t,${s.originalEnd})`).join("+");
  let removed = 0;
  const offsets = segments.map((segment) => {
    const total = segment.originalStart - segment.compactStart;
    const gap = total - removed; removed = total;
    return gap > 0 ? `gte(T,${segment.originalStart})*${gap}` : null;
  }).filter(Boolean);
  const mapping = offsets.length ? `T-(${offsets.join("+")})` : "T";
  const interval = Math.max(options.frameIntervalSeconds || (options.frameMode === "changes" ? 0.2 : Math.min(60, Math.max(0.2, timeline.compactSeconds / 20))), timeline.compactSeconds / 19999);
  const filters = [`select='${retained}'`, `setpts='(${mapping})/TB'`, `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${interval})'`];
  return { filter: filters.join(","), intervalSeconds: interval };
}

export async function finishFrames(directory, source, timeline, settings, selected) {
  const frames = [];
  for (const name of (await readdir(directory)).filter((name) => /^sample-\d+\.png$/.test(name)).sort()) {
    const compactSeconds = selected?.[frames.length]?.time ?? Number(name.match(/\d+/)[0]) / 1000;
    const sourceSeconds = originalTime(compactSeconds, timeline);
    const stem = `frame-${formatTime(sourceSeconds, { filename: true, milliseconds: true })}`;
    const file = `${stem}-${String(frames.length + 1).padStart(4, "0")}.png`;
    await rename(join(directory, name), join(directory, file));
    frames.push({ file, sourceSeconds, compactSeconds });
  }
  const manifest = join(directory, "manifest.json");
  await writeFile(manifest, JSON.stringify({ source, timestamps: "original", settings, frames }, null, 2) + "\n", { flag: "wx" });
  return { directory, manifest, count: frames.length, status: "complete" };
}
export const createFrameDirectory = (directory) => mkdir(directory, { recursive: true });

export async function renderSelectedFrames(source, directory, timeline, options, scanFile, scanLog, settings) {
  const times = [...scanLog.matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:\s*([\d.e+-]+)/g)].map((match) => Number(match[1]));
  const samples = [];
  let frame = Buffer.alloc(96 * 96), previous = Buffer.alloc(96 * 96), offset = 0;
  try {
    for await (const chunk of createReadStream(scanFile)) {
      let cursor = 0;
      while (cursor < chunk.length) {
        const copied = chunk.copy(frame, offset, cursor, cursor + frame.length - offset);
        cursor += copied; offset += copied;
        if (offset === frame.length) {
          samples.push({ ...describeSample(frame, samples.length ? previous : frame), index: samples.length, time: times[samples.length] });
          [previous, frame] = [frame, previous]; offset = 0;
        }
      }
    }
    if (offset || samples.length !== times.length || !samples.every((sample) => Number.isFinite(sample.time))) throw new Error("Incomplete frame scan timestamps.");
    const selected = selectFrames(samples, options);
    if (!selected.length) return { directory, count: 0, status: "no_frames" };
    const script = join(directory, "render-filter.txt");
    const indices = selected.map((sample) => `eq(n,${sample.index})`).join("+");
    await writeFile(script, `[0:v:0]${settings.filter},select='${indices}',scale=-2:'min(ih,${options.frameMaxHeight})'[frames]`);
    try {
      await runFfmpeg(["-loglevel", "error", "-y", "-i", source, "-filter_complex_script", script, "-map", "[frames]", "-fps_mode", "vfr", "-enc_time_base", "1:1000", join(directory, "sample-%012d.png")]);
    } finally { await rm(script, { force: true }); }
    const files = (await readdir(directory)).filter((name) => /^sample-\d+\.png$/.test(name));
    if (files.length !== selected.length) throw new Error("Selected frame count does not match extracted images.");
    return await finishFrames(directory, source, timeline, { mode: options.frameMode, intervalSeconds: settings.intervalSeconds, maxCount: options.frameMaxCount, maxHeight: options.frameMaxHeight, changeThreshold: options.frameChangeThreshold, scannedFrames: samples.length }, selected);
  } finally { await rm(scanFile, { force: true }); }
}
