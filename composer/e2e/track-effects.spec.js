/**
 * Track Effects dialog: EQ and reverb send per track, live while open, one undo step on OK.
 */
import { test, expect, mockApi, getState, getHistory, trackY } from './fixtures.js';

const project = {
  version: 2, name: 'fx', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
  tracks: [{ id: 't1', name: 'Keys', volume: 1, pan: 0, automation: [],
    clips: [{ id: 'c1', filename: 'Loops/beat.wav', startTime: 0, offset: 0, duration: 2, loopCount: 1, meta: {} }] }],
};

async function setSlider(page, id, value) {
  await page.locator(`#fx-${id}`).evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input')); }, value);
}

test('set EQ and reverb in the dialog: OK is one undo step, Cancel restores', async ({ page, pageErrors }) => {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  await mockApi(page);
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  const box = await page.locator('#timeline-canvas').boundingBox();
  const openDialog = async () => {
    await page.mouse.click(box.x + 60, box.y + trackY(0) - 30, { button: 'right' });
    await page.click('#context-menu .ctx-item[data-action="track-effects"]');
    await expect(page.locator('.dialog-title', { hasText: 'Effects: Keys' })).toBeVisible();
  };

  await openDialog();
  await setSlider(page, 'low', 6);
  await setSlider(page, 'midFreq', 2500);
  await setSlider(page, 'mid', -3);
  await setSlider(page, 'reverb', 30);
  await expect(page.locator('#fx-low-out')).toHaveText('+6.0 dB');
  await expect(page.locator('#fx-midFreq-out')).toHaveText('2.5 kHz');
  await expect.poll(async () => (await getState(page)).tracks[0]?.reverb).toBe(0.3); // live
  await page.click('.dialog-box .dialog-ok');
  const t = (await getState(page)).tracks[0];
  expect(t.eq).toEqual({ low: 6, mid: -3, midFreq: 2500, high: 0 });
  expect((await getHistory(page)).undoLabel).toBe('Track effects');

  // Cancel puts back what was there.
  await openDialog();
  await setSlider(page, 'low', -12);
  await page.click('.dialog-box button:has-text("Cancel")');
  expect((await getState(page)).tracks[0].eq.low).toBe(6);

  // Playback runs through the EQ and the reverb send (the mixer's graph) without errors.
  await page.keyboard.press('Space');
  await expect.poll(async () => (await page.evaluate(() => window.__musica.getTransport())).playing).toBe(true);
  await page.waitForTimeout(400);
  await page.keyboard.press('Space');

  // Undo removes the effects in one step.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await getState(page)).tracks[0]?.eq).toBeUndefined();
  expect((await getState(page)).tracks[0].reverb).toBeUndefined();
  expect(pageErrors).toEqual([]);
});
