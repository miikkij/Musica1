import { test, expect, mockApi } from './fixtures.js';

/**
 * The player's real envelope scheduling (audio/envelope.js, used by audio/player.js) run in
 * Chromium on an OfflineAudioContext: the rendered gain must follow model/fades.js, including
 * clips whose fade-in and fade-out meet, where the second curve used to overlap the first by
 * a rounding error (setValueCurveAtTime throws) and the fade-out was dropped.
 */
test('scheduled fades match the model when fade-in and fade-out meet', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { scheduleEnvelope, envelopeStats } = await import('/src/audio/envelope.js');
    const { envelopeEvents, fadeGainAt, clipEnvelope } = await import('/src/model/fades.js');
    const { passesInWindow } = await import('/src/model/loop.js');
    let seed = 12345;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const sr = 16000;
    const failures = [];
    let checked = 0;
    for (let n = 0; n < 120; n++) {
      const duration = 0.5 + rand() * 2.5;
      const kind = n % 3;
      const fadeIn = kind === 0 ? duration : rand() * duration;
      const fadeOut = kind === 0 ? 0 : (duration - fadeIn) + rand() * 0.5; // meet or overlap
      const clip = { startTime: 0.1 + rand(), offset: 0, duration, loopCount: 1, fadeIn, fadeOut };
      const t0 = clip.startTime - rand() * 0.1;
      const ctx0 = 0.02 + rand() * 0.5;
      const ctxOf = (t) => ctx0 + (t - t0);
      // Every fourth case schedules late: the audio clock is already inside the clip.
      const late = n % 4 === 3;
      const now = late ? ctxOf(clip.startTime + duration * (0.2 + rand() * 0.3)) : 0;
      const ctx = new OfflineAudioContext(1, Math.ceil(sr * (ctxOf(clip.startTime) + duration + 0.2)), sr);
      const src = new ConstantSourceNode(ctx, { offset: 1 });
      const g = ctx.createGain();
      src.connect(g);
      g.connect(ctx.destination);
      for (const pass of passesInWindow(clip, t0, t0 + 100, { fromStart: true })) {
        scheduleEnvelope(g.gain, envelopeEvents(clip, pass.time, pass.time + pass.length), ctxOf, now);
      }
      src.start(0);
      const data = (await ctx.startRendering()).getChannelData(0);
      const env = clipEnvelope(clip);
      for (const frac of [0.1, 0.3, 0.5, 0.7, 0.85, 0.95]) {
        const i = Math.round((ctxOf(clip.startTime) + duration * frac) * sr);
        const tCtx = i / sr;
        if (tCtx < now + 0.002) continue;
        const expected = fadeGainAt(tCtx - ctxOf(clip.startTime), env);
        checked++;
        if (Math.abs(data[i] - expected) > 0.01) failures.push({ n, frac, late, actual: data[i], expected });
      }
    }
    return { failures: failures.slice(0, 5), failureCount: failures.length, checked, fallbacks: envelopeStats.fallbacks };
  });
  expect(result.checked).toBeGreaterThan(500);
  expect(result.failures).toEqual([]);
  expect(result.fallbacks).toBe(0);
});

test('the loop-region wrap is de-clicked on both sides', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  const r = await page.evaluate(async () => {
    const { PlaybackClock } = await import('/src/model/transport.js');
    const { passesInWindow } = await import('/src/model/loop.js');
    const { envelopeEvents, passEnvelopeOptions, seamEdges } = await import('/src/model/fades.js');
    const { scheduleEnvelope } = await import('/src/audio/envelope.js');
    const sr = 16000;
    const ctx = new OfflineAudioContext(1, sr * 2, sr);
    // A 4 s clip under a 1..2 s loop region, playback from 1.5 s: wraps at ctx 0.6 s.
    const clip = { id: 'c', filename: 'x.wav', startTime: 0, offset: 0, duration: 4, loopCount: 1 };
    const seams = seamEdges([clip]);
    const clock = new PlaybackClock(1.5, 0.1, { start: 1, end: 2 });
    for (let until = 0.2; until <= 1.9; until += 0.1) {
      for (const w of clock.advance(until)) {
        const ctxOf = (t) => w.ctx0 + (t - w.t0);
        for (const pass of passesInWindow(clip, w.t0, w.t1, { fromStart: w.fromStart, limit: w.limit, wrapped: !!w.wrapped })) {
          const src = new ConstantSourceNode(ctx, { offset: 1 });
          const g = ctx.createGain();
          scheduleEnvelope(g.gain, envelopeEvents(clip, pass.time, pass.time + pass.length, passEnvelopeOptions(seams, clip, pass)), ctxOf, 0);
          src.connect(g);
          g.connect(ctx.destination);
          src.start(ctxOf(pass.time));
          src.stop(ctxOf(pass.time + pass.length));
        }
      }
    }
    const data = (await ctx.startRendering()).getChannelData(0);
    const at = (t) => data[Math.round(t * sr)];
    const wrap = 0.6;
    return { before: at(wrap - 0.05), nearEnd: at(wrap - 0.0005), nearStart: at(wrap + 0.0005), after: at(wrap + 0.05) };
  });
  expect(r.before).toBeCloseTo(1, 3);
  expect(r.after).toBeCloseTo(1, 3);
  expect(r.nearEnd).toBeLessThan(0.2);   // ramped down into the wrap ...
  expect(r.nearStart).toBeLessThan(0.2); // ... and up again after it
});

test('overlapping clips on one track are scheduled as an equal-power crossfade', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { scheduleEnvelope } = await import('/src/audio/envelope.js');
    const { envelopeEvents, crossfadeEdges, passEnvelopeOptions } = await import('/src/model/fades.js');
    const { passesInWindow } = await import('/src/model/loop.js');
    const sr = 16000;
    const a = { id: 'a', startTime: 0, offset: 0, duration: 2, loopCount: 1 };
    const b = { id: 'b', startTime: 1.5, offset: 0, duration: 2, loopCount: 1 };
    const xf = crossfadeEdges([a, b]);
    const render = async (clip) => {
      const ctx = new OfflineAudioContext(1, Math.ceil(sr * 4), sr);
      const src = new ConstantSourceNode(ctx, { offset: 1 });
      const g = ctx.createGain();
      src.connect(g);
      g.connect(ctx.destination);
      for (const pass of passesInWindow(clip, 0, 100, { fromStart: true })) {
        scheduleEnvelope(g.gain, envelopeEvents(clip, pass.time, pass.time + pass.length, passEnvelopeOptions(null, clip, pass, xf)), (t) => t, 0);
      }
      src.start(0);
      return (await ctx.startRendering()).getChannelData(0);
    };
    const ga = await render(a);
    const gb = await render(b);
    const power = [1.55, 1.625, 1.75, 1.875, 1.95].map((t) => {
      const i = Math.round(t * sr);
      return ga[i] ** 2 + gb[i] ** 2;
    });
    return { power, before: ga[Math.round(1.2 * sr)], after: gb[Math.round(2.5 * sr)], mid: ga[Math.round(1.75 * sr)] };
  });
  for (const p of result.power) expect(p).toBeCloseTo(1, 2);
  expect(result.before).toBeCloseTo(1, 3);
  expect(result.after).toBeCloseTo(1, 3);
  expect(result.mid).toBeCloseTo(Math.SQRT1_2, 2);
});
