import { describe, it, expect } from 'vitest';
import {
  neighbourClip, clipOnAdjacentTrack, firstClip, gridStep, trackAfterMove, describeClip, FREE_STEP,
} from '../src/model/keynav.js';

const c = (id, startTime, o = {}) => ({ id, filename: `Loops/${id}.wav`, startTime, offset: 0, duration: 2, loopCount: 1, meta: {}, ...o });
const tracks = [
  { id: 'a', name: 'Keys', clips: [c('a2', 4), c('a1', 0)] },
  { id: 'e', name: 'Empty', clips: [] },
  { id: 'b', name: 'Bass', clips: [c('b1', 3), c('b2', 9)] },
];

describe('keyboard navigation', () => {
  it('left/right go along the track by start time', () => {
    expect(neighbourClip(tracks, 'a1', 1).id).toBe('a2');
    expect(neighbourClip(tracks, 'a2', -1).id).toBe('a1');
    expect(neighbourClip(tracks, 'a2', 1)).toBeNull();
  });

  it('up/down skip empty tracks and pick the clip under the start, else the nearest', () => {
    expect(clipOnAdjacentTrack(tracks, 'a2', 1).id).toBe('b1');   // b1 (3..5) is under 4
    expect(clipOnAdjacentTrack(tracks, 'a1', 1).id).toBe('b1');   // nothing under 0: nearest start
    expect(clipOnAdjacentTrack(tracks, 'b2', -1).id).toBe('a2');
    expect(clipOnAdjacentTrack(tracks, 'a1', -1)).toBeNull();
  });

  it('start clip, steps, track moves', () => {
    expect(firstClip(tracks, 'b').id).toBe('b1');
    expect(firstClip(tracks, 'e').id).toBe('a1');
    expect(firstClip([{ id: 'x', clips: [] }])).toBeNull();
    expect(gridStep('bar', 120, [4, 4])).toBe(2);
    expect(gridStep('1/4', 120, [4, 4])).toBe(0.5);
    expect(gridStep('off', 120, [4, 4])).toBe(FREE_STEP);
    expect(trackAfterMove(0, -1, 3)).toBeNull();
    expect(trackAfterMove(1, 1, 3)).toBe(2);
  });

  it('describes a clip for the live region', () => {
    const clip = c('rhodes_piano_warm', 2.5, { loopCount: 2, fadeIn: 0.05, gain: 3, mute: true });
    expect(describeClip(clip, tracks[0], { bpm: 120, timeSignature: [4, 4] }, { selected: 2 }))
      .toBe('Rhodes Piano Warm on Keys, at bar 2 beat 2, 4.00 seconds, looped 2 times, fade in 50 ms, gain +3.0 dB, muted. 2 clips selected');
    expect(describeClip(null)).toBe('No clip selected');
  });
});
