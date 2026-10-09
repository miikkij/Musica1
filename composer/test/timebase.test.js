import { describe, it, expect } from 'vitest';
import {
  beatDuration, barDuration, barsToSeconds, secondsToBars,
  timeToX, xToTime, snapTime, formatTime, rulerTickSeconds,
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
});
