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
