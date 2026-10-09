import { describe, it, expect } from 'vitest';
import { fitZoom, followScrollX, MIN_PPS, MAX_PPS } from '../src/model/view.js';

describe('fitZoom', () => {
  it('fits the arrangement into the visible width', () => {
    expect(fitZoom(20, 1000)).toBeCloseTo(1000 / 20, 6);
  });

  it('clamps to the zoom limits and treats an empty arrangement as a few seconds', () => {
    expect(fitZoom(10000, 1000)).toBe(MIN_PPS);
    expect(fitZoom(0.1, 1000)).toBeLessThanOrEqual(MAX_PPS);
    expect(fitZoom(0, 1000)).toBeCloseTo(1000 / 4, 6);
  });
});

describe('followScrollX', () => {
  const view = { pixelsPerSecond: 100, viewWidth: 1000, scrollX: 0 };

  it('leaves the view alone while the playhead is visible', () => {
    expect(followScrollX({ ...view, playhead: 5 })).toBeNull();
  });

  it('pages forward when the playhead reaches the right edge, keeping a lead-in', () => {
    const x = followScrollX({ ...view, playhead: 9.8 });
    expect(x).toBeCloseTo(980 - 100, 6); // playhead ends up 10% from the left
  });

  it('jumps back when the playhead is left of the view (loop wrap)', () => {
    expect(followScrollX({ ...view, scrollX: 2000, playhead: 1 })).toBe(0);
  });
});
