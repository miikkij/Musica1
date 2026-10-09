/**
 * Decode server waveform peaks (GET /api/clips/{path}/peaks, format "int8-minmax")
 * into the multi-resolution levels used by view/waveform.js. Pure, no DOM.
 */
import { downsamplePeaks } from './peaks.js';

/**
 * @param {ArrayBuffer|Int8Array} bytes  interleaved [min, max] per block, scaled by 127
 * @param {number} sampleRate
 * @param {number} samplesPerPeak
 * @returns {{sampleRate:number, levels:Array<{samplesPerPeak:number, data:Float32Array}>}}
 */
export function decodeInt8Peaks(bytes, sampleRate, samplesPerPeak, { minPeaks = 64 } = {}) {
  const raw = bytes instanceof Int8Array ? bytes : new Int8Array(bytes);
  const n = raw.length - (raw.length % 2);
  let data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = raw[i] / 127;
  const levels = [{ samplesPerPeak, data }];
  let spp = samplesPerPeak;
  while (data.length / 2 > minPeaks) {
    data = downsamplePeaks(data);
    spp *= 2;
    levels.push({ samplesPerPeak: spp, data });
  }
  return { sampleRate, levels };
}
