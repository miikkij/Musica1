import { describe, it, expect } from 'vitest';
import { recentResults, resultSeed, rerunRequest, resultSummary, MAX_RESULTS } from '../src/model/genresults.js';

const entry = (id, over = {}) => ({
  id, state: 'done', mode: 'loop', files: [`Loops/${id}.wav`], created: 1000,
  items: [{ filename: `Loops/${id}.wav`, midi: null, meta: { seed: 42 } }],
  request: { generator: 'rc_gradio', mode: 'loop', params: { prompt: 'Pad', bpm: 120, seed: -1, steps: 100 } },
  ...over,
});

describe('recentResults', () => {
  it('keeps finished entries with takes, newest first, at most six', () => {
    const history = [
      entry('a', { created: 9 }),
      entry('b', { state: 'running', files: [] }),
      entry('c', { state: 'error' }),
      entry('d', { files: [] }),
      ...Array.from({ length: 8 }, (_, i) => entry(`e${i}`, { created: 8 - i })),
    ];
    const out = recentResults(history);
    expect(out).toHaveLength(MAX_RESULTS);
    expect(out.map((e) => e.id)).toEqual(['a', 'e0', 'e1', 'e2', 'e3', 'e4']);
  });

  it('hides results from before a clear', () => {
    const history = [entry('new', { created: 2000 }), entry('old', { created: 1000 })];
    expect(recentResults(history, { clearedAt: 1500 }).map((e) => e.id)).toEqual(['new']);
    expect(recentResults(null)).toEqual([]);
  });
});

describe('resultSeed', () => {
  it('prefers the first take with a seed, then a fixed request seed', () => {
    expect(resultSeed(entry('a'))).toBe(42);
    expect(resultSeed(entry('a', { items: [{ filename: 'x', meta: {} }, { filename: 'y', meta: { seed: 7 } }] }))).toBe(7);
    expect(resultSeed(entry('a', { items: [], request: { generator: 'g', mode: 'm', params: { seed: 5 } } }))).toBe(5);
    expect(resultSeed(entry('a', { items: [{ filename: 'x', meta: { seed: 0 } }] }))).toBe(0);   // 0 is a real seed
    expect(resultSeed(entry('a', { items: [] }))).toBeNull();                                      // random, unknown
    expect(resultSeed(null)).toBeNull();
  });
});

describe('rerunRequest', () => {
  it('re-sends the same request with the same seed', () => {
    const e = entry('a');
    const { body, error } = rerunRequest(e, { sameSeed: true });
    expect(error).toBeNull();
    expect(body).toEqual({ generator: 'rc_gradio', mode: 'loop', params: { prompt: 'Pad', bpm: 120, seed: 42, steps: 100 } });
    expect(e.request.params.seed).toBe(-1); // the stored request is not mutated
  });

  it('re-rolls with a random seed', () => {
    const e = entry('a', { request: { generator: 'rc_gradio', mode: 'variations', count: 4, params: { prompt: 'Pad', seed: 99 } } });
    expect(rerunRequest(e).body).toEqual({ generator: 'rc_gradio', mode: 'variations', count: 4, params: { prompt: 'Pad', seed: -1 } });
  });

  it('variations restart from the first take seed', () => {
    const e = entry('v', {
      mode: 'variations', files: ['a', 'b'],
      items: [{ filename: 'a', meta: { seed: 100 } }, { filename: 'b', meta: { seed: 101 } }],
      request: { generator: 'rc_gradio', mode: 'variations', count: 2, params: { prompt: 'x', seed: -1 } },
    });
    expect(rerunRequest(e, { sameSeed: true }).body.params.seed).toBe(100);
  });

  it('explains why a same-seed re-run is impossible', () => {
    expect(rerunRequest(entry('a', { items: [] }), { sameSeed: true }).error).toMatch(/unknown/);
    const noSeed = entry('a', { request: { generator: 'ace_step', mode: 'song', params: { prompt: 'x' } } });
    expect(rerunRequest(noSeed, { sameSeed: true }).error).toMatch(/doesn't take a seed/);
    expect(rerunRequest(noSeed).body).toEqual({ generator: 'ace_step', mode: 'song', params: { prompt: 'x' } });
  });

  it('rejects missing or malformed stored requests', () => {
    for (const request of [undefined, null, [], 'x', { mode: 'loop', params: {} }, { generator: 'g', mode: 'loop' },
      { generator: 'g', mode: 'loop', params: [] }, { generator: 'g', mode: 'loop', params: {}, count: 'four' }]) {
      const { body, error } = rerunRequest(entry('a', { request }));
      expect(body).toBeNull();
      expect(error).toMatch(/before re-running/);
    }
  });
});

describe('resultSummary', () => {
  it('names mode, takes and seed', () => {
    expect(resultSummary(entry('a'), { loop: 'Loop' })).toBe('Loop · seed 42');
    expect(resultSummary(entry('a', { mode: 'variations', files: ['x', 'y', 'z'] }), { variations: 'Variations' }))
      .toBe('Variations · 3 takes · seed 42');
    expect(resultSummary(entry('a', { items: [], mode: 'song' }))).toBe('song');
  });
});
