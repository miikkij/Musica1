import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DECLICK, equalPower, effectiveFades, fadeGainAt, clipEnvelope, envelopeEvents, evaluateEvents,
} from '../src/model/fades.js';
import { passesInWindow } from '../src/model/loop.js';

// Shared with composer/tests/test_editing_export.py: export must produce these values too.
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/fade-curve.json', import.meta.url)), 'utf8'));

describe('fade curve (shared fixture)', () => {
  it('uses the shared de-click length', () => {
    expect(DECLICK).toBe(fixture.declick);
  });

  for (const c of fixture.cases) {
    it(`matches the fixture: fadeIn ${c.fadeIn}, fadeOut ${c.fadeOut}, length ${c.length}`, () => {
      const env = effectiveFades(c.fadeIn, c.fadeOut, c.length);
      expect(env.fadeIn).toBeCloseTo(c.effective[0], 12);
      expect(env.fadeOut).toBeCloseTo(c.effective[1], 12);
      for (const [t, g] of c.points) {
        expect(fadeGainAt(t, { ...env, length: c.length })).toBeCloseTo(g, 12);
      }
    });
  }
});

describe('equal-power fades', () => {
  it('is sin-shaped and sums to constant power with its mirror', () => {
    expect(equalPower(0)).toBe(0);
    expect(equalPower(1)).toBe(1);
    for (const x of [0.1, 0.3, 0.5, 0.9]) {
      expect(equalPower(x) ** 2 + equalPower(1 - x) ** 2).toBeCloseTo(1, 12);
    }
  });

  it('applies over the whole looped span, not per pass', () => {
    const clip = { startTime: 1, duration: 2, loopCount: 3, fadeIn: 0, fadeOut: 1 };
    const env = clipEnvelope(clip);
    expect(env.length).toBe(6);
    expect(fadeGainAt(2.5, env)).toBe(1);          // inside pass 1, no fade at pass boundaries
    expect(fadeGainAt(5.5, env)).toBeCloseTo(Math.SQRT1_2, 12);
  });
});

describe('scheduled envelope events', () => {
  /** Evaluate the per-pass events like an AudioParam and compare to the exact curve. */
  function checkClip(clip) {
    const env = clipEnvelope(clip);
    for (const pass of passesInWindow(clip, 0, 1000)) {
      const events = envelopeEvents(clip, pass.time, pass.time + pass.length);
      // Curves never overlap and are in time order.
      for (let i = 1; i < events.length; i++) {
        const prev = events[i - 1];
        const prevEnd = prev.time + (prev.duration || 0);
        expect(events[i].time).toBeGreaterThanOrEqual(prevEnd - 1e-12);
      }
      for (let k = 0; k <= 400; k++) {
        const t = pass.time + (pass.length * k) / 400;
        expect(Math.abs(evaluateEvents(events, t) - fadeGainAt(t - clip.startTime, env))).toBeLessThan(2e-5);
      }
    }
  }

  it('matches the curve for plain clips with and without fades', () => {
    checkClip({ startTime: 0, duration: 2, loopCount: 1 });
    checkClip({ startTime: 3, duration: 2, loopCount: 1, fadeIn: 0.5, fadeOut: 0.75 });
  });

  it('matches the curve for loops: fade-in in the first pass, fade-out in the last', () => {
    checkClip({ startTime: 1, duration: 1.5, loopCount: 3.5, fadeIn: 2, fadeOut: 2.2 });
    checkClip({ startTime: 0, duration: 1, loopCount: 2, phase: 0.4, fadeIn: 0.3, fadeOut: 0.3 });
  });

  it('meets in the middle when the fades overlap', () => {
    checkClip({ startTime: 0, duration: 1, loopCount: 1, fadeIn: 0.8, fadeOut: 0.8 });
  });

  it('starts mid-fade when playback starts inside the clip', () => {
    const clip = { startTime: 0, duration: 4, loopCount: 1, fadeIn: 2 };
    const events = envelopeEvents(clip, 1, 4);
    expect(events[0].type).toBe('curve');
    expect(events[0].time).toBe(1);
    expect(evaluateEvents(events, 1)).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('has a de-click ramp even without fades', () => {
    const events = envelopeEvents({ startTime: 0, duration: 2, loopCount: 1 }, 0, 2);
    expect(evaluateEvents(events, 0)).toBe(0);
    expect(evaluateEvents(events, DECLICK / 2)).toBeCloseTo(Math.SQRT1_2, 4);
    expect(evaluateEvents(events, 1)).toBe(1);
    expect(evaluateEvents(events, 2)).toBeCloseTo(0, 6);
  });
});
