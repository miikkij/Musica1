import { describe, it, expect } from 'vitest';
import { valueAt, insertPoint, movePoint, deletePoint, pointsInWindow, clampValue } from '../src/model/automation.js';

describe('automation', () => {
  it('defaults to 1 without points', () => {
    expect(valueAt([], 3)).toBe(1);
    expect(valueAt(undefined, 3)).toBe(1);
  });

  it('holds edge values and interpolates linearly', () => {
    const pts = [{ time: 1, value: 0.2 }, { time: 3, value: 0.6 }];
    expect(valueAt(pts, 0)).toBe(0.2);
    expect(valueAt(pts, 2)).toBeCloseTo(0.4);
    expect(valueAt(pts, 10)).toBe(0.6);
  });

  it('handles coincident points', () => {
    const pts = [{ time: 1, value: 0 }, { time: 1, value: 1 }, { time: 2, value: 1 }];
    expect(valueAt(pts, 1.5)).toBe(1);
  });

  it('inserts sorted and clamps', () => {
    const pts = [{ time: 0, value: 1 }, { time: 4, value: 0 }];
    expect(insertPoint(pts, 2, 1.7)).toBe(1);
    expect(pts[1]).toEqual({ time: 2, value: 1 });
    // clamped to t=0, lands after the existing t=0 point
    expect(insertPoint(pts, -3, -1)).toBe(1);
    expect(pts[1]).toEqual({ time: 0, value: 0 });
    expect(insertPoint(pts, 9, 0.5)).toBe(4);
  });

  it('moves a point and returns its new index', () => {
    const pts = [{ time: 0, value: 1 }, { time: 2, value: 0.5 }, { time: 4, value: 0 }];
    expect(movePoint(pts, 0, 3, 0.3)).toBe(1);
    expect(pts.map(p => p.time)).toEqual([2, 3, 4]);
    expect(movePoint(pts, 9, 1, 1)).toBe(-1);
  });

  it('deletes points and selects window points', () => {
    const pts = [{ time: 0, value: 1 }, { time: 2, value: 0.5 }];
    expect(deletePoint(pts, 5)).toBe(false);
    expect(deletePoint(pts, 0)).toBe(true);
    expect(pts).toEqual([{ time: 2, value: 0.5 }]);
    expect(pointsInWindow([{ time: 1, value: 0 }, { time: 2, value: 0 }], 1, 2)).toEqual([{ time: 1, value: 0 }]);
    expect(clampValue(2)).toBe(1);
  });
});
