export function formatTime(seconds, { filename = false, milliseconds = false } = {}) {
  const value = milliseconds ? Math.round(Math.max(0, seconds) * 1000) : Math.floor(Math.max(0, seconds)) * 1000;
  const parts = [Math.floor(value / 3600000), Math.floor(value / 60000) % 60, Math.floor(value / 1000) % 60].map((n) => String(n).padStart(2, "0"));
  const text = parts.join(filename ? "-" : ":");
  return milliseconds ? text + (filename ? "-" : ".") + String(value % 1000).padStart(3, "0") : text;
}
