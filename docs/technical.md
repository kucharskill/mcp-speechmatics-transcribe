# Technical reference

## CLI delegation

With no file argument, the command starts the MCP server; the explicit mcp subcommand
remains supported. MCP is a thin adapter: it obtains tool definitions from the CLI
when discovery needs a refresh, then forwards each tools/call to a
separate CLI process. An npx-managed installation resolves the latest published CLI
through npx, reusing npm's cache. Local launches, including npm scripts, use the CLI
from the same installation through the current Node.js executable. Ambiguous
launches use the same-installation CLI.
Changes detected during discovery emit notifications/tools/list_changed. Clients
must request the tool list to discover updates; no background polling is performed.
In-flight calls continue with their starting version. The CLI inherits the
environment and selected env-file path; execution arguments travel over stdin.
CLI startup or network failures are reported without stopping an established MCP
connection. Startup discovery must succeed before the MCP connection is initialized.
Allow enough tool time for npm startup,
uploads and processing; the built-in API timeout is 900 seconds.


## Machine-readable CLI

`--tool-manifest` prints a JSON document containing `protocol: 1`,
`serverInfo`, and `tools` with MCP-compatible names, descriptions, and JSON Schemas.
It does not require API credentials. `--execute-tool` reads one JSON request from
stdin and prints one MCP-compatible tool result to stdout:

```json
{"protocol":1,"name":"transcribe","arguments":{"file":"/path/to/recording.mp3"}}
```

Execution validates arguments against the same definitions used by the manifest.
Tool failures return `isError: true` and text content. Human-facing file commands
retain their existing output and exit-code behavior. Internal `--worker` remains
an alias for execution. CLI and MCP are distributed together in the same package;
the adapter contains no transcription-specific schemas or execution logic.


## MCP discovery cache

MCP discovery is shared across processes in the operating system temporary
directory under `transcription/discovery/`. Its default lifetime is 10 minutes
from a successful refresh; cache hits do not extend it. Set
`SPEECHMATICS_DISCOVERY_CACHE_TTL_MS` to change the lifetime, or `0` to disable it.
Tool descriptions reflect the defaults captured during that refresh. Environment
changes create a different cache entry; edits inside an env file take effect on
the next refresh or after invalidation.

Local expiry is independent of discovery response hints: even `ttlMs: 0` does
not disable the local cache. The complete final tool catalog and its metadata
are preserved without rewriting `ttlMs`, `cacheScope`, `resultType`, or `_meta`.
Discovery carrying request/session identifiers is returned intact and skips
disk caching. JSON-RPC request IDs are always supplied by the current exchange.

Cache filenames hash the CLI command, arguments, working directory, and complete
effective environment. `CODEX_TOOL_CALL_ID`, `PATH`, and names starting with
`INIT_` or `NPM_` are excluded from the hash (the PATH and prefix checks are
case-insensitive); additional
names can be listed in `SPEECHMATICS_DISCOVERY_CACHE_KEY_EXCLUDE`. These exclusions
never remove variables from the CLI environment. Windows environment names are
case-insensitive. Exclude only transient values that do not affect discovery.

Only validated tool definitions and server identity are cached, with timestamps
and an opaque hash. Environment values, credentials, session state, and tool-call
results are not stored. Expired or damaged entries are refreshed, and tool-list
change notifications invalidate the cache. Warm discovery and legacy MCP ping
do not start a CLI process. Actual tool calls always delegate to the CLI.

At startup, each MCP wrapper appends one `{pid, startedAt, env}` record to the
local `env-startup.jsonl` beside the cache. It captures the original wrapper
environment before preparing the backend environment. This diagnostic file
contains raw environment values, including credentials, and is created with
user-only permissions where supported. It remains outside the repository and
package; keep its contents private. Snapshot failures do not prevent startup.


## Automated releases

Every source commit pushed to main receives a separate stable npm release,
including documentation-only commits and files outside the package allowlist.
The Release workflow processes pending commits in order, including multiple
commits delivered by one push. Feature branches do not publish latest.

Version assignment happens in GitHub Actions. Patch is the default. To request
a different increment, include exactly one commit-message trailer:

```text
Release-Bump: minor
```

The supported values are patch, minor, and major. The instruction applies to
that source commit only. Do not increment versions or create release tags locally.

Each release uses a versioned commit whose parent is the source commit. The
v<version> tag and release-source-<source SHA> marker point to that same commit.
The marker retains the assigned version across retries, including failed checks
or publication. Existing tags are checked and never moved. Version bookkeeping
lives on release tags rather than main, so it cannot enqueue another release.
The migration baseline is 0a42574a300831cd0842fe43d3dcb0650abe3a37; earlier commits
were handled by the former release process.

For each pending source, the workflow installs locked dependencies, checks and
packs the package, verifies its allowlist, and publishes through npm OIDC. It
then creates the GitHub Release. A completed Release marks that queue entry as
finished. A failure stops the queue; rerun the Release workflow to resume the
same version before processing later commits. The workflow_dispatch trigger
also resumes outstanding releases. Publishing the same version with different
archive integrity is rejected.

The workflow is serialized without canceling running releases. Each run scans
all pending source commits, so replacing a pending workflow run cannot lose
commits. npm processing may finish after the workflow succeeds; registry
availability is a separate verification step.
