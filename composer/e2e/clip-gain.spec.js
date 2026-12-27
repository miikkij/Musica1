/**
 * Clip gain (contract 2 clip.gain) and Match Loudness from the clip menu's Gain submenu.
 */
import { test, expect, mockApi, getState, getHistory, trackY, timeX, openSubmenu } from './fixtures.js';

const clip = (id, filename, startTime) => ({ id, filename, startTime, offset: 0, duration: 2, loopCount: 1, meta: {} });
const project = {
  version: 2, name: 'gain', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
  tracks: [
    { id: 't1', name: 'Keys', volume: 1, pan: 0, automation: [], clips: [clip('c1', 'Loops/beat.wav', 0)] },
    { id: 't2', name: 'Pad', volume: 1, pan: 0, automation: [], clips: [clip('c2', 'pad.wav', 0)] },
  ],
};

async function setup(page) {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  const api = await mockApi(page);
  const analyzed = [];
  await page.route('**/api/analyze', (route) => {
    const { filename } = JSON.parse(route.request().postData());
    analyzed.push(filename);
    const lufs = filename === 'pad.wav' ? -20 : -12;
    return route.fulfill({ json: { status: 'done', analysis: { filename, bpm: 120, key: 'A', scale: 'minor', key_confidence: 0.9, lufs } } });
  });
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);
  return { api, analyzed };
}

async function clipMenu(page, t, track, group = 'gain') {
  const box = await page.locator('#timeline-canvas').boundingBox();
  await page.mouse.click(box.x + timeX(t), box.y + trackY(track), { button: 'right' });
  await openSubmenu(page, group);
}

test('Clip Gain sets dB on the clip, saved and undoable', async ({ page, pageErrors }) => {
  await setup(page);
  await clipMenu(page, 1, 0);
  await page.click('#context-menu .ctx-item[data-action="clip-gain"]');
  await page.fill('.dialog-input', '+3.5 dB');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips[0]?.gain).toBe(3.5);
  expect((await getHistory(page)).undoLabel).toBe('Clip gain');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips[0]?.gain || 0).toBe(0);

  // Bad input is refused with a message, nothing changes.
  await clipMenu(page, 1, 0);
  await page.click('#context-menu .ctx-item[data-action="clip-gain"]');
  await page.fill('.dialog-input', 'louder');
  await page.keyboard.press('Enter');
  await expect(page.locator('.toast', { hasText: 'is not a gain in dB' })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('Match Loudness brings the other clips to the right-clicked one, in one step', async ({ page, pageErrors }) => {
  const { analyzed } = await setup(page);
  await page.keyboard.press('Control+a');
  await clipMenu(page, 1, 1); // the pad (-20 LUFS) is the reference
  await page.click('#context-menu .ctx-item[data-action="match-loudness"]');
  await expect(page.locator('.toast', { hasText: 'Matched 2 clips to -20.0 LUFS' })).toBeVisible();
  const clips = (await getState(page)).tracks.map((t) => t.clips[0]);
  expect(clips.map((c) => c.gain || 0)).toEqual([-8, 0]);
  expect(analyzed.sort()).toEqual(['Loops/beat.wav', 'pad.wav']);
  expect((await getHistory(page)).undoLabel).toBe('Match loudness (2 clips)');

  await clipMenu(page, 1, 0);
  await page.click('#context-menu .ctx-item[data-action="reset-gain"]');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips[0]?.gain || 0).toBe(0);
  expect(pageErrors).toEqual([]);
});
