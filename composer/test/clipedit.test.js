import { describe, it, expect } from 'vitest';
import {
  isLooped, sourcePositionAt, normalizePlacement, trimStartFields, MIN_TRIM_LENGTH,
  canSplitAt, splitClipFields,
} from '../src/model/clipedit.js';
import { clipEnd, passesInWindow } from '../src/model/loop.js';

const clip = (o = {}) => ({ startTime: 2, offset: 0, duration: 4, loopCount: 1, phase: 0, ...o });
const SR = 1000; // sample grid for mapping comparisons (sample centres avoid pass boundaries)

/** Source positions at every sample centre of [a, b). */
function mapping(c, a, b) {
  const out = [];
  for (let i = Math.round(a * SR); i < Math.round(b * SR); i++) out.push(sourcePositionAt(c, (i + 0.5) / SR));
  return out;
}

function expectSameMapping(a, b) {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) {
    if (a[i] === null || b[i] === null) expect(b[i]).toBe(a[i]);
    else expect(Math.abs(a[i] - b[i])).toBeLessThan(1e-6);
  }
}

describe('sourcePositionAt', () => {
  it('maps timeline time to the looped source position', () => {
    const c = clip({ offset: 1, loopCount: 2.5 });
    expect(sourcePositionAt(c, 1.9)).toBeNull();
    expect(sourcePositionAt(c, 2)).toBeCloseTo(1);
    expect(sourcePositionAt(c, 5)).toBeCloseTo(4);
    expect(sourcePositionAt(c, 7)).toBeCloseTo(2); // second pass
    expect(sourcePositionAt(c, 12)).toBeNull();     // end is exclusive
  });

  it('starts mid-loop with a phase', () => {
    const c = clip({ phase: 3, loopCount: 1 });
    expect(sourcePositionAt(c, 2)).toBeCloseTo(3);
    expect(sourcePositionAt(c, 3.5)).toBeCloseTo(0.5); // wrapped
  });

  it('agrees with the playback passes', () => {
    const c = clip({ offset: 0.5, phase: 1.5, loopCount: 2.25 });
    const passes = passesInWindow(c, 0, 100);
    expect(passes[0]).toEqual({ time: 2, bufferOffset: 2, length: 2.5 });
    for (const p of passes) {
      const mid = p.time + p.length / 2;
      expect(sourcePositionAt(c, mid)).toBeCloseTo(p.bufferOffset + p.length / 2);
    }
    const total = passes.reduce((s, p) => s + p.length, 0);
    expect(total).toBeCloseTo(9);
  });
});

describe('normalizePlacement', () => {
  it('turns a phased clip that never wraps into a plain offset clip', () => {
    const n = normalizePlacement({ startTime: 0, offset: 1, duration: 4, loopCount: 0.5, phase: 1 });
    expect(n).toEqual({ startTime: 0, offset: 2, duration: 3, loopCount: 2 / 3, phase: 0 });
  });

  it('keeps the phase of a wrapping clip, reduced into the segment', () => {
    const n = normalizePlacement({ startTime: 0, offset: 0, duration: 4, loopCount: 2, phase: 9 });
    expect(n.phase).toBeCloseTo(1);
    expect(n.loopCount).toBe(2);
  });
});

