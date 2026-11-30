import { randomUUID } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { selectAudioEvents } from "./audio-events.js";
import { logPath, outputRoot, reserveToken, updateRecord } from "./history.js";
import { buildMarkdown } from "./markdown.js";
import { loadConfig } from "./config.js";
import { buildSegments } from "./segments.js";
import { ApiError, getTranscript, submitJob } from "./speechmatics.js";
import { buildWebVtt } from "./subtitles.js";
import { initializeUsage, refreshUsage, roundHours } from "./usage.js";
import { prepareMedia } from "./media-preparation.js";
import { restoreTranscript } from "./timeline.js";
import { setTimeout as delay } from "node:timers/promises";

function writeJson(file, data) {
  return writeFile(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
}

export async function transcribe(file, overrides = {}) {
  const input = resolve(file);
  const inputName = basename(input);
  if (!(await stat(input)).isFile()) throw new Error(`Expected an audio or video file: ${input}`);
  const { tokens, options } = await loadConfig(overrides, { allowPreparation: true });
  options.audioEvents &&= ["standard", "enhanced"].includes(options.model);

  const started = Date.now();
  const id = randomUUID();
  const directory = join(outputRoot, inputName);
  const record = {
    id,
    fileName: inputName,
    startedAt: new Date(started).toISOString(),
    tokenSha256: null,
    model: options.model,
    language: options.language,
  };
  let candidate;
  let result;
  try {
    await mkdir(directory, { recursive: true });
    const preparation = await prepareMedia(input, directory, id, options);
    const convertedFile = preparation.file === input ? null : preparation.file;
    const conversion = preparation.conversion;
    const media = {
      directory, timelineFile: preparation.timelineFile, preparedFile: preparation.file,
      originalSeconds: preparation.timeline?.originalSeconds ?? null, compactSeconds: preparation.timeline?.compactSeconds ?? null,
      frames: preparation.frames, timestamps: "original", logPath,
    };
    if (preparation.skipped) {
      record.status = "skipped";
      record.audioDurationSeconds = 0;
      record.audioDurationHours = 0;
      record.originalDurationSeconds = preparation.timeline.originalSeconds;
      result = { ...media, status: "skipped", reason: preparation.timeline.compactSeconds < 0.01 ? "No audio remains after silence removal." : "Prepared audio is shorter than minimumSeconds." };
    } else if (options.prepareOnly) {
      record.status = "prepared";
      record.originalDurationSeconds = media.originalSeconds;
      result = { ...media, status: "prepared", file: preparation.file, convertedFile, conversion };
    } else {
      await initializeUsage(tokens).catch(() => {});
      record.reservationExpiresAt = new Date(Date.now() + options.timeoutSeconds * 1000).toISOString();
      candidate = await reserveToken(tokens, record);
      if (!candidate) throw new Error("No active tokens remain. Check the log and SPEECHMATICS_TOKENS.");
      record.tokenSha256 = candidate.sha;

      const signal = AbortSignal.timeout(options.timeoutSeconds * 1000);
      record.jobId = await submitJob(convertedFile ?? input, candidate.token, options, signal);
      await updateRecord(record);
      const received = await getTranscript(record.jobId, candidate.token, signal);
      const submittedDuration = received.job?.duration ?? preparation.timeline?.compactSeconds ?? null;
      const transcript = preparation.timeline ? restoreTranscript(received, preparation.timeline) : received;
      if (transcript.media_preparation) transcript.media_preparation.timelineFile = preparation.timelineFile;
      const transcriptFile = join(directory, `transcript-${id}.json`);
      const segmentsFile = join(directory, `segments-${id}.json`);
      const subtitlesFile = join(directory, `subtitles-${id}.vtt`);
      const markdownFile = join(directory, `transcript-${id}.md`);
      await writeJson(transcriptFile, transcript);
      const segments = buildSegments(transcript);
      const audioEvents = options.audioEvents ? selectAudioEvents(transcript) : [];
      await writeJson(segmentsFile, segments);
      await writeFile(subtitlesFile, buildWebVtt(transcript, audioEvents), { encoding: "utf8", flag: "wx" });
      const metadata = preparation.timeline || preparation.frames ? {
        source: input, prepared_recording: preparation.file, timestamps: "original",
        ...(preparation.timelineFile && { timeline_file: preparation.timelineFile }),
        ...(preparation.frames?.count > 0 && { video_frames_dir: preparation.frames.directory }),
      } : null;
      const frontmatter = metadata ? "---\n" + Object.entries(metadata).map(([key, value]) => key + ": " + JSON.stringify(value)).join("\n") + "\n---\n\n" : "";
      await writeFile(markdownFile, frontmatter + buildMarkdown(input, transcript, audioEvents), { encoding: "utf8", flag: "wx" });
      record.audioDurationSeconds = submittedDuration;
      record.originalDurationSeconds = preparation.timeline?.originalSeconds ?? submittedDuration;
      record.audioDurationHours = record.audioDurationSeconds === null ? null : roundHours(record.audioDurationSeconds / 3600);
      result = {
        ...media,
        jobId: record.jobId, directory, transcriptFile, segmentsFile, subtitlesFile, markdownFile,
        convertedFile, conversion, speakers: segments.speakers, logPath,
        timelineFile: preparation.timelineFile, frames: preparation.frames, timestamps: "original",
      };
    }
  } catch (error) {
    const redact = (value) => candidate ? value.replaceAll(candidate.token, "[token]") : value;
    record.status = "error";
    record.tokenDisabled = error instanceof ApiError && error.tokenDisabled;
    record.error = {
      message: redact(error.message),
      ...(error instanceof ApiError && {
        httpStatus: error.httpStatus,
        apiErrors: error.apiErrors.map(redact),
      }),
    };
  }
  record.finishedAt = new Date().toISOString();
  record.durationSeconds = (Date.now() - started) / 1000;
  record.status ??= "success";

  let logError;
  try {
    await updateRecord(record);
  } catch (error) {
    logError = error.message;
  }
  if (candidate) {
    if (record.status === "success") await delay(2000);
    await refreshUsage(candidate).catch(() => {});
  }
  if (record.error || logError) {
    const failure = record.error ?? { message: "Could not save the log." };
    throw Object.assign(new Error(failure.message), {
      result: {
        ...failure, ...(logError && { logError }), jobId: record.jobId,
        tokenSha256: record.tokenSha256, tokenDisabled: record.tokenDisabled ?? false, logPath,
      },
    });
  }
  return result;
}
