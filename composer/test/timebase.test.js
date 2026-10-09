import { describe, it, expect } from 'vitest';
import {
  beatDuration, barDuration, barsToSeconds, secondsToBars,
  timeToX, xToTime, snapTime, formatTime, rulerTickSeconds,
  SNAP_DIVISIONS, DEFAULT_SNAP, isSnapDivision, noteDuration, snapUnit,
} from '../src/model/timebase.js';

describe('timebase', () => {
  it('computes beat and bar durations', () => {
    expect(beatDuration(120)).toBeCloseTo(0.5);
    expect(barDuration(120)).toBeCloseTo(2);
    expect(barDuration(120, [3, 4])).toBeCloseTo(1.5);
    expect(beatDuration(120, [6, 8])).toBeCloseTo(0.25);
    expect(barDuration(120, [6, 8])).toBeCloseTo(1.5);
  });

  it('converts bars and seconds both ways', () => {
    expect(barsToSeconds(4, 128)).toBeCloseTo(7.5);
    expect(secondsToBars(7.5, 128)).toBeCloseTo(4);
  });

  it('maps time to x and back', () => {
    const vp = { pixelsPerSecond: 80, scrollX: 40, headerWidth: 160 };
    expect(timeToX(2, vp)).toBe(160 + 160 - 40);
    expect(xToTime(timeToX(3.25, vp), vp)).toBeCloseTo(3.25);
  });

  it('snaps to bars only when enabled', () => {
    expect(snapTime(2.9, { bpm: 120 })).toBeCloseTo(2);
    expect(snapTime(3.1, { bpm: 120 })).toBeCloseTo(4);
    expect(snapTime(3.1, { enabled: false, bpm: 120 })).toBeCloseTo(3.1);
    expect(snapTime(-1, { enabled: false, bpm: 120 })).toBe(0);
    expect(snapTime(-5, { bpm: 120 })).toBe(0);
    expect(snapTime(1.6, { bpm: 120, timeSignature: [3, 4] })).toBeCloseTo(1.5);
  });

  it('formats time and picks ruler ticks', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(75.9)).toBe('1:15');
    expect(rulerTickSeconds(200)).toBe(1);
    expect(rulerTickSeconds(80)).toBe(2);
    expect(rulerTickSeconds(20)).toBe(5);
  });

  describe('snap divisions', () => {
    it('lists the divisions and validates names', () => {
      expect(SNAP_DIVISIONS).toEqual(['bar', '1/2', '1/4', '1/8', '1/16', 'off']);
      expect(DEFAULT_SNAP).toBe('bar');
      expect(isSnapDivision('1/8')).toBe(true);
      expect(isSnapDivision('1/3')).toBe(false);
      expect(isSnapDivision(undefined)).toBe(false);
    });

    it('computes note values from the quarter-note tempo', () => {
      expect(noteDuration('1/4', 120)).toBeCloseTo(0.5);
      expect(noteDuration('1/2', 120)).toBeCloseTo(1);
      expect(noteDuration('1/16', 120)).toBeCloseTo(0.125);
      expect(snapUnit('bar', 120, [3, 4])).toBeCloseTo(1.5);
      expect(snapUnit('1/8', 120, [6, 8])).toBeCloseTo(0.25);
      expect(snapUnit('off', 120)).toBe(0);
    });

    it('snaps to the chosen grid', () => {
      expect(snapTime(0.3, { division: '1/4', bpm: 120 })).toBeCloseTo(0.5);
      expect(snapTime(0.2, { division: '1/4', bpm: 120 })).toBeCloseTo(0);
      expect(snapTime(0.3, { division: '1/8', bpm: 120 })).toBeCloseTo(0.25);
      expect(snapTime(0.07, { division: '1/16', bpm: 120 })).toBeCloseTo(0.125);
      expect(snapTime(1.4, { division: '1/2', bpm: 120 })).toBeCloseTo(1);
      expect(snapTime(2.9, { division: 'bar', bpm: 120 })).toBeCloseTo(2);
      expect(snapTime(1.234, { division: 'off', bpm: 120 })).toBeCloseTo(1.234);
      expect(snapTime(-0.3, { division: '1/16', bpm: 120 })).toBe(0);
    });

    it('restarts the grid at every bar line (time signature)', () => {
      // 3/4 at 120: bars are 1.5 s, half notes 1 s. Grid in bar 0: 0, 1, then the bar line 1.5.
      expect(snapTime(1.3, { division: '1/2', bpm: 120, timeSignature: [3, 4] })).toBeCloseTo(1.5);
      expect(snapTime(1.2, { division: '1/2', bpm: 120, timeSignature: [3, 4] })).toBeCloseTo(1);
      // Bar 1 starts at 1.5 s: its half-note grid is 1.5, 2.5, then 3.0.
      expect(snapTime(2.4, { division: '1/2', bpm: 120, timeSignature: [3, 4] })).toBeCloseTo(2.5);
      expect(snapTime(2.8, { division: '1/2', bpm: 120, timeSignature: [3, 4] })).toBeCloseTo(3);
      // 7/8 at 120: bar = 1.75 s; eighths 0.25 s.
      expect(snapTime(1.7, { division: '1/8', bpm: 120, timeSignature: [7, 8] })).toBeCloseTo(1.75);
    });

    it('keeps the old enabled flag working', () => {
      expect(snapTime(0.3, { enabled: false, division: '1/4', bpm: 120 })).toBeCloseTo(0.3);
    });
  });
});
