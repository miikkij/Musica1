import { describe, it, expect } from 'vitest';
import { tileSpans, tileKey } from '../src/model/wavetiles.js';

describe('waveform tiles', () => {
  it('covers a pass with the tiles of its file time', () => {
    // offset 1 s at 100 px/s: file time 0 is 100 px left of the pass start
    const spans = tileSpans(200, 1, 100, 200, 400, 128);
    // file x 100..300 -> tiles 0 (0..128), 1 (128..256), 2 (256..384)
    expect(spans.map((p) => p.k)).toEqual([0, 1, 2]);
    expect(spans[0]).toEqual({ k: 0, sx: 100, x: 200, w: 28 });
    expect(spans[1]).toEqual({ k: 1, sx: 0, x: 228, w: 128 });
    expect(spans[2]).toEqual({ k: 2, sx: 0, x: 356, w: 44 });
    expect(spans.reduce((a, p) => a + p.w, 0)).toBeCloseTo(200);
  });

  it('a trimmed clip and the untrimmed one use the same tiles', () => {
    const whole = tileSpans(0, 0, 50, 0, 1000, 256).map((p) => p.k);
    const trimmed = tileSpans(300, 6, 50, 300, 1000, 256).map((p) => p.k); // starts 6 s in
    expect(trimmed.every((k) => whole.includes(k))).toBe(true);
  });

  it('nothing for an empty range or zero zoom; keys round the zoom', () => {
    expect(tileSpans(0, 0, 100, 50, 50)).toEqual([]);
    expect(tileSpans(0, 0, 0, 0, 50)).toEqual([]);
    expect(tileKey('a.wav', 100.000001, 3, 90, '#fff', 2)).toBe(tileKey('a.wav', 100, 3, 90, '#fff', 2));
  });
});
