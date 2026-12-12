import { describe, it, expect } from 'vitest';
import { buildTrackLayout, trackTop, trackIndexAt } from '../src/model/tracklayout.js';

const tracks = [{ h: 90 }, { h: 150 }, { h: 72 }];
const layout = buildTrackLayout(tracks, (t) => t.h, 2);

describe('track layout', () => {
  it('tops are prefix sums of heights plus gaps', () => {
    expect([...layout.tops]).toEqual([0, 92, 244, 318]);
    expect(trackTop(layout, 2)).toBe(244);
    expect(trackTop(layout, 3)).toBe(318);   // where a new track would go
    expect(trackTop(layout, 99)).toBe(318);
  });

  it('finds the track under y, its relative y, and the gaps', () => {
    expect(trackIndexAt(layout, 0)).toEqual({ index: 0, relY: 0, inTrack: true });
    expect(trackIndexAt(layout, 89.5)).toEqual({ index: 0, relY: 89.5, inTrack: true });
    expect(trackIndexAt(layout, 91)).toEqual({ index: 0, relY: 91, inTrack: false }); // the gap
    expect(trackIndexAt(layout, 92)).toEqual({ index: 1, relY: 0, inTrack: true });
    expect(trackIndexAt(layout, 317)).toEqual({ index: 2, relY: 73, inTrack: false });
    expect(trackIndexAt(layout, 318)).toEqual({ index: 3, relY: 0, inTrack: false });
  });

  it('matches a linear scan on many tracks', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ h: 72 + (i * 37) % 169 }));
    const big = buildTrackLayout(many, (t) => t.h, 2);
    for (let y = 0; y < big.tops[300]; y += 13) {
      let cum = 0;
      let want = 300;
      for (let i = 0; i < many.length; i++) {
        if (y < cum + many[i].h + 2) { want = i; break; }
        cum += many[i].h + 2;
      }
      expect(trackIndexAt(big, y).index).toBe(want);
    }
  });

  it('handles an empty project', () => {
    const empty = buildTrackLayout([], () => 90, 2);
    expect(trackIndexAt(empty, 10)).toEqual({ index: 0, relY: 0, inTrack: false });
    expect(trackTop(empty, 0)).toBe(0);
  });
});
