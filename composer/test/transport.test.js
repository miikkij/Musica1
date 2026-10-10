import { describe, it, expect } from 'vitest';
import { PlaybackClock, activeLoop, resolveStart, clickTimes, countInClicks } from '../src/model/transport.js';

const round = (ws) => ws.map(w => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(6) : v])));

describe('activeLoop / resolveStart', () => {
  it('only loops when enabled with a usable region', () => {
    expect(activeLoop({ start: 1, end: 3 }, false)).toBeNull();
    expect(activeLoop(null, true)).toBeNull();
    expect(activeLoop({ start: 1, end: 1.01 }, true)).toBeNull();
    expect(activeLoop({ start: 1, end: 3 }, true)).toEqual({ start: 1, end: 3 });
  });

  it('chooses where playback begins', () => {
    expect(resolveStart(5, { loop: { start: 1, end: 3 } })).toBe(1);
    expect(resolveStart(2, { loop: { start: 1, end: 3 } })).toBe(2);
    expect(resolveStart(0.5, { loop: { start: 1, end: 3 } })).toBe(0.5);
    expect(resolveStart(12, { contentEnd: 10 })).toBe(0);
    expect(resolveStart(4, { contentEnd: 10 })).toBe(4);
    expect(resolveStart(4, { contentEnd: 0 })).toBe(4);
    expect(resolveStart(-1)).toBe(0);
  });
});

describe('PlaybackClock', () => {
  it('hands out contiguous windows without a loop', () => {
    const c = new PlaybackClock(2, 100);
    expect(round(c.advance(100.1))).toEqual([{ t0: 2, t1: 2.1, ctx0: 100, fromStart: true, limit: Infinity }]);
    expect(round(c.advance(100.1))).toEqual([]);
    expect(round(c.advance(100.25))).toEqual([{ t0: 2.1, t1: 2.25, ctx0: 100.1, fromStart: false, limit: Infinity }]);
    expect(c.timelineAt(100.2)).toBeCloseTo(2.2);
    expect(c.timelineAt(99)).toBe(2); // during count-in / before start
  });

  it('wraps seamlessly at the loop end', () => {
    const c = new PlaybackClock(1.9, 10, { start: 1, end: 2 });
    const ws = round(c.advance(10.3));
    expect(ws).toEqual([
      { t0: 1.9, t1: 2, ctx0: 10, fromStart: true, limit: 2 },
      { t0: 1, t1: 1.2, ctx0: 10.1, fromStart: true, limit: 2, wrapped: true }, // after a loop wrap
    ]);
    expect(c.timelineAt(10.05)).toBeCloseTo(1.95);
    expect(c.timelineAt(10.15)).toBeCloseTo(1.05);
    const next = round(c.advance(10.4));
    expect(next).toEqual([{ t0: 1.2, t1: 1.3, ctx0: 10.3, fromStart: false, limit: 2 }]);
  });

  it('handles many wraps in one advance for short loops', () => {
    const c = new PlaybackClock(0, 0, { start: 0, end: 0.1 });
    const ws = c.advance(0.35);
    expect(ws.length).toBe(4);
    expect(ws.every(w => w.t1 - w.t0 <= 0.1 + 1e-9)).toBe(true);
    const total = ws.reduce((s, w) => s + (w.t1 - w.t0), 0);
    expect(total).toBeCloseTo(0.35);
    expect(c.timelineAt(0.25)).toBeCloseTo(0.05);
  });

  it('keeps the segment list bounded', () => {
    const c = new PlaybackClock(0, 0, { start: 0, end: 0.1 });
    c.advance(100);
    expect(c.segments.length).toBeLessThanOrEqual(8);
    expect(c.timelineAt(99.95)).toBeCloseTo(0.05);
  });
});

describe('metronome', () => {
  it('places clicks on beats with accented downbeats', () => {
    expect(clickTimes(0, 2.1, 120, [4, 4])).toEqual([
      { time: 0, accent: true }, { time: 0.5, accent: false }, { time: 1, accent: false },
      { time: 1.5, accent: false }, { time: 2, accent: true },
    ]);
    expect(clickTimes(0.6, 1.0, 120, [4, 4])).toEqual([]);
    expect(clickTimes(1.5, 1.5001, 120, [3, 4])).toEqual([{ time: 1.5, accent: true }]);
  });

  it('follows the time signature', () => {
    const ts = clickTimes(0, 1.5, 120, [6, 8]); // eighth = 0.25 s, bar = 1.5 s
    expect(ts).toHaveLength(6);
    expect(ts.filter(c => c.accent)).toHaveLength(1);
  });

  it('counts in one bar', () => {
    expect(countInClicks(120, [3, 4])).toEqual([
      { offset: 0, accent: true }, { offset: 0.5, accent: false }, { offset: 1, accent: false },
    ]);
  });
});

describe('structureSignature (reschedule when the audible structure changes)', () => {
  it('changes when a clip is muted or unmuted, not on unrelated fields', async () => {
    const { structureSignature } = await import('../src/model/transport.js');
    const clip = { id: 'c', filename: 'a.wav', startTime: 0, offset: 0, duration: 2, loopCount: 1, buffer: {} };
    const doc = { bpm: 120, timeSignature: [4, 4], tracks: [{ id: 't', volume: 1, clips: [clip] }] };
    const base = structureSignature(doc, null);
    clip.mute = true;
    const muted = structureSignature(doc, null);
    expect(muted).not.toBe(base);
    clip.mute = false;
    expect(structureSignature(doc, null)).toBe(base);
    doc.tracks[0].volume = 0.5;                       // mixer edits apply live, no reschedule
    expect(structureSignature(doc, null)).toBe(base);
    expect(structureSignature(doc, { start: 0, end: 4 })).not.toBe(base);
  });
});
