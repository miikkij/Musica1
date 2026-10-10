import { describe, it, expect } from 'vitest';
import {
  ampToDb, dbToFraction, peakOf, meanSquare, PeakMeter, ShortTermLoudness, formatLufs, lufsFromMeanSquare,
  CLIP_AMP, METER_FLOOR_DB, pruneTrackMeters,
} from '../src/model/meter.js';

describe('pruneTrackMeters', () => {
  it('drops meters of tracks that no longer exist', () => {
    const m = new Map([['a', 1], ['b', 2], ['c', 3]]);
    expect(pruneTrackMeters(m, ['a', 'c', 'z'])).toBe(1);
    expect([...m.keys()]).toEqual(['a', 'c']);
    expect(pruneTrackMeters(m, [])).toBe(2);
    expect(m.size).toBe(0);
  });
});

describe('levels', () => {
  it('converts amplitude to dB and to a 0..1 meter fraction', () => {
    expect(ampToDb(1)).toBeCloseTo(0, 9);
    expect(ampToDb(0.5)).toBeCloseTo(-6.02, 2);
    expect(ampToDb(0)).toBe(-Infinity);
    expect(dbToFraction(0)).toBe(1);
    expect(dbToFraction(METER_FLOOR_DB)).toBe(0);
    expect(dbToFraction(-Infinity)).toBe(0);
    expect(dbToFraction(6)).toBe(1);
    expect(dbToFraction(METER_FLOOR_DB / 2)).toBeCloseTo(0.5, 6);
  });

  it('finds the peak and the mean square of the last n samples without allocating', () => {
    const buf = new Float32Array([0.1, -0.8, 0.3, 0.5, -0.2]);
    expect(peakOf(buf)).toBeCloseTo(0.8, 6);
    expect(peakOf(buf, 2)).toBeCloseTo(0.5, 6); // only the last two
    expect(meanSquare(new Float32Array([1, -1, 1, -1]))).toBeCloseTo(1, 9);
    expect(meanSquare(new Float32Array([0, 0, 0.5, 0.5]), 2)).toBeCloseTo(0.25, 9);
    expect(meanSquare(new Float32Array(4), 0)).toBe(0);
  });
});

describe('PeakMeter ballistics', () => {
  it('rises instantly, falls at the decay rate, holds the peak, latches clipping', () => {
    const m = new PeakMeter({ holdMs: 1000, decayDbPerSec: 20 });
    m.update(0.5, 0);
    expect(m.levelDb).toBeCloseTo(-6.02, 1);
    expect(m.holdDb).toBeCloseTo(-6.02, 1);
    m.update(0, 500);             // 0.5 s later: fell 10 dB, hold stays
    expect(m.levelDb).toBeCloseTo(-16.02, 1);
    expect(m.holdDb).toBeCloseTo(-6.02, 1);
    m.update(0, 1600);            // hold expired: it falls back to the level
    expect(m.holdDb).toBeCloseTo(m.levelDb, 6);
    expect(m.clipped).toBe(false);
    m.update(CLIP_AMP, 1700);
    m.update(0.1, 1800);
    expect(m.clipped).toBe(true);
    m.reset();
    expect(m.clipped).toBe(false);
    expect(m.levelDb).toBe(-Infinity);
  });
});

describe('short-term loudness', () => {
  it('a full-scale sine reads about -3 LUFS (two channels sum)', () => {
    // mean square of a sine = 0.5 per channel; K-weighting is ~flat at 1 kHz.
    expect(lufsFromMeanSquare(0.5 + 0.5)).toBeCloseTo(-0.691, 3);
    expect(lufsFromMeanSquare(0.5)).toBeCloseTo(-3.70, 2);
    expect(lufsFromMeanSquare(0)).toBe(-Infinity);
  });

  it('averages blocks over a sliding 3 s window', () => {
    const st = new ShortTermLoudness(3);
    for (let i = 0; i < 30; i++) st.push(0.5, 0.1);   // 3 s at mean square 0.5
    expect(st.lufs()).toBeCloseTo(lufsFromMeanSquare(0.5), 6);
    for (let i = 0; i < 30; i++) st.push(0.005, 0.1); // the window now holds only the quiet part
    expect(st.lufs()).toBeCloseTo(lufsFromMeanSquare(0.005), 6);
    st.reset();
    expect(st.lufs()).toBe(-Infinity);
  });

  it('formats the readout', () => {
    expect(formatLufs(-14.2)).toBe('≈ −14 LUFS');
    expect(formatLufs(-Infinity)).toBe('— LUFS');
    expect(formatLufs(-75)).toBe('— LUFS');
  });
});
