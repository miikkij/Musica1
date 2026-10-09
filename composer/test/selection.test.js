import { describe, it, expect } from 'vitest';
import { planGroupMove, clipsInRect, groupSpan } from '../src/model/selection.js';
import { copyClips, pastePlan } from '../src/model/clipboard.js';
import { snapTime } from '../src/model/timebase.js';

const barSnap = (t) => snapTime(t, { division: 'bar', bpm: 120 });

describe('planGroupMove', () => {
  const items = [{ startTime: 2.3, trackIndex: 0 }, { startTime: 5, trackIndex: 1 }];

  it('snaps the leftmost clip and moves the rest by the same delta', () => {
    expect(planGroupMove(items, { rawTimeDelta: 1.5, trackCount: 3, snap: barSnap })).toEqual({ timeDelta: 4 - 2.3, trackDelta: 0 });
    const free = planGroupMove(items, { rawTimeDelta: 0.25, trackCount: 3 });
    expect(free.timeDelta).toBeCloseTo(0.25);
  });

  it('never moves the group before 0', () => {
    expect(planGroupMove(items, { rawTimeDelta: -10, trackCount: 3 }).timeDelta).toBeCloseTo(-2.3);
  });

  it('changes tracks only when every target track exists', () => {
    expect(planGroupMove(items, { rawTrackDelta: 1, trackCount: 3 }).trackDelta).toBe(1);
    expect(planGroupMove(items, { rawTrackDelta: 2, trackCount: 3 }).trackDelta).toBe(0);
    expect(planGroupMove(items, { rawTrackDelta: 2, trackCount: 3, lastTrackDelta: 1 }).trackDelta).toBe(1);
    expect(planGroupMove(items, { rawTrackDelta: -1, trackCount: 3 }).trackDelta).toBe(0);
  });

  it('handles an empty group', () => {
    expect(planGroupMove([], { rawTimeDelta: 3, trackCount: 1 })).toEqual({ timeDelta: 0, trackDelta: 0 });
  });
});

const tracks = () => [
  { id: 't0', clips: [{ id: 'a', startTime: 0, duration: 2, loopCount: 1, filename: 'a.wav', meta: { bpm: 120 } }] },
  { id: 't1', clips: [
    { id: 'b', startTime: 3, duration: 2, loopCount: 2, filename: 'b.wav', offset: 0.5, phase: 0.25, fadeIn: 0.1, mute: true },
    { id: 'c', startTime: 10, duration: 1, loopCount: 1, filename: 'c.wav' },
  ] },
  { id: 't2', clips: [] },
];

describe('clipsInRect', () => {
  it('returns clips overlapping the time range on the covered tracks', () => {
    expect(clipsInRect(tracks(), { t0: 1, t1: 4, trackFrom: 0, trackTo: 1 })).toEqual(['a', 'b']);
    expect(clipsInRect(tracks(), { t0: 4, t1: 1, trackFrom: 1, trackTo: 0 })).toEqual(['a', 'b']);
    expect(clipsInRect(tracks(), { t0: 2, t1: 3, trackFrom: 0, trackTo: 2 })).toEqual([]); // touching edges only
    expect(clipsInRect(tracks(), { t0: 0, t1: 100, trackFrom: 1, trackTo: 5 })).toEqual(['b', 'c']);
  });
});

describe('groupSpan', () => {
  it('spans from the earliest start to the latest end', () => {
    const [t0, t1] = tracks();
    expect(groupSpan([t0.clips[0], t1.clips[0]])).toEqual({ start: 0, end: 7 });
    expect(groupSpan([])).toBeNull();
  });
});

describe('clipboard', () => {
  it('copies clips with their relative track and time offsets', () => {
    const cb = copyClips(tracks(), ['b', 'c']);
    expect(cb.sourceTrackId).toBe('t1');
    expect(cb.items.map(i => [i.trackOffset, i.timeOffset])).toEqual([[0, 0], [0, 7]]);
    expect(cb.items[0].clip).toEqual({
      filename: 'b.wav', offset: 0.5, duration: 2, loopCount: 2, phase: 0.25, fadeIn: 0.1, mute: true, meta: {}, extra: {},
    });
    expect(cb.items[0].clip).not.toHaveProperty('id');
    expect(copyClips(tracks(), ['nope'])).toBeNull();
  });

  it('keeps the layout across tracks and deep-copies meta', () => {
    const src = tracks();
    const cb = copyClips(src, ['a', 'b']);
    expect(cb.items.map(i => [i.trackOffset, i.timeOffset])).toEqual([[0, 0], [1, 3]]);
    src[0].clips[0].meta.bpm = 99;
    expect(cb.items[0].clip.meta.bpm).toBe(120);
  });

  it('plans a paste at a time on a base track, creating tracks when needed', () => {
    const cb = copyClips(tracks(), ['a', 'b']);
    const plan = pastePlan(cb, { time: 8, baseTrackIndex: 2, trackCount: 3 });
    expect(plan.placements.map(p => [p.trackIndex, p.startTime, p.clip.filename])).toEqual([[2, 8, 'a.wav'], [3, 11, 'b.wav']]);
    expect(plan.newTracks).toBe(1);
    expect(pastePlan(cb, { time: 0, baseTrackIndex: 0, trackCount: 3 }).newTracks).toBe(0);
    expect(pastePlan(null, { time: 0, baseTrackIndex: 0, trackCount: 0 })).toEqual({ placements: [], newTracks: 0 });
  });

  it('pasting twice gives independent meta objects', () => {
    const cb = copyClips(tracks(), ['a']);
    const p1 = pastePlan(cb, { time: 0, baseTrackIndex: 0, trackCount: 1 }).placements[0];
    const p2 = pastePlan(cb, { time: 0, baseTrackIndex: 0, trackCount: 1 }).placements[0];
    p1.clip.meta.bpm = 1;
    expect(p2.clip.meta.bpm).toBe(120);
  });
});
