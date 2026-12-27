/**
 * Take lanes and comping: clips move to take lanes under their track (never played), and a
 * take is comped onto the main lane over the loop region with crossfades.
 */
import { test, expect, mockApi, getState, getHistory, trackY, timeX, LAYOUT } from './fixtures.js';

// The mocked files are 2 s long: the long main clip loops six times.
const clip = (id, filename, startTime, loopCount = 1) => ({ id, filename, startTime, offset: 0, duration: 2, loopCount, meta: {} });
const project = {
  version: 2, name: 'takes', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
  loopRegion: { start: 7, end: 8 },
  // "alt" is listed first, so a click inside it picks it rather than the long main clip.
  tracks: [{ id: 't1', name: 'Vox', volume: 1, pan: 0, automation: [],
    clips: [clip('alt', 'pad.wav', 6), clip('main', 'Loops/beat.wav', 0, 6)] }],
};
// The take lane sits right under the track's clip row (no automation lane).
const takeLaneY = (lane) => LAYOUT.ruler + LAYOUT.track + 3 + lane * 44 + 22;

test('move a clip to a take lane, comp it over the loop region, undo', async ({ page, pageErrors }) => {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  await mockApi(page, { clips: ['Loops/beat.wav', 'pad.wav'] });
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(2);
  const box = await page.locator('#timeline-canvas').boundingBox();

  // Right-click the "alt" clip and move it to a take lane.
  await page.mouse.click(box.x + timeX(8), box.y + trackY(0), { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="take-lane"]');
  await expect.poll(async () => (await getState(page)).tracks[0]?.takes?.length || 0).toBe(1);
  let t = (await getState(page)).tracks[0];
  expect(t.clips).toHaveLength(1);
  expect(t.takes[0].name).toBe('Take 1');
  expect(t.takesVisible).toBe(true);
  const takeFile = t.takes[0].clips[0].filename;
  const mainFile = t.clips[0].filename;

  // Right-click the take, comp it over the loop region (7..8 s).
  await page.mouse.click(box.x + timeX(7.5), box.y + takeLaneY(0), { button: 'right' });
  await expect(page.locator('#context-menu .ctx-item[data-action="take-use-region"]')).not.toHaveClass(/disabled/);
  await page.click('#context-menu .ctx-item[data-action="take-use-region"]');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(3);
  t = (await getState(page)).tracks[0];
  const lane = t.clips.slice().sort((a, b) => a.startTime - b.startTime);
  expect(lane.map((c) => c.filename)).toEqual([mainFile, takeFile, mainFile]);
  const end = (c) => c.startTime + c.duration * c.loopCount;
  expect(lane[1].startTime).toBeCloseTo(6.99, 3); // half a 20 ms crossfade before the range
  expect(end(lane[1])).toBeCloseTo(8, 3);          // the take ends there
  expect(lane[1].offset).toBeCloseTo(0.99, 3);     // the take's audio from where the piece starts in it
  expect(end(lane[0])).toBeCloseTo(7.01, 3);       // the main lane overlaps the piece: crossfade
  expect(lane[2].startTime).toBeCloseTo(7.99, 3);
  expect((await getHistory(page)).undoLabel).toBe('Comp Take 1');

  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(1);

  // Double-click the take: same comp (loop region overlaps).
  await page.mouse.dblclick(box.x + timeX(7.5), box.y + takeLaneY(0));
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(3);

  // The track menu hides the lanes (view state, no undo step).
  await page.mouse.click(box.x + 60, box.y + trackY(0) - 30, { button: 'right' });
  await expect(page.locator('#context-menu .ctx-item[data-action="track-takes"]')).toHaveText('Hide Take Lanes (1)');
  await page.click('#context-menu .ctx-item[data-action="track-takes"]');
  await expect.poll(async () => !!(await getState(page)).tracks[0]?.takesVisible).toBe(false);
  expect((await getHistory(page)).undoLabel).toBe('Comp Take 1');
  expect(pageErrors).toEqual([]);
});
