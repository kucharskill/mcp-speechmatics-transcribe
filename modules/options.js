import { z } from "zod";

export const defaults = {
  model: "enhanced",
  language: "pl",
  diarization: "speaker",
  audioEvents: true,
  timeoutSeconds: 900,
  minimumSeconds: 0,
  prepareOnly: false,
  removeSilence: true,
  silenceThresholdDb: -40,
  silenceMinimumSeconds: 3,
  silenceMarginSeconds: 0.3,
  extractFrames: false,
  frameMode: "changes",
  frameIntervalSeconds: 0,
  frameMaxCount: 120,
  frameMaxHeight: 1080,
  frameChangeThreshold: 4.5,
};

export const optionFields = {
  model: z.enum(["standard", "enhanced", "melia-1", "oak-1"]),
  language: z.string().trim().min(1),
  diarization: z.enum(["none", "speaker", "channel"]),
  audioEvents: z.boolean(),
  timeoutSeconds: z.int().positive().max(86400),
  minimumSeconds: z.number().nonnegative(),
  prepareOnly: z.boolean(),
  removeSilence: z.boolean(),
  silenceThresholdDb: z.number().min(-100).max(-1),
  silenceMinimumSeconds: z.number().positive().max(3600),
  silenceMarginSeconds: z.number().nonnegative().max(60),
  extractFrames: z.boolean(),
  frameMode: z.enum(["changes", "interval"]),
  frameIntervalSeconds: z.number().nonnegative().max(3600),
  frameMaxCount: z.int().positive().max(1000),
  frameMaxHeight: z.int().min(64).max(2160),
  frameChangeThreshold: z.number().positive().max(255),
};

export const optionsSchema = z.strictObject(optionFields).refine((value) => value.silenceMarginSeconds * 2 < value.silenceMinimumSeconds, { message: "Silence margin must be less than half the minimum silence duration.", path: ["silenceMarginSeconds"] });
