import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DECLICK, equalPower, effectiveFades, fadeGainAt, clipEnvelope, envelopeEvents, evaluateEvents,
  envelopeParamOps, curveAsRamps, CURVE_GAP,
  isSeamless, seamEdges, declickOptions, fadeProgress, fadeProgressFields, passEnvelopeOptions, crossfadeEdges,
  makeEdgeMemo, edgeSignature,
} from '../src/model/fades.js';
import { splitClipFields } from '../src/model/clipedit.js';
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

describe('partial fades and seams (shared fixture)', () => {
  for (const c of fixture.partialCases) {
    it(`matches the fixture: ${c.name}`, () => {
      const clip = { startTime: 0, offset: 0, ...c.clip };
      const env = clipEnvelope(clip, DECLICK, { declickIn: c.declickIn, declickOut: c.declickOut });
      for (const [t, g] of c.points) expect(fadeGainAt(t, env)).toBeCloseTo(g, 12);
    });
  }
  for (const c of fixture.seamCases) {
    it(`seam rule: ${c.name}`, () => {
      expect(isSeamless({ id: 'l', ...c.left }, { id: 'r', ...c.right })).toBe(c.seamless);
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

describe('envelope param ops (what the player schedules)', () => {
  it('uses one curve when the fade-in and fade-out meet', () => {
    const clip = { startTime: 0.3, duration: 2, loopCount: 1, fadeIn: 1.2, fadeOut: 0.8 };
    const events = envelopeEvents(clip, 0.3, 2.3);
    expect(events.filter((e) => e.type === 'curve')).toHaveLength(1);
    const env = clipEnvelope(clip);
    for (let k = 0; k <= 200; k++) {
      const t = 0.3 + (2 * k) / 200;
      expect(Math.abs(evaluateEvents(events, t) - fadeGainAt(t - 0.3, env))).toBeLessThan(2e-5);
    }
  });

  it('never lets a curve start before the previous one ends in ctx time', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let n = 0; n < 2000; n++) {
      const dur = 0.5 + rand() * 8;
      const clip = { startTime: rand() * 30, duration: dur, loopCount: 1 + Math.floor(rand() * 3), fadeIn: rand() * dur, fadeOut: rand() * dur };
      const t0 = clip.startTime - rand() * 0.1;
      const ctx0 = 3 + rand() * 500;
      const ctxOf = (t) => ctx0 + (t - t0);
      for (const pass of passesInWindow(clip, t0, t0 + 1000, { fromStart: true })) {
        const ops = envelopeParamOps(envelopeEvents(clip, pass.time, pass.time + pass.length), ctxOf);
        let lastEnd = -Infinity;
        for (const op of ops) {
          if (op.method === 'curve') {
            expect(op.time).toBeGreaterThan(lastEnd);
            lastEnd = op.time + op.duration;
          } else {
            expect(op.time).toBeGreaterThanOrEqual(lastEnd);
          }
        }
      }
    }
  });

  it('nudges a rounding overlap by CURVE_GAP', () => {
    const a = { type: 'curve', time: 0, duration: 1, values: new Float32Array([0, 1]) };
    const b = { type: 'curve', time: 1, duration: 1, values: new Float32Array([1, 0]) };
    const ctxOf = (t) => (t === 1 ? 1 - 1e-16 : t); // the second start rounds a hair early
    const ops = envelopeParamOps([a, b], ctxOf);
    expect(ops[1].time).toBeCloseTo(1 + CURVE_GAP, 12);
    expect(ops[1].time).toBeGreaterThan(ops[0].time + ops[0].duration);
  });

  it('trims a curve already under way to the audio clock instead of shifting it', () => {
    const clip = { startTime: 0, duration: 4, loopCount: 1, fadeIn: 2 };
    const events = envelopeEvents(clip, 0, 4);
    const env = clipEnvelope(clip);
    const ops = envelopeParamOps(events, (t) => 10 + t, 11); // clock is 1 s into the fade-in
    const curve = ops.find((o) => o.method === 'curve');
    expect(curve.time).toBe(11);
    expect(curve.time + curve.duration).toBeCloseTo(12, 9); // still ends with the fade
    expect(curve.values[0]).toBeCloseTo(fadeGainAt(1, env), 4);
    expect(curve.values[curve.values.length - 1]).toBeCloseTo(1, 6);
  });

  it('holds the end value of a curve that is already over', () => {
    const events = [{ type: 'curve', time: 0, duration: 1, values: new Float32Array([1, 0.5]) }];
    expect(envelopeParamOps(events, (t) => t, 5)).toEqual([{ method: 'set', value: 0.5, time: 1 }]);
  });

  it('falls back to ramps along the curve, not a step to its end', () => {
    const op = { method: 'curve', time: 2, duration: 1, values: new Float32Array([0, 1, 0]) };
    const ramps = curveAsRamps(op, 4);
    expect(ramps.map((r) => r.time)).toEqual([2.25, 2.5, 2.75, 3]);
    expect(ramps.map((r) => r.value)).toEqual([0.5, 1, 0.5, 0]);
  });
});

describe('split transparency (partial fades + seamless seams)', () => {
  /** Gain of a set of clips on one track at timeline time t, each with its seam options. */
  function trackGain(clips, t) {
    const seams = seamEdges(clips);
    let g = 0;
    for (const c of clips) {
      if (t < c.startTime || t >= c.startTime + c.duration * c.loopCount) continue;
      g += fadeGainAt(t - c.startTime, clipEnvelope(c, DECLICK, declickOptions(seams, c)));
    }
    return g;
  }

  function split(c, t) {
    const parts = splitClipFields(c, t);
    return [{ ...c, ...parts.left, id: c.id }, { ...c, ...parts.right, id: `${c.id}+` }];
  }

  const cases = [
    ['cut inside the fade-in', { fadeIn: 2, fadeOut: 0 }, 1.0],
    ['cut inside the fade-out', { fadeIn: 0, fadeOut: 3 }, 2.5],
    ['cut where fades meet', { fadeIn: 1.2, fadeOut: 2.8 }, 1.7],
    ['overlapping fades (scaled to meet)', { fadeIn: 3, fadeOut: 3 }, 0.8],
    ['cut outside the fades', { fadeIn: 0.5, fadeOut: 0.5 }, 2.0],
    ['no fades at all', {}, 1.3],
  ];
  for (const [name, fades, at] of cases) {
    it(`reproduces the unsplit gain: ${name}`, () => {
      const orig = { id: 'a', filename: 'x.wav', startTime: 1, offset: 0, duration: 4, loopCount: 1, ...fades };
      const halves = split(orig, 1 + at);
      for (let k = 0; k <= 4000; k++) {
        const t = 1 + (4 * k) / 4000 - 1e-9;
        expect(Math.abs(trackGain(halves, t) - trackGain([orig], t))).toBeLessThan(1e-9);
      }
      // No notch at the seam: the samples right around the cut are the original's.
      for (const dt of [-1e-4, -1e-6, 0, 1e-6, 1e-4]) {
        expect(trackGain(halves, 1 + at + dt)).toBeCloseTo(trackGain([orig], 1 + at + dt), 9);
      }
    });
  }

  it('reproduces a looped clip with phase split twice inside its fades', () => {
    const orig = { id: 'a', filename: 'x.wav', startTime: 0.5, offset: 0.25, duration: 1, loopCount: 3.5, phase: 0.3, fadeIn: 1.5, fadeOut: 2 };
    const [l, r] = split(orig, 1.2);
    const [m, r2] = split(r, 2.9);
    for (let k = 0; k <= 3500; k++) {
      const t = 0.5 + (3.5 * k) / 3500 - 1e-9;
      expect(Math.abs(trackGain([l, m, r2], t) - trackGain([orig], t))).toBeLessThan(1e-9);
    }
  });

  it('schedules the halves like the original (playback events, no notch)', () => {
    const orig = { id: 'a', filename: 'x.wav', startTime: 0, offset: 0, duration: 4, loopCount: 1, fadeIn: 2.5, fadeOut: 1.5 };
    const halves = split(orig, 1.25);
    const seams = seamEdges(halves);
    const evs = halves.map((c) => envelopeEvents(c, c.startTime, c.startTime + c.duration * c.loopCount, declickOptions(seams, c)));
    const ref = envelopeEvents(orig, 0, 4);
    for (let k = 0; k < 800; k++) {
      const t = (4 * k) / 800;
      const i = t < halves[1].startTime ? 0 : 1;
      expect(Math.abs(evaluateEvents(evs[i], t) - evaluateEvents(ref, t))).toBeLessThan(5e-5);
    }
  });

  it('a half on its own still gets de-click ramps at the cut', () => {
    const orig = { id: 'a', filename: 'x.wav', startTime: 0, offset: 0, duration: 4, loopCount: 1, fadeIn: 2 };
    const [, right] = split(orig, 1);
    const env = clipEnvelope(right); // no neighbour: both edges de-clicked
    expect(env.dcIn).toBe(DECLICK);  // starts mid-curve: extra ramp, not a new fade
    expect(fadeGainAt(0, env)).toBe(0);
    expect(fadeGainAt(0.01, env)).toBeCloseTo(Math.sin((Math.PI / 2) * (1.01 / 2)), 9);
  });
});

describe('seams', () => {
  const base = { id: 'l', filename: 'x.wav', startTime: 0, offset: 0.5, duration: 2, loopCount: 1 };

  it('split halves are seamless (single pass and looped)', () => {
    const p1 = splitClipFields(base, 0.7);
    expect(isSeamless({ ...base, ...p1.left }, { ...base, ...p1.right, id: 'r' })).toBe(true);
    const loop = { ...base, loopCount: 2.5, phase: 0.4 };
    const p2 = splitClipFields(loop, 3.1);
    expect(isSeamless({ ...loop, ...p2.left }, { ...loop, ...p2.right, id: 'r' })).toBe(true);
  });

  it('a copy placed right after a loop continues it; other neighbours are not seamless', () => {
    expect(isSeamless(base, { ...base, id: 'r', startTime: 2 })).toBe(true);                  // loop continuity
    expect(isSeamless(base, { ...base, id: 'r', startTime: 2, offset: 2.5 })).toBe(true);     // file continuity
    expect(isSeamless(base, { ...base, id: 'r', startTime: 2.01 })).toBe(false);              // gap
    expect(isSeamless(base, { ...base, id: 'r', startTime: 2, offset: 1 })).toBe(false);      // source jump
    expect(isSeamless(base, { ...base, id: 'r', startTime: 2, filename: 'y.wav' })).toBe(false);
    expect(isSeamless(base, { ...base, id: 'r', startTime: 2, mute: true })).toBe(false);
    expect(isSeamless({ ...base, missing: true }, { ...base, id: 'r', startTime: 2 })).toBe(false);
  });

  it('seamEdges marks both sides of every seamless seam', () => {
    const clips = [base, { ...base, id: 'r', startTime: 2 }, { ...base, id: 'z', startTime: 7 }];
    const s = seamEdges(clips);
    expect(s.get('l')).toEqual({ in: false, out: true });
    expect(s.get('r')).toEqual({ in: true, out: false });
    expect(s.has('z')).toBe(false);
    expect(declickOptions(s, clips[1])).toEqual({ declickIn: false, declickOut: true });
  });
});

describe('fade progress fields', () => {
  it('sanitises and keeps only non-default values', () => {
    expect(fadeProgress({ fadeIn: 1, fadeInFrom: 0.3, fadeInTo: 0.2 })).toEqual({ inFrom: 0, inTo: 1, outFrom: 1, outTo: 0 });
    expect(fadeProgress({ fadeIn: 0, fadeInFrom: 0.3 })).toEqual({ inFrom: 0, inTo: 1, outFrom: 1, outTo: 0 });
    expect(fadeProgress({ fadeOut: 1, fadeOutFrom: 0.8, fadeOutTo: 'x' })).toEqual({ inFrom: 0, inTo: 1, outFrom: 0.8, outTo: 0 });
    expect(fadeProgressFields({ fadeIn: 1, fadeInFrom: 0.25, fadeInTo: 1, fadeOut: 1, fadeOutTo: 0.5 }))
      .toEqual({ fadeInFrom: 0.25, fadeOutTo: 0.5 });
    expect(fadeProgressFields({ fadeIn: 1 })).toEqual({});
  });
});

describe('loop-wrap de-click ramps (playback only)', () => {
  it('ramps a pass cut at the loop end down to silence and a resumed pass up from it', () => {
    const clip = { startTime: 0, duration: 4, loopCount: 1 };
    const out = envelopeEvents(clip, 1, 3, { rampOut: DECLICK });   // pass cut at the wrap (3 s)
    expect(evaluateEvents(out, 2)).toBe(1);
    expect(evaluateEvents(out, 3 - DECLICK / 2)).toBeCloseTo(Math.SQRT1_2, 4);
    expect(evaluateEvents(out, 3)).toBeCloseTo(0, 6);
    const back = envelopeEvents(clip, 1, 4, { rampIn: DECLICK });   // resumed at the loop start (1 s)
    expect(evaluateEvents(back, 1)).toBe(0);
    expect(evaluateEvents(back, 1 + DECLICK / 2)).toBeCloseTo(Math.SQRT1_2, 4);
    expect(evaluateEvents(back, 2)).toBe(1);
    // ... multiplied with the clip's own fade.
    const faded = envelopeEvents({ ...clip, fadeOut: 2 }, 1, 3, { rampOut: DECLICK });
    const env = clipEnvelope({ ...clip, fadeOut: 2 });
    expect(evaluateEvents(faded, 2.5)).toBeCloseTo(fadeGainAt(2.5, env), 4);
    expect(evaluateEvents(faded, 3)).toBeCloseTo(0, 6);
  });

  it('passEnvelopeOptions turns the pass wrap flags into ramps', () => {
    const clip = { id: 'c', startTime: 0, duration: 4, loopCount: 1 };
    expect(passEnvelopeOptions(new Map(), clip, { wrapIn: true, wrapOut: true }))
      .toEqual({ declickIn: true, declickOut: true, rampIn: DECLICK, rampOut: DECLICK });
    expect(passEnvelopeOptions(new Map([['c', { in: true, out: false }]]), clip, {}))
      .toEqual({ declickIn: false, declickOut: true, rampIn: 0, rampOut: 0 });
  });
});

describe('crossfades', () => {
  for (const c of fixture.crossfadeCases) {
    it(`crossfade rule: ${c.name}`, () => {
      const clips = c.clips.map((clip, i) => ({ id: `c${i}`, ...clip }));
      const edges = crossfadeEdges(clips);
      const got = Object.fromEntries([...edges].map(([id, e]) => [id.slice(1), [e.in, e.out]]));
      expect(Object.keys(got).sort()).toEqual(Object.keys(c.edges).sort());
      for (const [k, [fin, fout]] of Object.entries(c.edges)) {
        expect(got[k][0]).toBeCloseTo(fin, 9);
        expect(got[k][1]).toBeCloseTo(fout, 9);
        const [inFrom, inTo, outFrom, outTo] = c.progress?.[k] || [0, 1, 1, 0];
        const e = edges.get(`c${k}`);
        expect([e.inFrom, e.inTo, e.outFrom, e.outTo].map((v) => +v.toFixed(9))).toEqual([inFrom, inTo, outFrom, outTo]);
      }
    });
  }

  it('is an equal-power crossfade over the overlap', () => {
    const a = { id: 'a', startTime: 0, duration: 4, loopCount: 1 };
    const b = { id: 'b', startTime: 3, duration: 4, loopCount: 1 };
    const xf = crossfadeEdges([a, b]);
    const envA = clipEnvelope(a, undefined, declickOptions(null, a, xf));
    const envB = clipEnvelope(b, undefined, declickOptions(null, b, xf));
    expect(envA.fadeOut).toBe(1);
    expect(envB.fadeIn).toBe(1);
    for (let t = 3; t <= 4; t += 0.125) {
      const gA = fadeGainAt(t - a.startTime, envA);
      const gB = fadeGainAt(t - b.startTime, envB);
      expect(gA ** 2 + gB ** 2).toBeCloseTo(1, 9);
    }
  });

  it('keeps a longer explicit fade and leaves partial fades alone', () => {
    const a = { id: 'a', startTime: 0, duration: 4, loopCount: 1, fadeOut: 2 };
    const b = { id: 'b', startTime: 3.5, duration: 4, loopCount: 1, fadeIn: 1, fadeInFrom: 0.5 };
    const xf = crossfadeEdges([a, b]);
    expect(clipEnvelope(a, undefined, declickOptions(null, a, xf)).fadeOut).toBe(2);
    const envB = clipEnvelope(b, undefined, declickOptions(null, b, xf));
    expect(envB.fadeIn).toBe(1);
    expect(envB.inFrom).toBe(0.5);
  });

  it('reaches the scheduled playback envelope', () => {
    const a = { id: 'a', startTime: 0, duration: 4, loopCount: 1 };
    const b = { id: 'b', startTime: 3, duration: 4, loopCount: 1 };
    const xf = crossfadeEdges([a, b]);
    const [pass] = passesInWindow(a, 0, 10);
    const events = envelopeEvents(a, pass.time, pass.time + pass.length, passEnvelopeOptions(null, a, pass, xf));
    expect(evaluateEvents(events, 3.5)).toBeCloseTo(Math.SQRT1_2, 4); // float32 curve points
  });
});

describe('crossfades across a split', () => {
  const gainOf = (clips, t) => {
    const seams = seamEdges(clips);
    const xf = crossfadeEdges(clips);
    return clips.reduce((sum, c) => {
      const tau = t - c.startTime;
      const len = c.duration * c.loopCount;
      if (tau < 0 || tau > len) return sum;
      return sum + fadeGainAt(tau, clipEnvelope(c, undefined, declickOptions(seams, c, xf)));
    }, 0);
  };
  const a = { id: 'a', filename: 'a.wav', startTime: 0, offset: 0, duration: 4, loopCount: 1 };
  const b = { id: 'b', filename: 'b.wav', startTime: 3, offset: 0, duration: 4, loopCount: 1 };

  for (const at of [3.5, 3.1, 3.9, 2.5]) {
    it(`a split at ${at} s sounds like the unsplit clip`, () => {
      const { left, right } = splitClipFields(a, at, declickOptions(seamEdges([a, b]), a));
      const halves = [{ ...a, ...left, id: 'a1' }, { ...a, ...right, id: 'a2' }];
      for (let t = 0.01; t < 7; t += 0.0625) {
        expect(gainOf([...halves, b], t)).toBeCloseTo(gainOf([a, b], t), 6);
      }
    });
  }
});


describe('edge memo', () => {
  const clip = (id, startTime, extra = {}) => ({ id, filename: 'a.wav', startTime, offset: 0, duration: 4, loopCount: 1, ...extra });

  it('recomputes seams and crossfades only when the clip structure changed', () => {
    const memo = makeEdgeMemo();
    const track = { clips: [clip('L', 0), clip('R', 4, { offset: 4 })] };
    const first = memo(track);
    expect(first.seams.get('L')).toEqual({ in: false, out: true });
    expect(memo(track)).toBe(first);
    track.clips[1].fadeIn = 0.5; // fades don't change seams or crossfades
    expect(memo(track)).toBe(first);
    track.clips[1].startTime = 3; // now they overlap: no seam, a crossfade
    const moved = memo(track);
    expect(moved).not.toBe(first);
    expect(moved.seams.size).toBe(0);
    expect(moved.xfades.get('L').out).toBeCloseTo(1);
    track.clips[1].mute = true;
    expect(memo(track).xfades.size).toBe(0);
  });

  it('the signature covers every field the edges read', () => {
    const base = clip('A', 0);
    const sig = edgeSignature([base]);
    for (const [k, v] of Object.entries({ id: 'B', filename: 'b.wav', startTime: 1, offset: 1, duration: 3, loopCount: 2, phase: 1, mute: true, missing: true })) {
      expect(edgeSignature([{ ...base, [k]: v }])).not.toBe(sig);
    }
  });
});
