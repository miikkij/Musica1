import { describe, it, expect } from 'vitest';
import { decodeInt8Peaks } from '../src/model/peak-codec.js';
import { pickLevel, columnPeak } from '../src/model/peaks.js';

describe('decodeInt8Peaks', () => {
  it('scales to -1..1 and builds coarser levels', () => {
    const blocks = 1000;
    const raw = new Int8Array(blocks * 2);
    for (let i = 0; i < blocks; i++) { raw[2 * i] = -64; raw[2 * i + 1] = 127; }
    raw[2 * 999] = -127;
    const levels = decodeInt8Peaks(raw.buffer, 44100, 256);
    expect(levels.sampleRate).toBe(44100);
    expect(levels.levels[0].samplesPerPeak).toBe(256);
    expect(levels.levels[0].data[1]).toBe(1);
    expect(levels.levels[0].data[0]).toBeCloseTo(-64 / 127);
    const last = levels.levels.at(-1);
    expect(last.data.length / 2).toBeLessThanOrEqual(64);
    expect(last.samplesPerPeak).toBe(256 * 2 ** (levels.levels.length - 1));
    // the -127 at the end survives downsampling
    expect(last.data[last.data.length - 2]).toBe(-1);
  });

  it('works with the waveform level picker', () => {
    const raw = new Int8Array(4 * 2).fill(0);
    raw[5] = 100;
    const levels = decodeInt8Peaks(raw, 1024, 256);
    const level = pickLevel(levels, 1);
    const [, max] = columnPeak(level, 1024, 0.5, 0.75);
    expect(max).toBeCloseTo(100 / 127);
  });

  it('ignores a trailing odd byte and empty input', () => {
    expect(decodeInt8Peaks(new Int8Array(3), 8000, 256).levels[0].data.length).toBe(2);
    expect(decodeInt8Peaks(new Int8Array(0), 8000, 256).levels).toHaveLength(1);
  });
});
