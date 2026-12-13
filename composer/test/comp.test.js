import { describe, it, expect } from 'vitest';
import { planComp, clipPiece, COMP_XFADE, COMP_EDGE_FADE } from '../src/model/comp.js';
import { clipEnd } from '../src/model/loop.js';
import { sourcePositionAt } from '../src/model/clipedit.js';
import { crossfadeEdges } from '../src/model/fades.js';

const clip = (o) => ({ id: o.id, filename: o.filename || 'main.wav', startTime: 0, offset: 0, duration: 8, loopCount: 1, meta: {}, ...o });

/** Apply a plan like store.compTake does. */
function apply(main, plan) {
  let out = main.filter((c) => !plan.remove.includes(c.id)).map((c) => {
    const u = plan.update.find((x) => x.id === c.id);
    return u ? { ...c, ...u.fields } : c;
  });
  out = out.concat(plan.add.map((f, i) => ({ ...f, id: `new${i}` })));
  return out.sort((a, b) => a.startTime - b.startTime);
}

describe('clipPiece', () => {
  it('cuts a part with the same source mapping', () => {
    const c = clip({ id: 'c', startTime: 2, offset: 1, duration: 4 });
    const p = clipPiece(c, 3, 5);
    expect(p.startTime).toBe(3);
    expect(clipEnd(p)).toBeCloseTo(5);
    expect(sourcePositionAt(p, 3.5)).toBeCloseTo(sourcePositionAt(c, 3.5));
  });
});

describe('planComp', () => {
  const main = [clip({ id: 'm' })];               // 0..8 s
  const take = clip({ id: 't', filename: 'take.wav' }); // 0..8 s

  it('cuts the main clip around the range and drops the take piece in, overlapping by the crossfade', () => {
    const plan = planComp(main, take, 2, 4);
    const lane = apply(main, plan);
    expect(lane.map((c) => [c.filename, +c.startTime.toFixed(4), +clipEnd(c).toFixed(4)])).toEqual([
      ['main.wav', 0, 2 + COMP_XFADE / 2],
      ['take.wav', 2 - COMP_XFADE / 2, 4 + COMP_XFADE / 2],
      ['main.wav', 4 - COMP_XFADE / 2, 8],
    ]);
    // The right part keeps the main clip's source mapping; the piece the take's.
    const right = lane[2];
    expect(sourcePositionAt(right, 5)).toBeCloseTo(5);
    expect(sourcePositionAt(lane[1], 3)).toBeCloseTo(3);
    // Both seams crossfade (staggered overlaps on one track).
    const xf = crossfadeEdges(lane);
    expect(xf.get(lane[1].id).in).toBeCloseTo(COMP_XFADE);
    expect(xf.get(lane[1].id).out).toBeCloseTo(COMP_XFADE);
    expect(plan.add.find((a) => a.from === 't').fadeIn || 0).toBe(0);
  });

  it('a range over empty main lane gets short edge fades instead of crossfades', () => {
    const plan = planComp([], take, 2, 4);
    expect(plan.add).toHaveLength(1);
    expect(plan.add[0].startTime).toBe(2);
    expect(plan.add[0].fadeIn).toBe(COMP_EDGE_FADE);
    expect(plan.add[0].fadeOut).toBe(COMP_EDGE_FADE);
  });

  it('replaces a clip fully inside the range, and needs an overlap with the take', () => {
    const inside = [clip({ id: 'a', startTime: 2.5, duration: 1 })];
    expect(planComp(inside, take, 2, 4).remove).toEqual(['a']);
    expect(planComp(main, clip({ id: 't2', startTime: 10, duration: 2 }), 2, 4)).toBeNull();
    expect(planComp(main, take, 2, 2.01)).toBeNull();
  });
});
