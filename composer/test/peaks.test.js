import { describe, it, expect } from 'vitest';
import { computePeaks, downsamplePeaks, buildPeakLevels, pickLevel, columnPeak } from '../src/model/peaks.js';

describe('peaks', () => {
  it('computes min/max pairs per block', () => {
    const ch = new Float32Array([0, 0.5, -0.5, 0.25, 1]);
    expect(Array.from(computePeaks(ch, 2))).toEqual([0, 0.5, -0.5, 0.25, 1, 1]);
  });

  it('downsamples by merging neighbours', () => {
    const p = new Float32Array([-0.1, 0.2, -0.3, 0.1, -0.05, 0.9]);
    expect(Array.from(downsamplePeaks(p)).map(v => +v.toFixed(2))).toEqual([-0.3, 0.2, -0.05, 0.9]);
  });

  it('builds levels and picks the coarsest one that still resolves pixels', () => {
    const ch = new Float32Array(44100 * 4).map((_, i) => Math.sin(i / 10));
    const lv = buildPeakLevels(ch, 44100, { base: 128, minPeaks: 16 });
    expect(lv.levels[0].samplesPerPeak).toBe(128);
    expect(lv.levels.length).toBeGreaterThan(3);
    // 80 px/s -> ~551 samples per pixel -> 512 level
    expect(pickLevel(lv, 80).samplesPerPeak).toBe(512);
    // very zoomed in -> base level
    expect(pickLevel(lv, 5000).samplesPerPeak).toBe(128);
  });

  it('reads a column peak over a time span', () => {
    const ch = new Float32Array(1000);
    ch[500] = 0.8; ch[501] = -0.6;
    const lv = buildPeakLevels(ch, 1000, { base: 10, minPeaks: 4 });
    const [min, max] = columnPeak(lv.levels[0], 1000, 0.49, 0.52);
    expect(max).toBeCloseTo(0.8);
    expect(min).toBeCloseTo(-0.6);
    expect(columnPeak(lv.levels[0], 1000, 5, 6)).toEqual([0, 0]);
  });
});
