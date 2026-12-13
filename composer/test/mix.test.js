import { describe, it, expect } from 'vitest';
import {
  isAudible, trackGain, effectiveGain, equalPowerPan, panLabel,
  sanitizeClipGain, clipGainLinear, clipGainLabel, parseGainInput, matchLoudnessGains,
} from '../src/model/mix.js';
import { isSeamless, edgeSignature } from '../src/model/fades.js';
import { serializeProject, deserializeProject } from '../src/model/project.js';
import { copyClips } from '../src/model/clipboard.js';

const t = (o = {}) => ({ volume: 1, mute: false, solo: false, automation: [], ...o });

describe('mix rules (contract 2)', () => {
  it('applies mute and solo', () => {
    const a = t(), b = t({ mute: true }), c = t({ solo: true });
    expect(isAudible(a, [a, b])).toBe(true);
    expect(isAudible(b, [a, b])).toBe(false);
    expect(isAudible(a, [a, c])).toBe(false);
    expect(isAudible(c, [a, c])).toBe(true);
    // muted beats solo
    const d = t({ solo: true, mute: true });
    expect(isAudible(d, [d])).toBe(false);
  });

  it('multiplies master, track volume and automation instead of replacing', () => {
    const a = t({ volume: 0.5, automation: [{ time: 0, value: 0.5 }, { time: 4, value: 1 }] });
    expect(trackGain(a, [a])).toBe(0.5);
    expect(effectiveGain(0.8, a, [a], 0)).toBeCloseTo(0.8 * 0.5 * 0.5);
    expect(effectiveGain(0.8, a, [a], 2)).toBeCloseTo(0.8 * 0.5 * 0.75);
    expect(effectiveGain(1, t({ volume: 0.3 }), [t()], 10)).toBeCloseTo(0.3);
  });

  it('is zero for inaudible tracks', () => {
    const a = t({ mute: true });
    expect(effectiveGain(1, a, [a], 0)).toBe(0);
  });

  it('pans with equal power', () => {
    const [l0, r0] = equalPowerPan(0);
    expect(l0).toBeCloseTo(Math.SQRT1_2);
    expect(r0).toBeCloseTo(Math.SQRT1_2);
    expect(equalPowerPan(-1)[0]).toBeCloseTo(1);
    expect(equalPowerPan(-1)[1]).toBeCloseTo(0);
    expect(equalPowerPan(1)[1]).toBeCloseTo(1);
    const [l, r] = equalPowerPan(0.37);
    expect(l * l + r * r).toBeCloseTo(1);
    expect(equalPowerPan(5)).toEqual(equalPowerPan(1));
  });

  it('labels pan values', () => {
    expect(panLabel(0)).toBe('C');
    expect(panLabel(-0.25)).toBe('L25');
    expect(panLabel(1)).toBe('R100');
  });
});

describe('clip gain (contract 2)', () => {
  it('sanitises, converts and labels', () => {
    expect(sanitizeClipGain(3.456)).toBe(3.46);
    expect(sanitizeClipGain(-100)).toBe(-48);
    expect(sanitizeClipGain(30)).toBe(24);
    expect(sanitizeClipGain('6')).toBe(0);
    expect(sanitizeClipGain(NaN)).toBe(0);
    expect(clipGainLinear({ gain: 6 })).toBeCloseTo(1.9953, 4);
    expect(clipGainLinear({})).toBe(1);
    expect(clipGainLabel(3)).toBe('+3.0 dB');
    expect(clipGainLabel(-6.5)).toBe('-6.5 dB');
    expect(clipGainLabel(0)).toBe('');
  });

  it('parses typed gains', () => {
    expect(parseGainInput('-3')).toBe(-3);
    expect(parseGainInput('+4.5 dB')).toBe(4.5);
    expect(parseGainInput('3db')).toBe(3);
    expect(parseGainInput('-1,5')).toBe(-1.5);
    expect(parseGainInput('loud')).toBeNull();
    expect(parseGainInput('')).toBeNull();
  });

  it('match loudness brings each clip to the reference clip as heard', () => {
    const gains = matchLoudnessGains([
      { id: 'ref', lufs: -14, gain: -2 },   // heard at -16
      { id: 'quiet', lufs: -24 },
      { id: 'loud', lufs: -8, gain: 5 },
      { id: 'silent', lufs: null },
      { id: 'huge', lufs: -80 },
    ], 'ref');
    expect(Object.fromEntries(gains)).toEqual({ ref: -2, quiet: 8, loud: -8, huge: 24 });
    expect(matchLoudnessGains([{ id: 'a', lufs: null }, { id: 'b', lufs: -10 }], 'a').size).toBe(0);
  });

  it('is saved only when not unity, survives load, copy/paste and joins seams only at equal gains', () => {
    const clip = { id: 'c', filename: 'a.wav', startTime: 0, offset: 0, duration: 1, loopCount: 1, gain: -4.5, meta: {} };
    const json = serializeProject({ bpm: 120, tracks: [{ id: 't', name: 'T', volume: 1, pan: 0, clips: [clip, { ...clip, id: 'd', gain: 0 }] }] });
    expect(json.tracks[0].clips[0].gain).toBe(-4.5);
    expect('gain' in json.tracks[0].clips[1]).toBe(false);
    const back = deserializeProject({ ...json, tracks: [{ ...json.tracks[0], clips: [...json.tracks[0].clips, { ...clip, id: 'e', gain: 'x' }] }] });
    expect(back.tracks[0].clips.map((c) => c.gain)).toEqual([-4.5, 0, 0]);
    const right = { ...clip, id: 'r', startTime: 1, offset: 1 };
    expect(isSeamless(clip, right)).toBe(true);
    expect(isSeamless(clip, { ...right, gain: 0 })).toBe(false);
    expect(edgeSignature([clip])).not.toBe(edgeSignature([{ ...clip, gain: 0 }]));
    const board = copyClips([{ id: 't', clips: [clip] }], ['c']);
    expect(board.items[0].clip.gain).toBe(-4.5);
  });
});
