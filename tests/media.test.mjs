import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { resolveBinary } from "mcp-ffmpeg-runtime";
const { command } = await resolveBinary("ffmpeg");
process.env.FFMPEG_OFFLINE = "true";
import { prepareMedia } from "../modules/media-preparation.js";
import { defaults, optionsSchema } from "../modules/options.js";
import { buildTimeline, originalTime, restoreTranscript } from "../modules/timeline.js";
import { formatTime } from "../modules/time-format.js";
import { extractFrames } from "mcp-extract-video-frames";

const run = (args) => execFileSync(command, ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "pipe" });

async function fixture() {
  await mkdir(".tmp", { recursive: true });
  const directory = await mkdtemp(resolve(".tmp", "media-"));
  const input = join(directory, "fixture.mkv");
  run(["-f", "lavfi", "-i", "testsrc2=size=96x64:rate=10:duration=4", "-f", "lavfi", "-i", "aevalsrc=if(lt(t\\,1)+gt(t\\,3)\\,0.3*sin(2*PI*440*t)\\,0):s=16000:d=4", "-c:v", "mpeg4", "-c:a", "pcm_s16le", "-shortest", input]);
  return { directory, input };
}

test("shared frame extraction handles hundreds of retained intervals before API submission", async () => {
  await mkdir(".tmp", { recursive: true });
  const directory = await mkdtemp(resolve(".tmp", "many-intervals-"));
  const input = join(directory, "fixture.mkv");
  const segments = Array.from({ length: 256 }, (_, i) => ({
    originalStart: i * 0.25, originalEnd: i * 0.25 + 0.125,
    compactStart: i * 0.125, compactEnd: (i + 1) * 0.125,
  }));
  const timeline = { originalSeconds: 64, compactSeconds: 32, segments, timestamps: "original" };
  try {
    run(["-f", "lavfi", "-i", "testsrc2=size=96x64:rate=16:duration=64", "-c:v", "mpeg4", input]);
    const result = await extractFrames(input, {
      outputDir: join(directory, "frames"), timeline, frameMode: "interval",
      frameIntervalSeconds: 0.2, frameMaxCount: 12, frameMaxHeight: 64,
    });
    assert.equal(result.status, "complete");
    assert.equal(result.count, 12);
    const manifest = JSON.parse(await readFile(result.manifest, "utf8"));
    assert.ok(manifest.frames.at(-1).sourceSeconds > 60);
    for (const frame of manifest.frames) {
      assert.ok(Math.abs(frame.sourceSeconds - originalTime(frame.compactSeconds, timeline)) < 0.001);
      assert.ok(segments.some(s => frame.sourceSeconds >= s.originalStart && frame.sourceSeconds < s.originalEnd));
      assert.match(frame.file, /^frame-\d{2}-\d{2}-\d{2}-\d{3}-\d{4}\.png$/);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("timeline restores original boundaries, events and precise timestamps without mutating input", () => {
  const timeline = buildTimeline(10, [[2, 7]], 0.3);
  assert.equal(timeline.compactSeconds, 5.6);
  assert.equal(originalTime(2.3, timeline), 6.7);
  assert.equal(originalTime(2.3, timeline, "end"), 2.3);
  const input = { job: { duration: 5.6 }, unknown: { keep: true }, results: [{ start_time: 2.3, end_time: 2.3 }, { start_time: 3.123, end_time: 4 }], audio_events: [{ start_time: 4, end_time: 5, type: "unknown" }] };
  const result = restoreTranscript(input, timeline);
  assert.equal(input.results[0].start_time, 2.3);
  assert.deepEqual(result.results[0], { start_time: 6.7, end_time: 6.7 });
  assert.ok(Math.abs(result.results[1].start_time - 7.523) < 1e-8);
  assert.equal(result.job.duration, 10);
  assert.equal(result.media_preparation.submittedSeconds, 5.6);
  assert.equal(result.audio_events[0].type, "unknown");
  assert.equal(result.audio_events[0].start_time, 8.4);
  assert.deepEqual(result.unknown, input.unknown);
  assert.throws(() => originalTime(20, timeline), /exceeds/);
  assert.equal(formatTime(3902.345), "01:05:02");
  assert.equal(formatTime(3902.345, { filename: true, milliseconds: true }), "01-05-02-345");
  assert.equal(optionsSchema.safeParse({ ...defaults, silenceMarginSeconds: 2 }).success, false);
});

test("npm-cached FFmpeg removes silence, restores frame times, and handles silent/audio-only inputs", async () => {
  const { directory, input } = await fixture();
  const options = { ...defaults, silenceMinimumSeconds: 0.5, silenceMarginSeconds: 0.1, extractFrames: true, frameMode: "interval", frameIntervalSeconds: 0.2, frameMaxCount: 6, frameMaxHeight: 64 };
  try {
    const prepared = await prepareMedia(input, directory, "cut", options);
    assert.equal(prepared.conversion, "silence_removed");
    assert.equal(prepared.timeline.originalSeconds, 4);
    assert.ok(Math.abs(prepared.timeline.compactSeconds - 2.2) < 0.01);
    const manifest = JSON.parse(await readFile(prepared.frames.manifest, "utf8"));
    assert.equal(manifest.frames.length, 6);
    assert.ok(manifest.frames.at(-1).sourceSeconds > 3.5);
    assert.ok(manifest.frames.every((frame) => frame.sourceSeconds < 1.11 || frame.sourceSeconds >= 2.9));
    for (const frame of manifest.frames) {
      assert.match(frame.file, /^frame-\d{2}-\d{2}-\d{2}-\d{3}-\d{4}\.png$/);
      const png = await readFile(join(prepared.frames.directory, frame.file));
      assert.equal(png.readUInt32BE(20), 64);
    }
    assert.ok(!(await readdir(prepared.frames.directory)).some((name) => /scan|filter|sample/.test(name)));
    const unchanged = await prepareMedia(input, directory, "uncut", { ...options, removeSilence: false });
    assert.equal(unchanged.timeline.compactSeconds, 4);
    const wav = join(directory, "audio.wav");
    run(["-i", input, "-map", "0:a:0", wav]);
    assert.equal((await prepareMedia(wav, directory, "audio", options)).frames.status, "no_video");
    const mp3Video = join(directory, "mp3-video.mkv");
    run(["-f", "lavfi", "-i", "color=size=16x16:duration=1", "-f", "lavfi", "-i", "sine=duration=1", "-c:v", "mpeg4", "-c:a", "libmp3lame", "-shortest", mp3Video]);
    assert.equal((await prepareMedia(mp3Video, directory, "copied", defaults)).conversion, "copy");
    const silent = join(directory, "silent.wav");
    run(["-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "0.2", silent]);
    const skipped = await prepareMedia(silent, directory, "silent", defaults);
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.timeline.compactSeconds, 0);
    const delayed = join(directory, "delayed.mkv");
    run(["-f", "lavfi", "-i", "color=size=16x16:rate=10:duration=4", "-itsoffset", "2", "-f", "lavfi", "-i", "sine=duration=2:sample_rate=16000", "-map", "0:v", "-map", "1:a", "-c:v", "mpeg4", "-c:a", "pcm_s16le", delayed]);
    const offset = await prepareMedia(delayed, directory, "delayed", { ...defaults, removeSilence: false, extractFrames: true });
    assert.equal(offset.timeline.originalSeconds, 4);
    assert.equal(offset.conversion, "timeline_normalized");
    const video = join(directory, "video.mp4");
    run(["-f", "lavfi", "-i", "color=size=16x16:duration=0.2", "-c:v", "mpeg4", video]);
    await assert.rejects(prepareMedia(video, directory, "noaudio", options), /No audio stream/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("transcription exports corrected JSON, Markdown metadata and captions while logging submitted duration", async () => {
  const { directory, input } = await fixture();
  const preload = join(directory, "mock.mjs");
  await writeFile(preload, `
    import assert from 'node:assert/strict';
    import timers from 'node:timers/promises';
    import {syncBuiltinESMExports} from 'node:module';
    import {existsSync} from 'node:fs';
    import {join} from 'node:path';
    const actualDelay=timers.setTimeout;let transcriptionCompleted=false,usageWaits=0;
    timers.setTimeout=async(ms,...args)=>{if(ms!==2000)return actualDelay(ms,...args);usageWaits++;assert.equal(existsSync(join(process.env.TEMP,'transcription','logs.json.lock')),false);};syncBuiltinESMExports();
    await timers.setTimeout(1);
    process.on('exit',()=>{if(transcriptionCompleted)assert.equal(usageWaits,1);});
    globalThis.fetch=async(url,init)=>{
      const u=new URL(url);
      if(u.pathname==='/v2/usage')return Response.json({since:u.searchParams.get('since'),until:u.searchParams.get('until'),summary:[],details:[]});
      if(init.method==='POST'){assert.ok(init.body.get('data_file').size>0);return Response.json({id:'prepared-job'});}
      if(u.pathname.endsWith('/transcript')){transcriptionCompleted=true;return Response.json({job:{duration:2.2},results:[{type:'word',start_time:1.4,end_time:1.6,alternatives:[{content:'Example',speaker:'S1'}]}],audio_events:[{type:'laughter',start_time:1.7,end_time:1.9,confidence:.99}]});}
      return Response.json({job:{status:'done'}});
    };
  `);
  const env = { ...process.env, TEMP: directory, TMP: directory, TMPDIR: directory };
  for (const name of Object.keys(env)) if (/^SPEECHMATICS_/i.test(name)) delete env[name];
  Object.assign(env, { SPEECHMATICS_ENV_FILE: join(directory, "missing.env"), SPEECHMATICS_TOKENS: "synthetic-token" });
  try {
    const result = JSON.parse(execFileSync(process.execPath, ["--import", pathToFileURL(preload).href, "cli.js", "--execute-tool"], {
      env, encoding: "utf8", input: JSON.stringify({ protocol: 1, name: "transcribe", arguments: { file: input, extractFrames: true, silenceMinimumSeconds: 0.5, silenceMarginSeconds: 0.1, frameMaxCount: 3 } }),
    }));
    assert.equal(result.isError, undefined, JSON.stringify(result));
    const output = result.structuredContent;
    const transcript = JSON.parse(await readFile(output.transcriptFile, "utf8"));
    assert.ok(Math.abs(transcript.results[0].start_time - 3.2) < 0.01);
    assert.ok(transcript.audio_events[0].start_time > 3.4);
    assert.equal(transcript.job.duration, 4);
    const markdown = await readFile(output.markdownFile, "utf8");
    assert.match(markdown, /^---\nsource:/);
    assert.match(markdown, /video_frames_dir:/);
    assert.match(markdown, /timestamps: "original"/);
    assert.match(markdown, /00:00:03/);
    assert.match(await readFile(output.subtitlesFile, "utf8"), /00:00:03\.200/);
    const log = JSON.parse(await readFile(output.logPath, "utf8"));
    assert.equal(log.transcriptions[0].audioDurationSeconds, 2.2);
    assert.equal(log.transcriptions[0].originalDurationSeconds, 4);
    const client = new Client({ name: "media-parity", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath, args: [resolve("mcp.js")],
      env: { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(preload).href}`.trim() },
      stderr: "pipe",
    });
    try {
      await client.connect(transport);
      const mcp = await client.callTool({ name: "transcribe", arguments: {
        file: input, extractFrames: true, silenceMinimumSeconds: 0.5,
        silenceMarginSeconds: 0.1, frameMaxCount: 3,
      } });
      assert.equal(mcp.isError, undefined, JSON.stringify(mcp));
      const exported = mcp.structuredContent;
      assert.equal(exported.jobId, output.jobId);
      assert.equal(exported.timestamps, output.timestamps);
      assert.equal(exported.compactSeconds, output.compactSeconds);
      assert.equal(exported.frames.count, output.frames.count);
      assert.equal(await readFile(exported.subtitlesFile, "utf8"), await readFile(output.subtitlesFile, "utf8"));
      assert.deepEqual(JSON.parse(await readFile(exported.segmentsFile, "utf8")), JSON.parse(await readFile(output.segmentsFile, "utf8")));
    } finally { await client.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("media settings expose defaults and respect environment and invocation precedence", async () => {
  await mkdir(".tmp", { recursive: true });
  const directory = await mkdtemp(resolve(".tmp", "settings-"));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^SPEECHMATICS_/i.test(key)) delete env[key];
  env.SPEECHMATICS_ENV_FILE = join(directory, ".env");
  await writeFile(env.SPEECHMATICS_ENV_FILE, "SPEECHMATICS_FRAME_MAX_COUNT=17\nSPEECHMATICS_EXTRACT_FRAMES=true\nSPEECHMATICS_REMOVE_SILENCE=false\n");
  env.SPEECHMATICS_FRAME_MAX_COUNT = "23";
  try {
    const script = "import {loadConfig} from './modules/config.js'; console.log(JSON.stringify((await loadConfig({frameMaxCount:31},{requireTokens:false})).options));";
    const options = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" }));
    assert.equal(options.frameMaxCount, 31);
    assert.equal(options.extractFrames, true);
    assert.equal(options.removeSilence, false);
    const manifest = JSON.parse(execFileSync(process.execPath, ["cli.js", "--tool-manifest"], { env, encoding: "utf8" }));
    assert.equal(manifest.tools.length, 2);
    const fields = manifest.tools[0].inputSchema.properties;
    assert.match(fields.frameMaxCount.description, /default: 23/);
    assert.match(fields.extractFrames.description, /notes/);
    assert.equal(fields.frameMode.enum.includes("changes"), true);
    assert.match(execFileSync(process.execPath, ["cli.js", "--help"], { encoding: "utf8" }), /--no-remove-silence/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("minLength skips retained audio before API calls and defaults to zero", async () => {
  const { directory, input } = await fixture();
  const guard = join(directory, "no-api.mjs");
  await writeFile(guard, "globalThis.fetch=()=>{throw new Error('Unexpected API call');};\n");
  const env = { ...process.env, TEMP: directory, TMP: directory, TMPDIR: directory };
  for (const key of Object.keys(env)) if (/^SPEECHMATICS_/i.test(key)) delete env[key];
  Object.assign(env,{SPEECHMATICS_ENV_FILE:join(directory,"missing.env"),SPEECHMATICS_TOKENS:"synthetic-token"});
  try {
    const skipped = JSON.parse(execFileSync(process.execPath,["--import",pathToFileURL(guard).href,"cli.js",input,"--min-length","3","--silence-minimum-seconds","0.5","--silence-margin-seconds","0.1"],{env,encoding:"utf8"}));
    assert.equal(skipped.status,"skipped");
    assert.equal(skipped.originalSeconds,4);
    assert.ok(skipped.compactSeconds<3);
    const worker = JSON.parse(execFileSync(process.execPath,["--import",pathToFileURL(guard).href,"cli.js","--execute-tool"],{env,encoding:"utf8",input:JSON.stringify({protocol:1,name:"transcribe",arguments:{file:input,minLength:5,removeSilence:false}})}));
    assert.equal(worker.structuredContent.status,"skipped");
    assert.equal(worker.structuredContent.compactSeconds,4);
    const manifest=JSON.parse(execFileSync(process.execPath,["cli.js","--tool-manifest"],{env,encoding:"utf8"}));
    const fields=manifest.tools[0].inputSchema.properties;
    assert.match(fields.minLength.description,/default: 0/);
    assert.equal(fields.prepareOnly,undefined);
    assert.equal(fields.minimumSeconds,undefined);
    assert.equal(defaults.minLength,0);
    assert.equal(optionsSchema.safeParse({...defaults,minLength:-1}).success,false);
  } finally { await rm(directory,{recursive:true,force:true}); }
});
