import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  sanitizeEq, sanitizeSend, eqFilters, biquadCoefficients, effectsSummary, EQ_LIMIT_DB,
} from '../src/model/effects.js';
import { serializeProject, deserializeProject } from '../src/model/project.js';
import { trackSource, mixSource } from '../src/model/regionai.js';

const FIXTURE = new URL('./fixtures/eq-coefficients.json', import.meta.url);
const CASES = [
  ['lowshelf', 200, 6, 1, 44100], ['lowshelf', 200, -12, 1, 48000],
  ['peaking', 1000, 4.5, 0.9, 44100], ['peaking', 3000, -9, 0.9, 48000],
  ['highshelf', 6000, 3, 1, 44100], ['highshelf', 6000, -18, 1, 48000],
];

/** Magnitude response of normalised biquad coefficients at f. */
function magDb([b0, b1, b2, a1, a2], f, sr) {
  const w = (2 * Math.PI * f) / sr;
  const re = (c0, c1, c2) => c0 + c1 * Math.cos(-w) + c2 * Math.cos(-2 * w);
  const im = (c0, c1, c2) => c1 * Math.sin(-w) + c2 * Math.sin(-2 * w);
  const num = Math.hypot(re(b0, b1, b2), im(b0, b1, b2));
  const den = Math.hypot(re(1, a1, a2), im(1, a1, a2));
  return 20 * Math.log10(num / den);
}

describe('track effects model', () => {
  it('sanitises EQ and sends', () => {
    expect(sanitizeEq({ low: 3, mid: 0, high: -2.04 })).toEqual({ low: 3, mid: 0, midFreq: 1000, high: -2 });
    expect(sanitizeEq({ low: 0, mid: 0, high: 0, midFreq: 500 })).toBeNull();
    expect(sanitizeEq({ low: 99, midFreq: 20 })).toEqual({ low: EQ_LIMIT_DB, mid: 0, midFreq: 200, high: 0 });
    expect(sanitizeEq('x')).toBeNull();
    expect(sanitizeSend(0.333)).toBe(0.33);
    expect(sanitizeSend(5)).toBe(1);
    expect(sanitizeSend('0.5')).toBe(0);
    expect(effectsSummary({ eq: { low: 3, mid: -2, high: 1 }, reverb: 0.3 })).toBe('EQ +3/-2/+1 · Rev 30%');
    expect(effectsSummary({})).toBe('');
    expect(eqFilters(null).map((f) => f.gainDb)).toEqual([0, 0, 0]);
  });

  it('biquads have the Web Audio responses (shelves reach their gain, a peak hits it at its centre)', () => {
    const sr = 48000;
    expect(magDb(biquadCoefficients('lowshelf', 200, 6, 1, sr), 20, sr)).toBeCloseTo(6, 1);
    expect(magDb(biquadCoefficients('lowshelf', 200, 6, 1, sr), 10000, sr)).toBeCloseTo(0, 1);
    expect(magDb(biquadCoefficients('highshelf', 6000, -9, 1, sr), 20000, sr)).toBeCloseTo(-9, 0);
    expect(magDb(biquadCoefficients('peaking', 1000, 4.5, 0.9, sr), 1000, sr)).toBeCloseTo(4.5, 6);
    expect(magDb(biquadCoefficients('peaking', 1000, 0, 0.9, sr), 300, sr)).toBeCloseTo(0, 9);
  });

  it('pins the coefficients for the export side (test/fixtures/eq-coefficients.json)', () => {
    const now = CASES.map(([type, f, g, q, sr]) => ({ type, freq: f, gainDb: g, q, sampleRate: sr, coefficients: biquadCoefficients(type, f, g, q, sr) }));
    const pinned = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    expect(pinned.length).toBe(now.length);
    pinned.forEach((p, i) => p.coefficients.forEach((c, j) => expect(now[i].coefficients[j]).toBeCloseTo(c, 12)));
  });
});

describe('track effects in the project and in render sources', () => {
  it('saves only what does something, sanitises on load, travels with bounce/AI sources', () => {
    const tr = (o) => ({ id: o.id, name: o.id, volume: 1, pan: 0, clips: [{ id: `${o.id}c`, filename: 'a.wav', startTime: 0, duration: 1, loopCount: 1 }], ...o });
    const json = serializeProject({ bpm: 120, tracks: [tr({ id: 'a', eq: { low: 3, mid: 0, high: 0 }, reverb: 0.25 }), tr({ id: 'b', eq: { low: 0, mid: 0, high: 0 }, reverb: 0 })] });
    expect(json.tracks[0].eq).toEqual({ low: 3, mid: 0, midFreq: 1000, high: 0 });
    expect(json.tracks[0].reverb).toBe(0.25);
    expect('eq' in json.tracks[1] || 'reverb' in json.tracks[1]).toBe(false);
    const back = deserializeProject({ ...json, tracks: [{ ...json.tracks[0], eq: { low: 'x', high: 40 }, reverb: 7 }] });
    expect(back.tracks[0].eq).toEqual({ low: 0, mid: 0, midFreq: 1000, high: 18 });
    expect(back.tracks[0].reverb).toBe(1);
    const doc = { masterVolume: 1, tracks: [tr({ id: 'a', eq: { low: 3, mid: 0, midFreq: 1000, high: 0 }, reverb: 0.25 })] };
    expect(mixSource(doc, 0, 1).project.tracks[0]).toMatchObject({ eq: { low: 3 }, reverb: 0.25 });
    expect(trackSource(doc.tracks[0]).project.tracks[0]).toMatchObject({ eq: { low: 3 }, reverb: 0.25 });
  });
});
