export function buildTimeline(duration, silences, margin = 0.3) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Invalid audio duration.");
  const segments = [];
  let cursor = 0, compact = 0;
  const append = (start, end) => {
    if (end - start < 0.000001) return;
    segments.push({ originalStart: start, originalEnd: end, compactStart: compact, compactEnd: compact + end - start });
    compact += end - start;
  };
  for (const [start, end] of silences) {
    const from = Math.max(cursor, Math.min(duration, start + margin));
    const to = Math.max(from, Math.min(duration, end - margin));
    if (to <= from) continue;
    append(cursor, from); cursor = to;
  }
  append(cursor, duration);
  return { originalSeconds: duration, compactSeconds: compact, segments, timestamps: "original" };
}

export function originalTime(time, timeline, boundary = "start") {
  if (!Number.isFinite(time) || time < 0 || !timeline.segments.length) throw new Error("Invalid compact timestamp.");
  const tolerance = 0.1;
  if (time > timeline.compactSeconds + tolerance) throw new Error("Transcript timestamp exceeds the prepared audio duration.");
  const clipped = Math.min(time, timeline.compactSeconds);
  const segment = timeline.segments.find((entry) => boundary === "end" ? clipped <= entry.compactEnd : clipped < entry.compactEnd) ?? timeline.segments.at(-1);
  return segment.originalStart + Math.max(0, clipped - segment.compactStart);
}

export function restoreTranscript(transcript, timeline) {
  const result = structuredClone(transcript);
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if ((key === "start_time" || key === "end_time") && Number.isFinite(child)) value[key] = originalTime(child, timeline, key === "end_time" ? "end" : "start");
      else visit(child);
    }
    // Punctuation can have zero duration exactly on a cut boundary.
    if (Number.isFinite(value.start_time) && Number.isFinite(value.end_time) && value.end_time < value.start_time) value.end_time = value.start_time;
  };
  visit(result.results); visit(result.audio_events);
  result.media_preparation = { timestamps: "original", originalSeconds: timeline.originalSeconds, submittedSeconds: transcript.job?.duration ?? timeline.compactSeconds };
  if (result.job) result.job.duration = timeline.originalSeconds;
  return result;
}
