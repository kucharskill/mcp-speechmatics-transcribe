import { z } from "zod";
import { optionFields } from "./options.js";
import { transcribe } from "./transcribe.js";
import { loadConfig } from "./config.js";
import { readFile } from "node:fs/promises";
import { tokenStatus } from "./token-status.js";

export const description = "Transcribe local audio and video files through the Speechmatics Batch API.";

export function absoluteFileSchema(platform = process.platform) {
  const pattern = platform === "win32"
    ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$))/
    : /^\//;
  return z.string().min(1).regex(pattern, "file must be an absolute path on the server's operating system.")
    .describe("Absolute path to a local audio or video file on the server. Relative paths are rejected; Windows paths require a drive or UNC share.");
}

export function createTools(configuredDefaults) {
  return {
    transcribe: {
      definition: {
        description: `${description} Silence removal is enabled by default for every format. Optional adaptive video screenshots can help create illustrated notes. JSON, Markdown, subtitles, and PNG names use original recording timestamps. FFmpeg and screenshots use shared npm libraries with a managed binary cache. Return paths to JSON, segments, WebVTT subtitles, Markdown, timeline, and optional frames.`,
        inputSchema: z.strictObject({
          file: absoluteFileSchema(),
          model: optionFields.model.optional().describe(`Configured default: ${configuredDefaults.model}. enhanced: highest accuracy for a selected language. standard: faster processing and archival transcription. melia-1: MULTILANGUAGE, language switching within recordings. oak-1: MULTILANGUAGE, healthcare recordings. Use language=multi for melia-1 and oak-1; neither supports audio events.`),
          language: optionFields.language.optional().describe(`Configured default: ${configuredDefaults.language}. Language code such as pl or en for enhanced/standard. Use multi for MULTILANGUAGE models melia-1 and oak-1.`),
          disableDiarization: z.boolean().optional().describe(`Configured speaker diarization: ${configuredDefaults.diarization === "none" ? "disabled" : "enabled"}. Set true to disable it. Omit or pass false to use the server setting.`),
          audioEvents: optionFields.audioEvents.optional().describe(`Configured default: ${configuredDefaults.audioEvents}. Detect laughter, music, and applause with Standard/Enhanced. Automatically disabled for melia-1/oak-1. Set false to disable.`),
          minLength: optionFields.minLength.optional().describe(`Configured default: ${configuredDefaults.minLength}. Skip when retained audio is shorter than this many seconds, before any API call.`),
          removeSilence: optionFields.removeSilence.optional().describe(`Configured default: ${configuredDefaults.removeSilence}. Remove silence from any supported input before sending audio; false disables it.`),
          silenceThresholdDb: optionFields.silenceThresholdDb.optional().describe(`Configured default: ${configuredDefaults.silenceThresholdDb}. Silence detection threshold in dB; quiet speech may require a lower threshold.`),
          silenceMinimumSeconds: optionFields.silenceMinimumSeconds.optional().describe(`Configured default: ${configuredDefaults.silenceMinimumSeconds}. Minimum silence duration in seconds before a cut.`),
          silenceMarginSeconds: optionFields.silenceMarginSeconds.optional().describe(`Configured default: ${configuredDefaults.silenceMarginSeconds}. Seconds retained on both sides of a silent interval; less than half the minimum duration.`),
          extractFrames: optionFields.extractFrames.optional().describe(`Configured default: ${configuredDefaults.extractFrames}. Optional video screenshots may help create notes or identify slides. Enable only when useful; no images are interpreted. Audio-only inputs report no_video.`),
          frameMode: optionFields.frameMode.optional().describe(`Configured default: ${configuredDefaults.frameMode}. changes: adaptive selection based on visual activity and local changes; interval: evenly distributed candidates. Both cover the full retained video.`),
          frameIntervalSeconds: optionFields.frameIntervalSeconds.optional().describe(`Configured default: ${configuredDefaults.frameIntervalSeconds}. Candidate spacing in seconds; 0 is automatic. Short-lived changes between samples can be missed.`),
          frameMaxCount: optionFields.frameMaxCount.optional().describe(`Configured default: ${configuredDefaults.frameMaxCount}. Maximum images across the entire retained video, not a cutoff at its beginning. Adaptive selection may return fewer.`),
          frameMaxHeight: optionFields.frameMaxHeight.optional().describe(`Configured default: ${configuredDefaults.frameMaxHeight}. Maximum PNG height in pixels, without upscaling.`),
          frameChangeThreshold: optionFields.frameChangeThreshold.optional().describe(`Configured default: ${configuredDefaults.frameChangeThreshold}. Average grayscale pixel-difference threshold for near-duplicate suppression; higher retains fewer similar images.`),
          timeoutSeconds: optionFields.timeoutSeconds.optional().describe(`Configured default: ${configuredDefaults.timeoutSeconds} seconds. Upload and API processing timeout, independent of recording duration.`),
        }),
      },
      execute: async ({ file, disableDiarization, ...options }) => {
        try {
          const result = await transcribe(file, {
            ...options,
            ...(disableDiarization && { diarization: "none" }),
          });
          return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) {
          const result = error.result ?? { message: error.message };
          return { isError: true, content: [{ type: "text", text: JSON.stringify(result) }] };
        }
      },
    },
    token_status: {
      definition: {
        description: "Check configured tokens and read Batch usage from Speechmatics. Default scope is lifetime (1970-01-01 through today). Hours are rounded to one decimal. Successful reads update local usage snapshots used for token selection; exclusions are unchanged. Excluded tokens are reported without API requests. Identity is the configured login or a masked token. API access does not guarantee funds for transcription. Usage is returned in the API's scope, not attributed exclusively to a key.",
        inputSchema: z.strictObject({
          since: z.iso.date().optional().describe("Inclusive start date YYYY-MM-DD. Defaults to 1970-01-01 for all available history. If since equals until, the start moves back one UTC day; returned dates show the actual queried scope."),
          until: z.iso.date().optional().describe("Inclusive end date YYYY-MM-DD. Defaults explicitly to today in UTC, including the current day's usage."),
        }),
        annotations: { readOnlyHint: false },
      },
      execute: async (options, { signal } = {}) => {
        try {
          const result = await tokenStatus(options, { signal });
          return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) {
          return { isError: true, content: [{ type: "text", text: JSON.stringify({ message: error.message }) }] };
        }
      },
    },
  };
}

export async function executeTool(name, args, context = {}) {
  const { options } = await loadConfig({}, { requireTokens: false });
  const tools = createTools(options);
  if (!Object.hasOwn(tools, name)) throw new Error("Unknown tool: " + name);
  const tool = tools[name];
  return tool.execute(tool.definition.inputSchema.parse(args), context);
}

export async function getToolManifest() {
  const { options } = await loadConfig({}, { requireTokens: false });
  const { name, version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  return {
    protocol: 1,
    serverInfo: { name, version, title: "Speechmatics Transcribe", description },
    tools: Object.entries(createTools(options)).map(([toolName, { definition }]) => ({
      ...definition,
      name: toolName,
      inputSchema: z.toJSONSchema(definition.inputSchema, { target: "draft-7" }),
    })),
  };
}