describe('trimStartFields', () => {
  it('moves start and offset together on a single-pass clip', () => {
    const c = clip();
    const t = trimStartFields(c, 3);
    expect(t).toEqual({ startTime: 3, offset: 1, duration: 3, loopCount: 1, phase: 0 });
    expect(clipEnd({ ...c, ...t })).toBeCloseTo(clipEnd(c));
    expectSameMapping(mapping(c, 3, 6), mapping({ ...c, ...t }, 3, 6));
  });

  it('keeps a right-shortened clip ending where it did', () => {
    const c = clip({ loopCount: 0.5 }); // 2..4
    const t = trimStartFields(c, 3);
    expect(t.startTime).toBe(3);
    expect(t.offset).toBe(1);
    expect(clipEnd({ ...c, ...t })).toBeCloseTo(4);
    expectSameMapping(mapping(c, 3, 4), mapping({ ...c, ...t }, 3, 4));
  });

  it('clamps at the file start, at timeline 0 and at the minimum length', () => {
    expect(trimStartFields(clip(), 0).startTime).toBe(2); // offset 0: can't extend left
    const off = clip({ offset: 1.5 });
    expect(trimStartFields(off, 0)).toMatchObject({ startTime: 0.5, offset: 0, duration: 5.5 });
    expect(trimStartFields(clip({ startTime: 0.5, offset: 3, duration: 1 }), -1)).toMatchObject({ startTime: 0, offset: 2.5 });
    const min = trimStartFields(clip(), 100);
    expect(min.startTime).toBeCloseTo(6 - MIN_TRIM_LENGTH);
    expect(min.duration * min.loopCount).toBeCloseTo(MIN_TRIM_LENGTH);
  });

  it('trims a looped clip by moving its phase, so later passes stay in place', () => {
    const c = clip({ offset: 0.5, loopCount: 3 }); // 2..14, segment 0.5..4.5
    const t = trimStartFields(c, 3.25);
    expect(t).toMatchObject({ startTime: 3.25, offset: 0.5, duration: 4 });
    expect(t.phase).toBeCloseTo(1.25);
    expect(clipEnd({ ...c, ...t })).toBeCloseTo(14);
    expectSameMapping(mapping(c, 3.25, 14), mapping({ ...c, ...t }, 3.25, 14));
    // Past a whole pass the phase wraps again.
    const t2 = trimStartFields(c, 7);
    expect(t2.phase).toBeCloseTo(1);
    expectSameMapping(mapping(c, 7, 14), mapping({ ...c, ...t2 }, 7, 14));
  });

  it('extends a looped clip to the left with earlier passes', () => {
    const c = clip({ startTime: 4, loopCount: 2 }); // 4..12
    const t = trimStartFields(c, 1);
    expect(t.startTime).toBe(1);
    expect(t.phase).toBeCloseTo(1); // 3 s earlier = one pass minus 1 s
    expect(t.loopCount).toBeCloseTo(11 / 4);
    expectSameMapping(mapping(c, 4, 12), mapping({ ...c, ...t }, 4, 12));
  });

  it('a looped clip trimmed into its last pass becomes single-pass', () => {
    const c = clip({ loopCount: 2 }); // 2..10
    const t = trimStartFields(c, 7);
    expect(t).toMatchObject({ startTime: 7, offset: 1, duration: 3, phase: 0 });
    expect(t.loopCount).toBeCloseTo(1);
    expect(isLooped({ ...c, ...t })).toBe(false);
    expectSameMapping(mapping(c, 7, 10), mapping({ ...c, ...t }, 7, 10));
  });
});

