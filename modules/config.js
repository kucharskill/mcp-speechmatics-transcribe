import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";
import { defaults, optionsSchema } from "./options.js";

const booleanSetting = z.enum(["true", "false"]).transform((value) => value === "true");
const environmentSchema = z.object({
  SPEECHMATICS_MINIMUM_SECONDS: z.coerce.number().optional(),
  SPEECHMATICS_PREPARE_ONLY: booleanSetting.optional(),
  SPEECHMATICS_REMOVE_SILENCE: booleanSetting.optional(),
  SPEECHMATICS_SILENCE_THRESHOLD_DB: z.coerce.number().optional(),
  SPEECHMATICS_SILENCE_MINIMUM_SECONDS: z.coerce.number().optional(),
  SPEECHMATICS_SILENCE_MARGIN_SECONDS: z.coerce.number().optional(),
  SPEECHMATICS_EXTRACT_FRAMES: booleanSetting.optional(),
  SPEECHMATICS_FRAME_MODE: z.string().optional(),
  SPEECHMATICS_FRAME_INTERVAL_SECONDS: z.coerce.number().optional(),
  SPEECHMATICS_FRAME_MAX_COUNT: z.coerce.number().optional(),
  SPEECHMATICS_FRAME_MAX_HEIGHT: z.coerce.number().optional(),
  SPEECHMATICS_FRAME_CHANGE_THRESHOLD: z.coerce.number().optional(),
  SPEECHMATICS_MODEL: z.string().optional(),
  SPEECHMATICS_LANGUAGE: z.string().optional(),
  SPEECHMATICS_DIARIZATION: z.string().optional(),
  SPEECHMATICS_AUDIO_EVENTS: booleanSetting.optional(),
  SPEECHMATICS_TIMEOUT_SECONDS: z.coerce.number().int().positive().optional(),
});
const tokenSchema = z.array(z.object({
  login: z.string().optional(),
  token: z.string().trim().min(1),
})).min(1);

export function parseTokens(source) {
  const tokens = source.split(",").map((entry) => {
    const separator = entry.indexOf(":");
    return separator === -1
      ? { token: entry.trim() }
      : { login: entry.slice(0, separator).trim(), token: entry.slice(separator + 1).trim() };
  });
  const parsed = tokenSchema.safeParse(tokens);
  if (!parsed.success) throw new Error("SPEECHMATICS_TOKENS contains an empty token. Use token or login:token, separated by commas.");
  return parsed.data;
}

export async function loadConfig(overrides = {}, { requireTokens = true, allowPreparation = false } = {}) {
  const environment = { ...process.env };
  const loaded = dotenv.config({
    path: process.env.SPEECHMATICS_ENV_FILE ?? fileURLToPath(new URL("../.env", import.meta.url)),
    processEnv: environment,
    quiet: true,
  });
  if (loaded.error && loaded.error.code !== "ENOENT") throw loaded.error;

  const env = environmentSchema.parse(environment);
  const environmentOptions = {
    minimumSeconds: env.SPEECHMATICS_MINIMUM_SECONDS,
    prepareOnly: env.SPEECHMATICS_PREPARE_ONLY,
    removeSilence: env.SPEECHMATICS_REMOVE_SILENCE,
    silenceThresholdDb: env.SPEECHMATICS_SILENCE_THRESHOLD_DB,
    silenceMinimumSeconds: env.SPEECHMATICS_SILENCE_MINIMUM_SECONDS,
    silenceMarginSeconds: env.SPEECHMATICS_SILENCE_MARGIN_SECONDS,
    extractFrames: env.SPEECHMATICS_EXTRACT_FRAMES,
    frameMode: env.SPEECHMATICS_FRAME_MODE,
    frameIntervalSeconds: env.SPEECHMATICS_FRAME_INTERVAL_SECONDS,
    frameMaxCount: env.SPEECHMATICS_FRAME_MAX_COUNT,
    frameMaxHeight: env.SPEECHMATICS_FRAME_MAX_HEIGHT,
    frameChangeThreshold: env.SPEECHMATICS_FRAME_CHANGE_THRESHOLD,
    model: env.SPEECHMATICS_MODEL,
    language: env.SPEECHMATICS_LANGUAGE,
    diarization: env.SPEECHMATICS_DIARIZATION,
    audioEvents: env.SPEECHMATICS_AUDIO_EVENTS,
    timeoutSeconds: env.SPEECHMATICS_TIMEOUT_SECONDS,
  };
  const defined = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  const options = optionsSchema.parse({
    ...defaults, ...defined(environmentOptions), ...defined(overrides),
  });
  const needsTokens = requireTokens && !(allowPreparation && options.prepareOnly);
  if (needsTokens && environment.SPEECHMATICS_TOKENS === undefined) throw new Error("Set SPEECHMATICS_TOKENS in the process environment or .env file.");
  const tokens = needsTokens ? parseTokens(environment.SPEECHMATICS_TOKENS) : [];
  return { tokens, options };
}
