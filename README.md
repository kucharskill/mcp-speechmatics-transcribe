# Speechmatics Transcribe

Turn local audio and video recordings into searchable transcripts, speaker-labeled
subtitles, and readable Markdown with Speechmatics. Use the CLI for individual
files or connect the MCP server to a compatible client.
Requires Node.js 22.18+. FFmpeg is supplied automatically by the npm dependencies for supported platforms.

## Quick start

Set SPEECHMATICS_TOKENS in your environment, then run:

```sh
npx -y --prefer-online mcp-speechmatics-transcribe@latest recording.mp4
npx -y --prefer-online mcp-speechmatics-transcribe@latest --help
```

Alternatively, copy .env.example to a local .env, enter your tokens, and pass its path:

```sh
npx -y --prefer-online mcp-speechmatics-transcribe@latest --env-file /path/to/.env recording.mp4
```

Token entries are comma-separated. Each entry is a token or login:token.
Logins are optional. Keep credentials outside the repository.

## MCP

```json
{
  "mcpServers": {
    "mcp-speechmatics-transcribe": {
      "command": "npx",
      "args": ["-y", "--prefer-online", "mcp-speechmatics-transcribe@latest"],
      "env": {
        "SPEECHMATICS_TOKENS": "YOUR_API_TOKEN"
      }
    }
  }
}
```

On Windows, clients that require an executable path can use npx.cmd.
For a local env file, append --env-file and its absolute path.
With no file argument, the command starts the MCP server; the explicit mcp subcommand
also works. New npx launches resolve the current published package. An already
running MCP wrapper keeps its loaded code until restarted. For npx-managed
installations, individual tool calls resolve the latest CLI through npx.
Allow enough tool time for uploads and processing; the API timeout defaults to
900 seconds.

The transcribe tool requires an absolute file path. Optional parameters are model,
language, disableDiarization, audioEvents, and timeoutSeconds.
Missing credentials are reported when the tool is called; tool discovery remains available.

MP3, AAC, OGG, M4A, and FLAC files are uploaded unchanged, based on their file
extension. Other files are prepared automatically: FFmpeg first tries to copy
the first audio stream into an MP3, then encodes it to MP3 if copying fails.
Prepared audio stays in the output folder. Missing audio and
conversion failures are reported before upload. System FFmpeg and FFprobe are not
required. Keep npm optional dependencies enabled so the platform binary is installed.
FFmpeg is provided by @seydx/node-av-ffmpeg under its own licenses.

## Configuration

The `token_status` tool checks all configured tokens through the EU1
Batch usage endpoint. Optional `since` and `until` dates use YYYY-MM-DD; the default
start is 1970-01-01 (all available history) and the default end is today in UTC,
explicitly including the current day's usage. Results identify each key by its
configured login or a masked token. Excluded keys return `excluded` without an API
request. Successful requests return `active` and usage hours rounded to one decimal;
failures return `error` with available HTTP details. Short anonymous tokens are fully
masked. No raw token or token hash is returned.

Usage reflects the scope reported by Speechmatics and is not attributed exclusively
to an individual key. Successful access does not guarantee funds for another job.
Credits are omitted because the public usage API does not provide a balance.
Successful status checks update local usage snapshots used for rotation; token exclusions are unchanged.

Invocation arguments override process environment, followed by the selected env file
and built-in defaults. SPEECHMATICS_ENV_FILE or --env-file selects an env file.
Source installations otherwise load .env from the package directory.

| Variable | Default | Purpose |
| --- | --- | --- |
| SPEECHMATICS_TOKENS | Required | Comma-separated API tokens, optionally prefixed with login: |
| SPEECHMATICS_MODEL | enhanced | Transcription model |
| SPEECHMATICS_LANGUAGE | pl | Language code; use multi for multilingual models |
| SPEECHMATICS_DIARIZATION | speaker | Speaker attribution; MCP only exposes disabling it |
| SPEECHMATICS_AUDIO_EVENTS | true | Enable events for Standard and Enhanced |
| SPEECHMATICS_TIMEOUT_SECONDS | 900 | Upload and processing timeout in seconds |

Boolean environment variables accept true or false.

| Model | Use case |
| --- | --- |
| enhanced | Highest accuracy for a selected language |
| standard | Faster processing and archival transcription |
| melia-1 | Multilingual recordings and language switching; use language=multi |
| oak-1 | Multilingual healthcare recordings; use language=multi |

Melia 1 and Oak 1 support speaker diarization in Batch but do not support audio events.
Model capabilities are described in the [Speechmatics documentation](https://docs.speechmatics.com/speech-to-text/models).

## Output

Files are written under the operating system's temporary directory in
transcription/<input filename>/:

- Raw json-v2 transcript and segment JSON.
- WebVTT subtitles with voice spans such as <v.speaker S1>.
- Markdown with the filename, source folder, speaker labels, and paragraph start times.
- An automatically prepared MP3 when the input requires audio extraction or conversion.

Markdown paragraphs split at sentence boundaries after 30 seconds or 80 words, or
when the speaker changes. Polish speaker and known event labels are retained for
the existing output format. Unknown speaker labels and event types are preserved.
Audio events appear in Markdown and WebVTT at confidence >=0.90.

The shared transcription/logs.json contains two arrays: transcriptions and usage.
Existing transcription history is preserved when the log is first updated.
Transcription records include status, elapsed time, audio duration, model, language,
job ID, and token SHA-256. Usage snapshots include account identity, token SHA-256,
date range, retrieval times, job count, and hours rounded to one decimal. Exact
seconds are retained for comparisons and scheduling.

Before the first transcription, missing lifetime snapshots are fetched for active
accounts; snapshots ending before today are also refreshed. Selection prefers
available accounts with the lowest lifetime usage, including completed local jobs
newer than the usage snapshot. Running reservations distribute concurrent work;
reservations expire at the configured transcription timeout. Ties use round-robin
order. If usage is unavailable for an eligible account, selection falls back to
round-robin order with running reservations considered.

After every transcription attempt that reserved a token, its usage is refreshed.
Successful token_status reads also update usage. Updates use a file lock and an
atomic write, reject smaller counters and older date ranges, and never add repeated
API totals together. Usage failures preserve previous values and do not fail a
transcription. Provider reporting can lag; local pending usage is an estimate.
Token rotation skips credentials disabled after authentication, entitlement, or
exhausted-account-limit errors. HTTP 429 rate limits alone do not disable a token.
API transcription errors are returned without retrying on another account.

Audio is uploaded to Speechmatics in EU1. Transcription usage is billed by Speechmatics.
An API timeout can leave a remote job running; its ID is retained when available.

## License

MIT. This project is an independent client and is not affiliated with Speechmatics.
