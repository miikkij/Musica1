import { describe, it, expect } from 'vitest';
import { loopRegionAfterEdgeDrag, fadeLengthAt, loopCountAfterDrag } from '../src/model/dragmath.js';
import { loopCountForLength } from '../src/model/loop.js';

describe('loop region edge drag', () => {
  const before = { start: 4, end: 8 };
  it('moves the dragged edge', () => {
    expect(loopRegionAfterEdgeDrag(before, 'end', 10, before)).toEqual({ start: 4, end: 10 });
    expect(loopRegionAfterEdgeDrag(before, 'start', 2, before)).toEqual({ start: 2, end: 8 });
  });
  it('swaps when an edge crosses the other one', () => {
    expect(loopRegionAfterEdgeDrag(before, 'start', 9, before)).toEqual({ start: 8, end: 9 });
    expect(loopRegionAfterEdgeDrag(before, 'end', 1, before)).toEqual({ start: 1, end: 4 });
  });
  it('keeps the current region when the result would be too short', () => {
    const current = { start: 4, end: 6 };
    expect(loopRegionAfterEdgeDrag(before, 'end', 4.01, current)).toBe(current);
    expect(loopRegionAfterEdgeDrag(before, 'start', 8, current)).toBe(current);
  });
});

describe('fade handle drag', () => {
  const clip = { startTime: 2, fadeIn: 0, fadeOut: 1 };
  it('follows the pointer from the matching edge', () => {
    expect(fadeLengthAt(clip, 6, 'in', 2.5)).toBeCloseTo(0.5);
    expect(fadeLengthAt(clip, 6, 'out', 4)).toBeCloseTo(2);
  });
  it('is never negative and never overlaps the other fade', () => {
    expect(fadeLengthAt(clip, 6, 'in', 1)).toBe(0);
    expect(fadeLengthAt(clip, 6, 'in', 7)).toBe(3); // 4 s clip minus the 1 s fade out
    expect(fadeLengthAt({ ...clip, fadeIn: 3.5 }, 6, 'out', 2)).toBeCloseTo(0.5);
  });
});

describe('loop-extend drag', () => {
  const clip = { startTime: 1, duration: 2 };
  const none = (t) => t;
  it('keeps the count until the pointer really moved', () => {
    expect(loopCountAfterDrag(clip, 1, 0.01, false, none)).toBe(1);
  });
  it('extends from the original end and snaps the new end', () => {
    expect(loopCountAfterDrag(clip, 1, 3, true, none)).toBe(loopCountForLength(5, 2));
    const toBar = (t) => Math.round(t / 2) * 2;
    expect(loopCountAfterDrag(clip, 1, 2.6, true, toBar)).toBe(loopCountForLength(5, 2)); // end 5.6 -> 6
  });
});
