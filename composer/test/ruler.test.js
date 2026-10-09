import { describe, it, expect } from 'vitest';
import { rulerTicks, formatPosition, formatClock, TICKS_PER_BEAT, isRulerMode } from '../src/model/ruler.js';

const base = { bpm: 120, timeSignature: [4, 4], t0: 0, t1: 8 };

describe('rulerTicks: bars', () => {
  it('labels every bar (1-based) when bars are wide enough, beats as unlabeled ticks', () => {
    // 120 BPM 4/4: a bar is 2 s; 40 px/s = 80 px per bar, 20 px per beat.
    const ticks = rulerTicks({ ...base, mode: 'bars', pixelsPerSecond: 40 });
    const labels = ticks.filter(t => t.label).map(t => [t.time, t.label]);
    expect(labels).toEqual([[0, '1'], [2, '2'], [4, '3'], [6, '4'], [8, '5']]);
    const minor = ticks.filter(t => !t.major);
    expect(minor.map(t => t.time).slice(0, 3)).toEqual([0.5, 1, 1.5]);
    expect(minor.every(t => t.label === null)).toBe(true);
  });

  it('labels beats (1.2, 1.3 ...) when zoomed in', () => {
    // 100 px/s: 50 px per beat.
    const ticks = rulerTicks({ ...base, t1: 2, mode: 'bars', pixelsPerSecond: 100 });
    expect(ticks.map(t => t.label)).toEqual(['1', '1.2', '1.3', '1.4', '2']);
  });

  it('skips bar labels when zoomed out (every 2, 4, 8 ... bars)', () => {
    // 10 px/s: 20 px per bar -> label every 2 bars.
    const ticks = rulerTicks({ ...base, t1: 16, mode: 'bars', pixelsPerSecond: 10 });
    const labels = ticks.filter(t => t.label).map(t => t.label);
    expect(labels).toEqual(['1', '3', '5', '7', '9']);
  });

  it('respects the time signature (3/4, 6/8)', () => {
    const three = rulerTicks({ ...base, timeSignature: [3, 4], t1: 3, mode: 'bars', pixelsPerSecond: 100 });
    expect(three.map(t => t.label)).toEqual(['1', '1.2', '1.3', '2', '2.2', '2.3', '3']);
    // 6/8 at 120: an eighth is 0.25 s, a bar 1.5 s.
    const six = rulerTicks({ ...base, timeSignature: [6, 8], t1: 1.5, mode: 'bars', pixelsPerSecond: 200 });
    expect(six.map(t => t.label)).toEqual(['1', '1.2', '1.3', '1.4', '1.5', '1.6', '2']);
  });

  it('starts at the first visible bar', () => {
    const ticks = rulerTicks({ ...base, t0: 5, t1: 9, mode: 'bars', pixelsPerSecond: 40 });
    expect(ticks.filter(t => t.label).map(t => t.label)).toEqual(['4', '5']);
    expect(ticks[0].time).toBeGreaterThanOrEqual(5);
  });
});

describe('rulerTicks: time', () => {
  it('labels m:ss', () => {
    const ticks = rulerTicks({ ...base, t1: 10, mode: 'time', pixelsPerSecond: 50 });
    expect(ticks.filter(t => t.label).map(t => t.label)).toEqual(['0:00', '0:02', '0:04', '0:06', '0:08', '0:10']);
  });
});

describe('position formats', () => {
  it('formats bar.beat.tick (1-based bars and beats)', () => {
    expect(formatPosition(0, 120, [4, 4])).toBe('1.1.000');
    expect(formatPosition(2, 120, [4, 4])).toBe('2.1.000');
    expect(formatPosition(2.75, 120, [4, 4])).toBe(`2.2.${String(TICKS_PER_BEAT / 2).padStart(3, '0')}`);
    expect(formatPosition(1.5, 120, [3, 4])).toBe('2.1.000');
  });

  it('never shows a tick count that rounds up to a full beat', () => {
    expect(formatPosition(0.4999999999, 120, [4, 4])).toBe('1.2.000');
  });

  it('formats mm:ss.mmm', () => {
    expect(formatClock(0)).toBe('00:00.000');
    expect(formatClock(75.5)).toBe('01:15.500');
    expect(formatClock(-1)).toBe('00:00.000');
    expect(formatClock(59.9996)).toBe('01:00.000');
  });

  it('knows the ruler modes', () => {
    expect(isRulerMode('bars')).toBe(true);
    expect(isRulerMode('time')).toBe(true);
    expect(isRulerMode('x')).toBe(false);
  });
});
