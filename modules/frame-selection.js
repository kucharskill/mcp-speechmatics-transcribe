const scanSize = 96;
const sampleSize = scanSize ** 2;

export function describeSample(current, previous) {
  const signature = new Uint8Array(sampleSize / 9);
  let change = 0;
  let left = scanSize;
  let top = scanSize;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < scanSize; y += 3) {
    for (let x = 0; x < scanSize; x += 3) {
      let sum = 0;
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          const index = (y + dy) * scanSize + x + dx;
          const difference = Math.abs(current[index] - previous[index]);
          sum += current[index];
          change += difference;
          if (difference >= 24) {
            left = Math.min(left, x + dx);
            right = Math.max(right, x + dx);
            top = Math.min(top, y + dy);
            bottom = Math.max(bottom, y + dy);
          }
        }
      }
      signature[(y / 3) * (scanSize / 3) + x / 3] = Math.round(sum / 9);
    }
  }
  const width = right - left + 1;
  const height = bottom - top + 1;
  const bounds = width >= 3 && height >= 3 ? { left, top, width, height } : null;
  return { signature, change: change / sampleSize, bounds };
}

function quantile(values, fraction) {
  return values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) * fraction)];
}

function frameDifference(a, b) {
  let difference = 0;
  let local = 0;
  const stride = scanSize / 3;
  for (let y = 0; y < stride; y += 4) {
    for (let x = 0; x < stride; x += 4) {
      let block = 0;
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 4; dx++) {
          const i = (y + dy) * stride + x + dx;
          block += Math.abs(a.signature[i] - b.signature[i]);
        }
      }
      difference += block;
      local = Math.max(local, block / 16);
    }
  }
  return { average: difference / a.signature.length, local };
}

function similar(a, b, detail = false, threshold = 4.5) {
  const { average, local } = frameDifference(a, b);
  return average < threshold && (!detail || local < threshold * 2);
}

export function selectFrames(samples, options) {
  if (!samples.length) return [];
  if (options.frameMode === "interval") {
    const count = Math.min(samples.length, options.frameMaxCount);
    return Array.from({length: count}, (_, i) => samples[count === 1 ? 0 : Math.round(i * (samples.length - 1) / (count - 1))]);
  }
  const duration = samples.at(-1).time;
  const budget = Math.min(options.frameMaxCount, 12 + 4 * Math.ceil(Math.log2(Math.max(1, duration / 30))));
  const activity = samples.map((sample, i) => {
    const neighborhood = samples.slice(Math.max(0, i - 1), i + 2).map(other => other.change);
    return Math.max(quantile(neighborhood, 0.5), sample.change * 0.55);
  });
  const baseline = quantile(activity, 0.25);
  const floor = Math.max(0.5, baseline * 1.25);
  const active = activity.filter(change => change > floor);
  const selected = [samples[0]];
  if (!active.length) return selected;
  const ceiling = quantile(active, 0.90);
  const strong = activity.map(change => Math.max(0, Math.min(ceiling, change) - floor));
  const quiet = activity.map(change => Math.sqrt(Math.max(0, Math.min(ceiling, change) - baseline * 0.7)));
  const strongTotal = strong.reduce((sum, change) => sum + change, 0);
  const quietTotal = quiet.reduce((sum, change) => sum + change, 0);
  const minGap = Math.min(0.85, duration / 24);

  const cumulative = [];
  let total = 0;
  for (let i = 0; i < samples.length; i++) {
    total += 0.65 * strong[i] / Math.max(strongTotal, 1e-9) + 0.35 * quiet[i] / Math.max(quietTotal, 1e-9);
    cumulative.push(total);
  }
  function eligible(sample, detail = false) {
    return selected.every(other => {
      const distance = Math.abs(other.time - sample.time);
      return distance >= minGap && (distance >= 4 || !similar(sample, other, detail, options.frameChangeThreshold));
    });
  }
  function add(sample, detail = false) {
    if (selected.length < budget && eligible(sample, detail)) selected.push(sample);
  }

  // Small follow-through changes are easily missed by a score averaged over the whole frame.
  const cuts = samples.filter(({ index, change }) =>
    change > Math.max(12, ceiling * 1.5)
    && change > 1.6 * Math.max(samples[index - 1]?.change ?? 0, samples[index + 1]?.change ?? 0),
  );
  const transitions = [];
  for (const [cutIndex, cut] of cuts.entries()) {
    const nextCut = cuts[cutIndex + 1]?.time ?? Infinity;
    for (let i = cut.index + 1; i < samples.length; i++) {
      const after = samples[i];
      if (after.time >= nextCut || after.time > cut.time + 1.8) break;
      if (after.time < cut.time + 1.1) continue;
      const { average, local } = frameDifference(cut, after);
      if (average < 4.5 && local >= 9) {
        transitions.push({ cut, after, score: local / (1 + average) });
      }
    }
  }
  transitions.sort((a, b) => b.score - a.score);
  const followed = [];
  for (const { cut, after } of transitions) {
    if (followed.length >= Math.ceil(budget / 8)) break;
    if (followed.some(other => Math.abs(other.time - cut.time) < 2)) continue;
    add(cut, true);
    add(after, true);
    followed.push(cut);
  }

  let index = 0;
  for (let i = 0; i < budget - 1; i++) {
    const target = (i + 0.5) / (budget - 1);
    while (index < samples.length - 1 && cumulative[index] < target) index++;
    add(samples[index]);
  }
  while (selected.length < budget) {
    let best;
    let bestScore = 0;
    for (const sample of samples) {
      if (!eligible(sample)) continue;
      const distance = Math.min(...selected.map(other => Math.abs(sample.time - other.time)));
      const motion = Math.min(ceiling, activity[sample.index]);
      const score = distance * Math.sqrt(Math.max(0, motion - baseline * 0.7));
      if (score > bestScore) {
        best = sample;
        bestScore = score;
      }
    }
    if (!best) break;
    add(best);
  }
  return selected.sort((a, b) => a.time - b.time);
}

