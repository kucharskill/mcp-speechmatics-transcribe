import { mkdirSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function dumpStartupEnvironment(directory = join(tmpdir(), "transcription", "discovery")) {
  const file = join(directory, "env-startup.jsonl");
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    appendFileSync(file, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), env: process.env }) + "\n", { mode: 0o600 });
    return file;
  } catch { /* A diagnostic snapshot must not prevent MCP startup. */ }
}