describe('splitClipFields', () => {
  /** Mapping of the two halves played one after the other over the original span. */
  function halvesMapping(c, t) {
    const { left, right } = splitClipFields(c, t);
    const a = { ...c, ...left };
    const b = { ...c, ...right };
    expect(clipEnd(a)).toBeCloseTo(t, 9);
    expect(b.startTime).toBe(t);
    expect(clipEnd(b)).toBeCloseTo(clipEnd(c), 9);
    const L = clipEnd(c);
    const out = [];
    for (let i = Math.round(c.startTime * SR); i < Math.round(L * SR); i++) {
      const time = (i + 0.5) / SR;
      out.push(time < t ? sourcePositionAt(a, time) : sourcePositionAt(b, time));
    }
    return out;
  }

  const cases = {
    'single pass': clip(),
    'single pass with offset': clip({ offset: 1.25, duration: 2.5 }),
    'right-shortened': clip({ loopCount: 0.6 }),
    'looped': clip({ loopCount: 3 }),
    'looped with offset and fraction': clip({ offset: 0.5, duration: 1.5, loopCount: 4.3 }),
    'looped with phase': clip({ offset: 0.2, duration: 2, loopCount: 2.75, phase: 1.3 }),
  };
  for (const [name, c] of Object.entries(cases)) {
    for (const frac of [0.13, 0.5, 0.77]) {
      it(`plays like the original: ${name}, split at ${frac}`, () => {
        const t = c.startTime + (clipEnd(c) - c.startTime) * frac;
        expectSameMapping(mapping(c, c.startTime, clipEnd(c)), halvesMapping(c, t));
      });
    }
  }

  it('splits exactly on a pass boundary into plain loops', () => {
    const c = clip({ loopCount: 3 }); // passes at 2, 6, 10
    const { left, right } = splitClipFields(c, 6);
    expect(left).toMatchObject({ startTime: 2, duration: 4, loopCount: 1, phase: 0 });
    expect(right).toMatchObject({ startTime: 6, duration: 4, loopCount: 2, phase: 0 });
  });

  it('gives a single-pass clip two segments of its own', () => {
    const { left, right } = splitClipFields(clip({ offset: 1 }), 3);
    expect(left).toMatchObject({ startTime: 2, offset: 1, duration: 1, loopCount: 1, phase: 0 });
    expect(right).toMatchObject({ startTime: 3, offset: 2, duration: 3, loopCount: 1, phase: 0 });
  });

  it('keeps the fade-in on the left half and the fade-out on the right', () => {
    const { left, right } = splitClipFields(clip({ fadeIn: 0.5, fadeOut: 1 }), 3.5);
    expect(left.fadeIn).toBeCloseTo(0.5, 12);
    expect(left.fadeOut).toBe(0);
    expect(right.fadeIn).toBe(0);
    expect(right.fadeOut).toBeCloseTo(1, 12);
    expect([left.fadeInFrom, left.fadeInTo, right.fadeOutFrom, right.fadeOutTo]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('splits a fade it cuts into two parts of the same curve', () => {
    // Fade-out over the last 3 s (clip time 1..4), split 1.5 s in: 0.5 s of it on the left.
    const { left, right } = splitClipFields(clip({ fadeIn: 0.5, fadeOut: 3 }), 3.5);
    expect(left.fadeOut).toBeCloseTo(0.5, 12);
    expect(left.fadeOutFrom).toBeUndefined();          // starts at full level
    expect(left.fadeOutTo).toBeCloseTo(2.5 / 3, 12);   // ends where the curve is at the cut
    expect(right.fadeOut).toBeCloseTo(2.5, 12);
    expect(right.fadeOutFrom).toBeCloseTo(2.5 / 3, 12);
    expect(right.fadeOutTo).toBeUndefined();
  });

  it('produces the halves the export parity test renders (tests/test_editing_export.py)', () => {
    const orig = { startTime: 0, offset: 0, duration: 4, loopCount: 1, fadeIn: 2, fadeOut: 2 };
    const a = splitClipFields(orig, 1);
    expect(a.left).toMatchObject({ duration: 1, fadeIn: 1, fadeInTo: 0.5, fadeOut: 0 });
    expect(a.right).toMatchObject({ startTime: 1, offset: 1, duration: 3, fadeIn: 1, fadeInFrom: 0.5, fadeOut: 2 });
    const b = splitClipFields(orig, 2.5);
    expect(b.left).toMatchObject({ duration: 2.5, fadeIn: 2, fadeOut: 0.5, fadeOutTo: 0.75 });
    expect(b.right).toMatchObject({ startTime: 2.5, offset: 2.5, duration: 1.5, fadeIn: 0, fadeOut: 1.5, fadeOutFrom: 0.75 });
  });

  it('refuses split points at or outside the edges', () => {
    expect(splitClipFields(clip(), 2)).toBeNull();
    expect(splitClipFields(clip(), 6)).toBeNull();
    expect(splitClipFields(clip(), 1)).toBeNull();
    expect(canSplitAt(clip(), 4)).toBe(true);
    expect(canSplitAt(clip({ duration: 0 }), 4)).toBe(false);
  });
});
