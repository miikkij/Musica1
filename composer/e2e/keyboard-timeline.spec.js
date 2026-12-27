/**
 * Keyboard-only timeline: Tab to it, arrows select, Alt+arrows move, Shift/Ctrl+Shift+arrows
 * trim, I/O fade, Enter seeks; the live region says what is selected. Outside it the keys
 * keep their own meaning.
 */
import { test, expect, mockApi, getState, getHistory, getTransport } from './fixtures.js';

const clip = (id, filename, startTime) => ({ id, filename, startTime, offset: 0, duration: 2, loopCount: 1, meta: {} });
const project = {
  version: 2, name: 'kb', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
  tracks: [
    { id: 't1', name: 'Keys', volume: 1, pan: 0, automation: [], clips: [clip('a', 'Loops/beat.wav', 0), clip('b', 'Loops/beat.wav', 4)] },
    { id: 't2', name: 'Pad', volume: 1, pan: 0, automation: [], clips: [clip('c', 'pad.wav', 3)] },
  ],
};
const selected = (page) => page.evaluate(() => {
  const s = window.__musica.getState();
  return s.tracks.flatMap((t) => t.clips.map((c) => ({ ...c, track: t.name })));
});

test('walk, move, trim and fade clips from the keyboard, one undo step per key burst', async ({ page, pageErrors }) => {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  await mockApi(page);
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);
  const tl = page.locator('#playlist-container');
  await expect(tl).toHaveAttribute('tabindex', '0');
  await tl.focus();
  const live = page.locator('#timeline-live');

  await page.keyboard.press('ArrowRight'); // nothing selected: the first clip
  await expect(live).toHaveText(/^Beat on Keys, at bar 1 beat 1, 2\.00 seconds/);
  await page.keyboard.press('ArrowRight');
  await expect(live).toHaveText(/^Beat on Keys, at bar 3 beat 1/);
  await page.keyboard.press('ArrowDown');
  await expect(live).toHaveText(/^Pad on Pad, at bar 2 beat 3/); // 3 s at 120 BPM

  // Alt+Right twice (one burst): one bar each (Snap = Bar), one undo step.
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowRight');
  await expect.poll(async () => (await getState(page)).tracks[1].clips[0].startTime).toBe(7);
  expect((await getHistory(page)).undoLabel).toBe('Nudge clip');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await getState(page)).tracks[1].clips[0].startTime).toBe(3);

  // Alt+Up moves it to Keys; Shift+Right loops the end on by a bar; Ctrl+Shift+Right trims the start.
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(3);
  await page.keyboard.press('Shift+ArrowRight');
  let c = (await selected(page)).find((x) => x.id === 'c');
  expect(c.duration * c.loopCount).toBeCloseTo(4, 6);
  await page.keyboard.press('Control+Shift+ArrowRight');
  c = (await selected(page)).find((x) => x.id === 'c');
  expect(c.startTime).toBeCloseTo(5, 6);

  // I twice, Alt+I once: a 50 ms fade in.
  await page.keyboard.press('i');
  await page.keyboard.press('i');
  await page.keyboard.press('Alt+i');
  c = (await selected(page)).find((x) => x.id === 'c');
  expect(c.fadeIn).toBeCloseTo(0.05, 6);
  await expect(live).toHaveText(/fade in 50 ms/);

  // Enter: playhead to the clip.
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getTransport(page)).playhead).toBeCloseTo(5, 3);

  // Outside the timeline the arrows don't touch clips.
  await page.locator('#clip-search').focus();
  const before = JSON.stringify(await selected(page));
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Alt+ArrowRight');
  expect(JSON.stringify(await selected(page))).toBe(before);
  expect(pageErrors).toEqual([]);
});
