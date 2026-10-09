import {
  test, expect, mockApi, dragClipToTimeline, getState, getHistory, getTransport, trackY, timeX,
} from './fixtures.js';

const strip = (state) => ({
  bpm: state.bpm,
  timeSignature: state.timeSignature,
  masterVolume: state.masterVolume,
  loopRegion: state.loopRegion,
  tracks: state.tracks.map(({ automationVisible, ...t }) => t),
});

test('drop, move, undo/redo, save as v2, reload the same state', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);

  // Drop a library clip below all tracks -> new track; snap puts it on bar 2 (2 s at 120 BPM).
  await dragClipToTimeline(page, 'Loops/beat.wav', timeX(2.2), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  let state = await getState(page);
  expect(state.tracks[0].clips).toHaveLength(1);
  expect(state.tracks[0].clips[0]).toMatchObject({ filename: 'Loops/beat.wav', startTime: 2, loopCount: 1 });

  // Move mode: drag the clip right by 2 s.
  await page.keyboard.press('2');
  const canvas = page.locator('#timeline-canvas');
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + timeX(2.5), box.y + trackY(0));
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + timeX(2.5) + i * 20, box.y + trackY(0));
  await page.mouse.up();
  await expect.poll(async () => (await getState(page)).tracks[0].clips[0].startTime).toBe(4);
  expect((await getHistory(page)).labels.slice(-2)).toEqual(['Add clip', 'Move clip']);

  // Undo / redo
  await page.keyboard.press('Control+z');
  expect((await getState(page)).tracks[0].clips[0].startTime).toBe(2);
  await expect(page.locator('#btn-redo')).toHaveAttribute('title', /Redo Move clip/);
  await page.keyboard.press('Control+Shift+z');
  expect((await getState(page)).tracks[0].clips[0].startTime).toBe(4);

  // Save -> request body is project v2 with tracks and clips
  await page.click('#btn-save');
  await page.fill('.dialog-input', 'e2e-song');
  await page.keyboard.press('Enter');
  await expect.poll(() => api.puts.length).toBe(1);
  const body = api.puts[0].body;
  expect(body.version).toBe(2);
  expect(body.timeSignature).toEqual([4, 4]);
  expect(body.tracks).toHaveLength(1);
  expect(body.tracks[0]).toMatchObject({ volume: 1, pan: 0, mute: false, solo: false, automation: [] });
  expect(body.tracks[0].clips[0]).toMatchObject({
    filename: 'Loops/beat.wav', startTime: 4, offset: 0, loopCount: 1, meta: {},
  });
  expect(body.tracks[0].clips[0].duration).toBeCloseTo(2, 2);
  expect(typeof body.tracks[0].id).toBe('string');
  const saved = await getState(page);

  // Change the document, then load the saved project back: identical state.
  await page.keyboard.press('Delete');
  await page.click('#btn-new');
  await page.click('.dialog-list-item:has-text("Yes")');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(0);
  await page.click('#btn-load');
  await page.click('.dialog-list-item:has-text("e2e-song")');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  expect(strip(await getState(page))).toEqual(strip(saved));
  // Loading starts a fresh history.
  expect((await getHistory(page)).undoLabel).toBeNull();
});

test('mixer changes during playback apply without errors', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await dragClipToTimeline(page, 'pad.wav', timeX(0.1), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);

  const box = await page.locator('#timeline-canvas').boundingBox();
  await page.click('#btn-play');
  await expect.poll(async () => (await getTransport(page)).playing).toBe(true);

  // Mute (M), pan knob drag (up = right), master slider, unmute, all while playing.
  const top = box.y + trackY(0) - 45;
  await page.mouse.click(box.x + 20, top + 37);
  await page.mouse.move(box.x + 116, top + 37);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(box.x + 116, top + 37 - i * 10);
  await page.mouse.up();
  await page.locator('#input-master-vol').evaluate((el) => {
    el.value = '0.5';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.mouse.click(box.x + 20, top + 37);

  const state = await getState(page);
  expect(state.tracks[0].mute).toBe(false);
  expect(state.tracks[0].pan).toBeGreaterThan(0.3);
  expect(state.masterVolume).toBe(0.5);
  expect((await getTransport(page)).playing).toBe(true);

  // Playback stops by itself at the end of the 2 s clip.
  await expect.poll(async () => (await getTransport(page)).playing, { timeout: 5000 }).toBe(false);
});

test('missing clips stay as placeholders through a reload', async ({ page, pageErrors }) => {
  const project = {
    version: 2, name: 'missing', bpm: 120, timeSignature: [4, 4], masterVolume: 1, loopRegion: null,
    generationOpts: {},
    tracks: [{
      id: 't1', name: 'Gone', color: '#e94560', volume: 1, pan: 0, mute: false, solo: false, automation: [],
      clips: [
        { id: 'c1', filename: 'Loops/deleted.wav', startTime: 0, offset: 0, duration: 4, loopCount: 2, meta: { bpm: 120 } },
        { id: 'c2', filename: 'pad.wav', startTime: 8, offset: 0, duration: 2, loopCount: 1, meta: {} },
      ],
    }],
  };
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  await mockApi(page);
  await page.goto('/');

  await expect(page.locator('.toast', { hasText: 'missing audio' })).toBeVisible();
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(2);

  // Wait for an autosave, then reload: the missing clip must still be there.
  await page.waitForTimeout(3500);
  await page.reload();
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(2);
  const clip = (await getState(page)).tracks[0].clips.find((c) => c.id === 'c1');
  expect(clip).toMatchObject({ filename: 'Loops/deleted.wav', duration: 4, loopCount: 2, meta: { bpm: 120 } });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('composer_autosave')));
  expect(stored.tracks[0].clips.map((c) => c.id)).toEqual(['c1', 'c2']);
});
