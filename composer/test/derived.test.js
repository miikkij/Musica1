import { describe, it, expect } from 'vitest';
import { planRender, rescaleClip } from '../src/model/derived.js';

describe('planRender', () => {
  it('stretches an original clip to the project tempo', () => {
    const plan = planRender({ filename: 'Loops/a.wav', meta: { bpm: 120 } }, { currentBpm: 120, targetBpm: 128 });
    expect(plan).toMatchObject({ source: 'Loops/a.wav', sourceBpm: 120, targetBpm: 128, semitones: 0, identity: false });
    expect(plan.ratio).toBeCloseTo(120 / 128);
    expect(plan.meta).toEqual({ derivedFrom: 'Loops/a.wav', sourceBpm: 120, semitones: 0, bpm: 128 });
  });

  it('renders a derived clip again from its original, with cumulative settings', () => {
    const derived = { filename: 'Stretched/Loops/a_128bpm.wav', meta: { derivedFrom: 'Loops/a.wav', sourceBpm: 120, semitones: 0, bpm: 128 } };
    const plan = planRender(derived, { currentBpm: 128, targetBpm: 128, semitones: 3 });
    expect(plan).toMatchObject({ source: 'Loops/a.wav', sourceBpm: 120, targetBpm: 128, semitones: 3, ratio: 1, identity: false });
  });

  it('goes back to the original file when the changes cancel out', () => {
    const derived = { filename: 'Stretched/a_+2st.wav', meta: { derivedFrom: 'a.wav', sourceBpm: null, semitones: 2 } };
    const plan = planRender(derived, { semitones: 0 });
    expect(plan.identity).toBe(true);
    expect(plan.source).toBe('a.wav');
    expect(plan.meta).toEqual({ derivedFrom: null, sourceBpm: null, semitones: null });

    const back = planRender({ filename: 'S/a_128bpm.wav', meta: { derivedFrom: 'a.wav', sourceBpm: 120, semitones: 0, bpm: 128 } },
      { currentBpm: 128, targetBpm: 120 });
    expect(back.identity).toBe(true);
    expect(back.ratio).toBeCloseTo(128 / 120);
    expect(back.meta.bpm).toBe(120);
  });

  it('transposes a clip of unknown tempo without stretching', () => {
    const plan = planRender({ filename: 'pad.wav', meta: {} }, { semitones: -5 });
    expect(plan).toMatchObject({ sourceBpm: null, targetBpm: null, ratio: 1, identity: false });
    expect(plan.meta).toEqual({ derivedFrom: 'pad.wav', sourceBpm: null, semitones: -5 });
  });
});

describe('rescaleClip', () => {
  it('keeps a full-length clip full length', () => {
    expect(rescaleClip({ offset: 0, duration: 8 }, 120 / 128, 7.5, 8)).toEqual({ offset: 0, duration: 7.5 });
  });

  it('scales trimmed clips and clamps to the new file', () => {
    const r = rescaleClip({ offset: 2, duration: 4 }, 0.5, 4, 8);
    expect(r).toEqual({ offset: 1, duration: 2 });
    expect(rescaleClip({ offset: 1, duration: 6 }, 2, 10, null)).toEqual({ offset: 2, duration: 8 });
  });

  it('scales the loop phase with the audio', () => {
    expect(rescaleClip({ offset: 0, duration: 8, phase: 2 }, 0.5, 4, 8)).toEqual({ offset: 0, duration: 4, phase: 1 });
  });
});
