/**
 * Reference tracks: never in the mix or exports; A/B (button or R) hears them level-matched.
 */
import { test, expect, mockApi, getState, getTransport, getHistory, trackY } from './fixtures.js';

const clip = (id, filename) => ({ id, filename, startTime: 0, offset: 0, duration: 2, loopCount: 1, meta: {} });
const project = {
  version: 2, name: 'ref', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
  tracks: [
    { id: 't1', name: 'Mix', volume: 1, pan: 0, automation: [], clips: [clip('c1', 'Loops/beat.wav')] },
    { id: 't2', name: 'Pro track', volume: 1, pan: 0, automation: [], clips: [clip('c2', 'pad.wav')] },
  ],
};

test('mark a reference track, A/B with the level match measured once per document state', async ({ page, pageErrors }) => {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  await mockApi(page);
  const measured = [];
  await page.route('**/api/loudness', (route) => {
    const body = JSON.parse(route.request().postData());
    measured.push(body.project.tracks.map((t) => t.name));
    // The reference (only "Pro track") is 6 dB louder than the mix.
    const isRef = body.project.tracks.length === 1 && body.project.tracks[0].name === 'Pro track';
    return route.fulfill({ json: { lufs: isRef ? -8 : -14, true_peak_db: -1, seconds: 2 } });
  });
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);
  await expect(page.locator('#btn-ab')).toBeHidden();

  const box = await page.locator('#timeline-canvas').boundingBox();
  await page.mouse.click(box.x + 60, box.y + trackY(1) - 30, { button: 'right' });
  await expect(page.locator('#context-menu .ctx-item[data-action="track-reference"]')).toHaveText('Use as Reference Track');
  await page.click('#context-menu .ctx-item[data-action="track-reference"]');
  await expect.poll(async () => (await getState(page)).tracks[1].reference).toBe(true);
  expect((await getHistory(page)).undoLabel).toBe('Use as reference track');
  await expect(page.locator('#btn-ab')).toBeVisible();
  await expect(page.locator('#btn-ab')).toHaveText('A/B: Mix');

  await page.keyboard.press('r');
  await expect(page.locator('#btn-ab')).toHaveText('A/B: Reference');
  await expect(page.locator('#btn-ab')).toHaveAttribute('aria-pressed', 'true');
  const ab = (await getTransport(page)).ab;
  expect(ab.reference).toBe(true);
  expect(ab.referenceGain).toBeCloseTo(10 ** (-6 / 20), 4);
  // The mix is measured from the whole project (the server leaves the reference out); the reference alone.
  expect(measured).toEqual(expect.arrayContaining([['Mix', 'Pro track'], ['Pro track']]));
  await page.click('#btn-ab');
  await expect(page.locator('#btn-ab')).toHaveText('A/B: Mix');
  // Same document: no second measurement.
  await page.keyboard.press('r');
  await expect(page.locator('#btn-ab')).toHaveText('A/B: Reference');
  expect(measured).toHaveLength(2);

  // Unmarking it hides A/B and goes back to the mix. (The A/B button can wrap the transport
  // onto a second row and move the timeline: measure it again.)
  const box2 = await page.locator('#timeline-canvas').boundingBox();
  await page.mouse.click(box2.x + 60, box2.y + trackY(1) - 30, { button: 'right' });
  await expect(page.locator('#context-menu .ctx-item[data-action="track-reference"]')).toHaveText('Stop Using as Reference');
  await page.click('#context-menu .ctx-item[data-action="track-reference"]');
  await expect(page.locator('#btn-ab')).toBeHidden();
  expect((await getTransport(page)).ab.reference).toBe(false);
  expect(pageErrors).toEqual([]);
});
