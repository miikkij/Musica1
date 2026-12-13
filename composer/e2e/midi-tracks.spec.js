/**
 * MIDI tracks: a clip's MIDI becomes a MIDI clip on a new track (rendered by the backend);
 * the piano roll edits its notes and re-renders in one undo step.
 */
import { readFileSync } from 'node:fs';
import { test, expect, mockApi, getState, getHistory, trackY, timeX, openSubmenu } from './fixtures.js';

const MID = readFileSync(new URL('../test/fixtures/flash-score-waltz.mid', import.meta.url));
const project = {
  version: 2, name: 'midi', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
  tracks: [{ id: 't1', name: 'Keys', volume: 1, pan: 0, automation: [],
    clips: [{ id: 'c1', filename: 'Loops/beat.wav', startTime: 0, offset: 0, duration: 2, loopCount: 2, meta: { midi: 'Loops/beat.mid' } }] }],
};

test('Play MIDI with an Instrument makes a MIDI track; Edit Notes re-renders in one step', async ({ page, pageErrors }) => {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  const api = await mockApi(page);
  await page.route('**/api/clips/Loops/beat.mid', (route) => route.fulfill({ body: MID, contentType: 'audio/midi' }));
  const renders = [];
  await page.route('**/api/midi/render', (route) => {
    const body = JSON.parse(route.request().postData());
    renders.push(body);
    const filename = `MIDI/${body.instrument}-${renders.length}.wav`;
    api.clips.push(filename);
    return route.fulfill({ json: { filename, duration: body.length, cached: false } });
  });
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  const box = await page.locator('#timeline-canvas').boundingBox();

  await page.mouse.click(box.x + timeX(1), box.y + trackY(0), { button: 'right' });
  await openSubmenu(page, 'midi');
  await page.click('#context-menu .ctx-item[data-action="midi-play"]');
  await page.click('.dialog-list-item:text-is("Electric piano")');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);
  expect(renders[0]).toMatchObject({ instrument: 'epiano', length: 4 });
  expect(renders[0].notes.length).toBeGreaterThan(0);
  expect(renders[0].notes.every((n) => n.start < 4)).toBe(true);
  let t = (await getState(page)).tracks[1];
  expect(t.name).toBe('Keys (Electric piano)');
  expect(t.clips[0]).toMatchObject({ filename: 'MIDI/epiano-1.wav', startTime: 0 });
  expect(t.clips[0].synth.instrument).toBe('epiano');
  const before = t.clips[0].synth.notes.length;

  // Edit notes: add one on an empty spot (top row, late in the clip), OK re-renders.
  await page.mouse.click(box.x + timeX(1), box.y + trackY(1), { button: 'right' });
  await openSubmenu(page, 'midi');
  await page.click('#context-menu .ctx-item[data-action="midi-edit"]');
  const roll = page.locator('.piano-roll-canvas');
  await expect(roll).toBeVisible();
  const rb = await roll.boundingBox();
  await page.mouse.click(rb.x + rb.width - 30, rb.y + 22);
  await page.selectOption('#piano-roll-instrument', 'organ');
  await page.click('.piano-roll .dialog-ok');
  await expect.poll(async () => (await getState(page)).tracks[1].clips[0].synth.notes.length).toBe(before + 1);
  t = (await getState(page)).tracks[1];
  expect(t.clips[0].synth.instrument).toBe('organ');
  expect(t.clips[0].filename).toBe('MIDI/organ-2.wav');
  expect((await getHistory(page)).undoLabel).toBe('Edit notes');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await getState(page)).tracks[1].clips[0].synth.notes.length).toBe(before);
  expect((await getState(page)).tracks[1].clips[0].filename).toBe('MIDI/epiano-1.wav');
  expect(pageErrors).toEqual([]);
});
