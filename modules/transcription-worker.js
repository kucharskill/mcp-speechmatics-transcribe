import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

// Isolate media processing so cancellation can stop the whole FFmpeg process tree.
export function runTranscription(args, { signal } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../cli.js", import.meta.url)), "--execute-tool"], {
      shell: false, windowsHide: true, detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "inherit"], env: { ...process.env }, cwd: process.cwd(),
    });
    let output = "", failure, closed = false, stopping = false, escalation;
    const stop = (error) => {
      failure ??= error;
      if (closed || stopping) return;
      stopping = true;
      if (process.platform === "win32" && child.pid) {
        execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {
          if (!closed) child.kill();
        });
      } else if (child.pid) {
        try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill(); }
        escalation = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} }, 500);
        escalation.unref();
      } else child.kill();
    };
    const abort = () => stop(signal.reason ?? new DOMException("Transcription was cancelled.", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > 1024 * 1024) stop(new Error("Transcription worker response exceeded 1 MiB."));
    });
    child.on("error", error => { failure ??= error; });
    child.stdin.on("error", error => stop(error));
    child.once("close", (code, exitSignal) => {
      closed = true;
      clearTimeout(escalation);
      if (stopping && process.platform !== "win32" && child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
      signal?.removeEventListener("abort", abort);
      if (failure) { reject(failure); return; }
      if (code !== 0) { reject(new Error(`CLI process exited with ${exitSignal ?? code}.`)); return; }
      try {
        const result = JSON.parse(output);
        if (!Array.isArray(result?.content)) throw new Error("Missing tool content.");
        resolve(result);
      } catch { reject(new Error("Transcription worker returned an invalid response.")); }
    });
    child.stdin.end(JSON.stringify({ protocol: 1, name: "transcribe", arguments: args }));
  });
}
