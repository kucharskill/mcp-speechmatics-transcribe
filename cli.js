#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Command, Option } from "commander";
import { defaults, optionFields } from "./modules/options.js";
import { transcribe } from "./modules/transcribe.js";

const { version } = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));
const program = new Command()
  .name("mcp-speechmatics-transcribe")
  .version(version)
  .description("Transcribe audio and video files to JSON, WebVTT, and Markdown.")
  .option("--env-file <path>", "Load an explicit .env file (also supported through SPEECHMATICS_ENV_FILE)")
  .option("--tool-manifest", "Print tool names, descriptions, and JSON Schemas as JSON")
  .option("--execute-tool", "Execute a JSON tool request read from stdin")
  .argument("[file]", "Path to an audio or video file")
  .addOption(new Option("--model <model>", `Model (default: ${defaults.model})`).choices(optionFields.model.options))
  .option("--language <code>", `Language (default: ${defaults.language}); use multi with multilingual models`)
  .addOption(new Option("--diarization <mode>", `Diarization (default: ${defaults.diarization})`).choices(optionFields.diarization.options))
  .option("--minimum-seconds <seconds>", "Skip audio shorter than this after preparation (default: 0)", Number)
  .option("--prepare-only", "Prepare media and screenshots without credentials or API calls")
  .option("--remove-silence", "Remove silence before upload (enabled by default)")
  .option("--no-remove-silence", "Disable silence removal")
  .option("--silence-threshold-db <db>", "Silence threshold in dB", Number)
  .option("--silence-minimum-seconds <seconds>", "Minimum silence duration", Number)
  .option("--silence-margin-seconds <seconds>", "Retained silence margin", Number)
  .option("--extract-frames", "Extract optional screenshots for notes")
  .option("--no-extract-frames", "Disable frame extraction")
  .option("--frame-mode <mode>", "changes (adaptive) or interval")
  .option("--frame-interval-seconds <seconds>", "Candidate spacing; 0 selects automatic spacing", Number)
  .option("--frame-max-count <count>", "Maximum PNG count across the entire video", Number)
  .option("--frame-max-height <pixels>", "Maximum PNG height", Number)
  .option("--frame-change-threshold <value>", "Pixel similarity threshold; higher removes more near-duplicates", Number)
  .option("--audio-events", "Detect laughter, music, and applause with Standard or Enhanced (enabled by default)")
  .option("--no-audio-events", "Disable audio event detection")
  .option("--timeout-seconds <seconds>", `API timeout (default: ${defaults.timeoutSeconds} seconds)`, Number)
  .addHelpText("after", "\nPrecedence: CLI arguments, process environment, .env, built-in defaults.")
  .hook("preAction", () => {
    const { envFile } = program.opts();
    if (envFile) process.env.SPEECHMATICS_ENV_FILE = resolve(envFile);
  })
  .action(async (file, { envFile, toolManifest, executeTool, ...options }) => {
    if (toolManifest) {
      const { getToolManifest } = await import("./modules/tools.js");
      console.log(JSON.stringify(await getToolManifest()));
      return;
    }
    if (executeTool) {
      const { serveExecution } = await import("./modules/cli-protocol.js");
      await serveExecution();
      return;
    }
    if (!file) {
      await import("./mcp.js");
      return;
    }
    try {
      console.log(JSON.stringify(await transcribe(file, options), null, 2));
    } catch (error) {
      console.error(JSON.stringify(error.result ?? { message: error.message }, null, 2));
      process.exitCode = 1;
    }
  });

program.command("mcp")
  .description("Start the MCP server over stdio")
  .action(async () => { await import("./mcp.js"); });

if (process.argv.length === 3 && process.argv[2] === "--worker") {
  const { serveExecution } = await import("./modules/cli-protocol.js");
  await serveExecution();
} else {
  await program.parseAsync();
}
