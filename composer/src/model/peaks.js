/**
 * Waveform peaks: interleaved [min, max] pairs per block of samples.
 * Pure functions over Float32Arrays, no DOM or audio dependencies.
 */

export const BASE_SAMPLES_PER_PEAK = 128;

/** Min/max pairs for every `samplesPerPeak` samples of one channel. */
export function computePeaks(channel, samplesPerPeak = 512) {
  const numPeaks = Math.ceil(channel.length / samplesPerPeak);
  const peaks = new Float32Array(numPeaks * 2);
  for (let i = 0; i < numPeaks; i++) {
    let min = 1, max = -1;
    const start = i * samplesPerPeak;
    const end = Math.min(start + samplesPerPeak, channel.length);
    for (let j = start; j < end; j++) {
      const val = channel[j];
      if (val < min) min = val;
      if (val > max) max = val;
    }
    if (start >= end) { min = 0; max = 0; }
    peaks[i * 2] = min;
    peaks[i * 2 + 1] = max;
  }
  return peaks;
}

/** Halve a peak array's resolution by merging neighbouring pairs. */
export function downsamplePeaks(peaks) {
  const n = peaks.length / 2;
  const m = Math.ceil(n / 2);
  const out = new Float32Array(m * 2);
  for (let i = 0; i < m; i++) {
    const a = 2 * i, b = 2 * i + 1;
    const hasB = b < n;
    out[i * 2] = hasB ? Math.min(peaks[a * 2], peaks[b * 2]) : peaks[a * 2];
    out[i * 2 + 1] = hasB ? Math.max(peaks[a * 2 + 1], peaks[b * 2 + 1]) : peaks[a * 2 + 1];
  }
  return out;
}

/**
 * Multi-resolution peaks ("mipmaps"): level k holds one pair per base * 2^k samples.
 * @returns {{sampleRate:number, levels:Array<{samplesPerPeak:number, data:Float32Array}>}}
 */
export function buildPeakLevels(channel, sampleRate, { base = BASE_SAMPLES_PER_PEAK, minPeaks = 64 } = {}) {
  const levels = [];
  let data = computePeaks(channel, base);
  let spp = base;
  levels.push({ samplesPerPeak: spp, data });
  while (data.length / 2 > minPeaks) {
    data = downsamplePeaks(data);
    spp *= 2;
    levels.push({ samplesPerPeak: spp, data });
  }
  return { sampleRate, levels };
}

/**
 * Coarsest level that still gives at least one peak per pixel at this zoom.
 */
export function pickLevel(peakLevels, pixelsPerSecond) {
  const samplesPerPixel = peakLevels.sampleRate / pixelsPerSecond;
  let chosen = peakLevels.levels[0];
  for (const level of peakLevels.levels) {
    if (level.samplesPerPeak <= samplesPerPixel) chosen = level;
    else break;
  }
  return chosen;
}

/**
 * Min/max for the pixel column covering source seconds [t0, t1) in a level.
 * @returns {[number, number]}
 */
export function columnPeak(level, sampleRate, t0, t1) {
  const n = level.data.length / 2;
  let i0 = Math.floor((t0 * sampleRate) / level.samplesPerPeak);
  let i1 = Math.ceil((t1 * sampleRate) / level.samplesPerPeak);
  i0 = Math.max(0, i0);
  i1 = Math.min(n, Math.max(i1, i0 + 1));
  let min = 1, max = -1;
  for (let i = i0; i < i1; i++) {
    const lo = level.data[i * 2];
    const hi = level.data[i * 2 + 1];
    if (lo < min) min = lo;
    if (hi > max) max = hi;
  }
  if (min > max) return [0, 0];
  return [min, max];
}
