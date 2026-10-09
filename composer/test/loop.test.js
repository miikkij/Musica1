import { describe, it, expect } from 'vitest';
import {
  clipLength, clipEnd, loopCountForLength, resizeLoopCount, clipContains, contentEnd, passesInWindow,
} from '../src/model/loop.js';

const clip = (o = {}) => ({ startTime: 2, duration: 4, loopCount: 1, offset: 0, ...o });

describe('loop math', () => {
  it('computes length and end with fractional loops', () => {
    expect(clipLength(clip({ loopCount: 2.5 }))).toBe(10);
    expect(clipEnd(clip({ loopCount: 2.5 }))).toBe(12);
  });

  it('derives loop counts from lengths with a minimum', () => {
    expect(loopCountForLength(10, 4)).toBe(2.5);
    expect(loopCountForLength(0.1, 4)).toBe(0.5 / 4);
    expect(resizeLoopCount(clip(), 1, 2)).toBe(1.5);
    expect(resizeLoopCount(clip(), 1, -10)).toBe(0.5 / 4);
  });

  it('hit-tests and finds content end', () => {
    expect(clipContains(clip(), 2)).toBe(true);
    expect(clipContains(clip(), 6)).toBe(true);
    expect(clipContains(clip(), 6.1)).toBe(false);
    expect(contentEnd([])).toBe(0);
    expect(contentEnd([{ clips: [clip(), clip({ startTime: 10, loopCount: 2 })] }, { clips: [] }])).toBe(18);
  });

  describe('passesInWindow', () => {
    it('returns passes starting inside the window', () => {
      const c = clip({ loopCount: 3 }); // passes at 2, 6, 10
      expect(passesInWindow(c, 0, 7)).toEqual([
        { time: 2, bufferOffset: 0, length: 4 },
        { time: 6, bufferOffset: 0, length: 4 },
      ]);
    });

    it('skips a pass already sounding unless fromStart', () => {
      const c = clip({ loopCount: 2 });
      expect(passesInWindow(c, 3, 5)).toEqual([]);
      expect(passesInWindow(c, 3, 5, { fromStart: true })).toEqual([
        { time: 3, bufferOffset: 1, length: 3 },
      ]);
    });

    it('cuts the last fractional pass', () => {
      const c = clip({ loopCount: 1.5 });
      expect(passesInWindow(c, 0, 20)).toEqual([
        { time: 2, bufferOffset: 0, length: 4 },
        { time: 6, bufferOffset: 0, length: 2 },
      ]);
    });

    it('respects the clip source offset and the loop limit', () => {
      const c = clip({ loopCount: 2, offset: 0.5 });
      expect(passesInWindow(c, 0, 20, { limit: 7 })).toEqual([
        { time: 2, bufferOffset: 0.5, length: 4 },
        { time: 6, bufferOffset: 0.5, length: 1 },
      ]);
      expect(passesInWindow(c, 4, 20, { fromStart: true, limit: 5 })).toEqual([
        { time: 4, bufferOffset: 2.5, length: 1 },
      ]);
    });

    it('returns nothing for degenerate clips or windows past the end', () => {
      expect(passesInWindow(clip({ duration: 0 }), 0, 10)).toEqual([]);
      expect(passesInWindow(clip(), 6, 10, { fromStart: true })).toEqual([]);
    });
  });
});
