const { createRequire } = require("node:module");
const { delimiter, dirname, join } = require("node:path");
const { platform, arch } = process;
const musl = platform === "linux" && !process.report.getReport().header.glibcVersionRuntime;
const variant = `${platform}-${arch}${musl ? "-musl" : ""}`;
let provider;
for (const directory of process.env.PATH.split(delimiter)) {
  if (!/[\\/]node_modules[\\/]\.bin$/.test(directory)) continue;
  try {
    const candidate = createRequire(join(dirname(directory), "@seydx/node-av-ffmpeg/package.json"));
    candidate.resolve("./package.json");
    provider = candidate;
    break;
  } catch { /* Continue through npm's injected dependency directories. */ }
}
if (!provider) throw new Error("npm exec did not provide the FFmpeg package.");
const command = provider.resolve(`@seydx/node-av-ffmpeg-${variant}/ffmpeg${platform === "win32" ? ".exe" : ""}`);
process.stdout.write(JSON.stringify({ command }));
