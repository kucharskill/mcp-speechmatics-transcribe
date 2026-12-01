import { Server, PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/server";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { dumpStartupEnvironment } from "./modules/startup-diagnostics.js";
import { executeTool, getToolManifest } from "./modules/tools.js";
import { runTranscription } from "./modules/transcription-worker.js";

dumpStartupEnvironment();
let era;
const lifetime = new AbortController();
class LocalTransport extends StdioServerTransport {
  async start() {
    const dispatch = this.onmessage;
    this.onmessage = (message, extra) => {
      const modern = message.params?._meta && Object.hasOwn(message.params._meta, PROTOCOL_VERSION_META_KEY);
      if (era !== "modern" && !modern && message.jsonrpc === "2.0" && message.method === "ping"
        && (typeof message.id === "string" || typeof message.id === "number")) {
        this.send({ jsonrpc: "2.0", id: message.id, result: {} }).catch((error) => this.onerror?.(error));
        return;
      }
      if (message.method === "notifications/tools/list_changed" && message.id === undefined) {
        return;
      }
      dispatch?.(message, extra);
    };
    return super.start();
  }
}

async function createServer(context) {
  era = context.era;
  let manifest = await getToolManifest();
  const server = new Server(manifest.serverInfo, {
    instructions: manifest.serverInfo.description,
    capabilities: { tools: { listChanged: true } },
  });
  server.setRequestHandler("tools/list", async () => {
    const latest = await getToolManifest();
    const changed = JSON.stringify(latest.tools) !== JSON.stringify(manifest.tools);
    manifest = latest;
    if (changed) {
      await server.sendToolListChanged();
    }
    const { protocol, serverInfo, ...result } = manifest;
    return result;
  });
  server.setRequestHandler("tools/call", async ({ params }, context) => {
    try {
      const requestSignal = context?.mcpReq.signal;
      const signal = requestSignal ? AbortSignal.any([requestSignal, lifetime.signal]) : lifetime.signal;
      return params.name === "transcribe"
        ? await runTranscription(params.arguments ?? {}, { signal })
        : await executeTool(params.name, params.arguments ?? {}, { signal });
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ message: error.message }) }] };
    }
  });
  return server;
}

const handle = serveStdio(createServer, { transport: new LocalTransport() });
process.stdin.once("end", () => lifetime.abort());
const stop = () => {
  lifetime.abort();
  handle.close().catch(() => {}).finally(() => process.stdin.pause());
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
