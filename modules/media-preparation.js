import { writeFile, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { runFfmpeg, convertAudio } from "./media-process.js";
import { buildTimeline } from "./timeline.js";
import { frameFilter, renderSelectedFrames, createFrameDirectory } from "./frames.js";

export function parseAnalysis(stdout, stderr, options) {
  const values = [...stdout.matchAll(/^out_time_us=(\d+)/gm)];
  const duration = Number(values.at(-1)?.[1]) / 1000000;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("FFmpeg could not determine the audio duration.");
  const silences = []; let start;
  for (const match of stderr.matchAll(/silence_(start|end):\s*([\d.e+-]+)/g)) {
    const value = Math.min(duration, Math.max(0, Number(match[2])));
    if (match[1] === "start") start = value;
    else if (start !== undefined) { silences.push([start, value]); start = undefined; }
  }
  if (start !== undefined) silences.push([start, duration]);
  const maximum = /max_volume:\s*(-inf|[\d.+-]+)\s*dB/.exec(stderr)?.[1];
  const entirelySilent = maximum === "-inf" || (maximum !== undefined && Number(maximum) < options.silenceThresholdDb);
  const timeline = options.removeSilence && entirelySilent ? { originalSeconds: duration, compactSeconds: 0, segments: [], timestamps: "original" } : buildTimeline(duration, options.removeSilence ? silences : [], options.silenceMarginSeconds);
  const audioStart = Number(/Parsed_ashowinfo[^\n]*pts_time:([\d.e+-]+)/.exec(stderr)?.[1] ?? 0);
  const mp3Audio = stderr.split(/\r?\n/).some((line) => /Stream #.*Audio: mp3(?:[ ,(]|$)/.test(line));
  return { timeline, mp3Audio, normalizeAudio: Math.abs(audioStart) > 0.0001,
    hasVideo: stderr.split(/\r?\n/).some((line) => /Stream #.*Video:/.test(line) && !/attached pic/.test(line)) };
}

export async function prepareMedia(input, directory, id, options) {
  const compressed = [".mp3", ".aac", ".ogg", ".m4a", ".flac"].includes(extname(input).toLowerCase());
  const output = join(directory, `audio-${id}.mp3`);
  if (!options.removeSilence && !options.extractFrames && !options.minimumSeconds && !options.prepareOnly) {
    const conversion = compressed ? null : await convertAudio(input, output);
    return { file: compressed ? input : output, conversion, timeline: null, timelineFile: null, frames: null };
  }
  let analysis;
  try {
    analysis = await runFfmpeg(["-loglevel", "info", "-i", input, "-filter_complex",
      `[0:a:0]asplit[main][first];[main]aresample=16000:async=1:first_pts=0,silencedetect=noise=${options.silenceThresholdDb}dB:d=${options.silenceMinimumSeconds},volumedetect[analyzed];[first]aselect='eq(n,0)',ashowinfo,anullsink`,
      "-map", "[analyzed]", "-progress", "pipe:1", "-f", "null", "-"]);
  } catch (error) {
    if (/matches no streams|does not contain any stream/i.test(error.stderr ?? "")) throw new Error("No audio stream was found in the input file.");
    throw new Error(`Audio analysis failed: ${error.stderr?.trim() || error.message}`);
  }
  const { timeline, hasVideo, normalizeAudio, mp3Audio } = parseAnalysis(analysis.stdout, analysis.stderr, options);
  const timelineFile = join(directory, `timeline-${id}.json`);
  await writeFile(timelineFile, JSON.stringify({ source: input, ...timeline }, null, 2) + "\n", { flag: "wx" });
  if (!timeline.segments.length || timeline.compactSeconds < 0.01 || timeline.compactSeconds < options.minimumSeconds) return { file: null, conversion: null, timeline, timelineFile, frames: null, skipped: true };
  const cut = timeline.compactSeconds < timeline.originalSeconds - 0.000001;
  const renderAudio = cut || normalizeAudio || !compressed;
  const copyAudio = renderAudio && !cut && !normalizeAudio && mp3Audio;
  let file = input, conversion = null;
  let frames = options.extractFrames ? { status: "no_video", count: 0 } : null;
  const extract = options.extractFrames && hasVideo;
  const filters = [];
  if (cut) {
    filters.push(`[0:a:0]aresample=16000:async=1:first_pts=0,asplit=${timeline.segments.length}${timeline.segments.map((_, i) => `[in${i}]`).join("")}`);
    for (const [i, s] of timeline.segments.entries()) filters.push(`[in${i}]atrim=start=${s.originalStart}:end=${s.originalEnd},asetpts=PTS-STARTPTS[a${i}]`);
    filters.push(`${timeline.segments.map((_, i) => `[a${i}]`).join("")}concat=n=${timeline.segments.length}:v=0:a=1[audio]`);
  }
  else if (renderAudio && !copyAudio) filters.push("[0:a:0]aresample=16000:async=1:first_pts=0[audio]");
  let frameSettings, framesDirectory;
  if (extract) {
    frameSettings = frameFilter(timeline, options);
    filters.push(`[0:v:0]${frameSettings.filter},scale=96:96:force_original_aspect_ratio=decrease,format=gray,pad=96:96:(ow-iw)/2:(oh-ih)/2,showinfo=checksum=0[frames]`);
    framesDirectory = join(directory, `frames-${id}`);
    await createFrameDirectory(framesDirectory);
  }
  if (renderAudio || extract) {
    const script = join(directory, `filters-${id}.txt`);
    await writeFile(script, filters.join(";\n"));
    const args = ["-loglevel", extract ? "info" : "error", "-y", "-i", input];
    if (filters.length) args.push("-filter_complex_script", script);
    if (renderAudio) {
      args.push("-map", copyAudio ? "0:a:0" : "[audio]", "-c:a", copyAudio ? "copy" : "libmp3lame");
      if (!copyAudio) args.push("-q:a", "2");
      args.push(output); file = output;
      conversion = cut ? "silence_removed" : normalizeAudio ? "timeline_normalized" : copyAudio ? "copy" : "encoded";
    }
    const scanFile = extract ? join(framesDirectory, "scan.raw") : null;
    if (extract) args.push("-map", "[frames]", "-fps_mode", "passthrough", "-threads", "1", "-f", "rawvideo", scanFile);
    let rendered;
    try { rendered = await runFfmpeg(args); }
    catch (error) { await rm(output, { force: true }); if (scanFile) await rm(scanFile, { force: true }); throw new Error(`Media preparation failed: ${error.stderr?.trim() || error.message}`); }
    finally { await rm(script, { force: true }); }
    if (extract) frames = await renderSelectedFrames(input, framesDirectory, timeline, options, scanFile, rendered.stderr, frameSettings);
  }
  if (!renderAudio && !compressed) { conversion = await convertAudio(input, output); file = output; }
  return { file, conversion, timeline, timelineFile, frames };
}
