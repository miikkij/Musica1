import { describe, it, expect } from 'vitest';
import { nextRange, nextFetch, allFetched, deinterleave, scheduleAt, LIVE_CHUNK, LIVE_LEAD } from '../src/model/livepcm.js';

describe('listening while the generator writes (live PCM)', () => {
  it('fetches what is new, in chunks', () => {
    expect(nextRange(0, 0)).toBeNull();
    expect(nextRange(1000, 1000)).toBeNull();
    expect(nextRange(0, 30000)).toEqual({ start: 0, end: 30000 });
    expect(nextRange(0, 20 * 48000)).toEqual({ start: 0, end: LIVE_CHUNK });
    expect(nextRange(LIVE_CHUNK, 20 * 48000)).toEqual({ start: LIVE_CHUNK, end: 2 * LIVE_CHUNK });
  });

  it('splits interleaved stereo into channels', () => {
    const [l, r] = deinterleave(new Float32Array([1, -1, 2, -2, 3, -3, 9]), 2);
    expect([...l]).toEqual([1, 2, 3]);
    expect([...r]).toEqual([-1, -2, -3]);
  });

  it('plays chunks back to back, with a lead at the start and after a gap', () => {
    expect(scheduleAt(10, null)).toBe(10 + LIVE_LEAD);
    expect(scheduleAt(10, 12.5)).toBe(12.5);
    expect(scheduleAt(10, 9)).toBe(10 + LIVE_LEAD);       // the writer fell behind
  });
});

describe('a job\'s takes, one after another', () => {
  const takes = [{ session: 'a', end: 100, done: true }, { session: 'b', end: 50, done: false }];

  it('finishes a take before moving to the next', () => {
    expect(nextFetch(takes, { index: 0, fetched: 40 })).toEqual({
      cursor: { index: 0, fetched: 40 }, fetch: { session: 'a', start: 40, end: 100 } });
    expect(nextFetch(takes, { index: 0, fetched: 100 })).toEqual({
      cursor: { index: 1, fetched: 0 }, fetch: { session: 'b', start: 0, end: 50 } });
    expect(nextFetch(takes, { index: 1, fetched: 50 })).toEqual({ cursor: { index: 1, fetched: 50 }, fetch: null });
  });

  it('knows when everything of a finished job is in', () => {
    const done = takes.map((t) => ({ ...t, done: true }));
    const { cursor } = nextFetch(done, { index: 1, fetched: 50 });
    expect(allFetched({ running: false, takes: done }, cursor)).toBe(true);
    expect(allFetched({ running: true, takes: done }, cursor)).toBe(false);      // a next take may come
    expect(allFetched({ running: false, takes: done }, { index: 1, fetched: 10 })).toBe(false);
  });
});
