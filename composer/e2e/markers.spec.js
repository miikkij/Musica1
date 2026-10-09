import {
  test, expect, mockApi, dragClipToTimeline, getState, getHistory, trackY, timeX,
} from './fixtures.js';

const FLAG_Y = 7; // the marker lane is the top 15 px of the ruler

async function setup(page) {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await dragClipToTimeline(page, 'pad.wav', timeX(2) + 4, trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  await dragClipToTimeline(page, 'Loops/beat.wav', timeX(4) + 4, trackY(1));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);
  return page.locator('#timeline-canvas').boundingBox();
}

async function addMarker(page, box, t, chip = null) {
  await page.mouse.click(box.x + timeX(t) + 2, box.y + 30, { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="marker-add"]');
  if (chip) await page.click(`.dialog-chip:has-text("${chip}")`);
  await page.keyboard.press('Enter');
}

const markers = async (page) => (await getState(page)).markers || [];

test('markers: add, rename, move, duplicate a section and undo it in one step', async ({ page, pageErrors }) => {
  const box = await setup(page);

  await addMarker(page, box, 0);                       // default name: the first preset
  await expect.poll(async () => (await markers(page)).map((m) => m.name)).toEqual(['Intro']);
  await addMarker(page, box, 2);                       // next preset: Verse
  await addMarker(page, box, 6, 'Outro');
  expect((await markers(page)).map((m) => [m.name, m.time])).toEqual([['Intro', 0], ['Verse', 2], ['Outro', 6]]);
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Add marker']);

  // Drag Outro from 6 s to 4 s (bar snap).
  await page.mouse.move(box.x + timeX(6) + 5, box.y + FLAG_Y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + timeX(6) + 5 - (i * (timeX(6) - timeX(4))) / 8, box.y + FLAG_Y);
  await page.mouse.up();
  expect((await markers(page)).find((m) => m.name === 'Outro').time).toBe(4);
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Move marker']);

  // Double-click renames.
  await page.mouse.dblclick(box.x + timeX(0) + 5, box.y + FLAG_Y);
  await expect(page.locator('.dialog-input')).toHaveValue('Intro');
  await page.fill('.dialog-input', 'Start');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await markers(page))[0].name).toBe('Start');

  // Duplicate the Verse section (2..4 s): the clip at 2 is copied to 4, later clips/markers shift by 2 s.
  const before = await getState(page);
  const histBefore = (await getHistory(page)).size;
  await page.mouse.click(box.x + timeX(2) + 5, box.y + FLAG_Y, { button: 'right' });
  await expect(page.locator('#ctx-marker-title')).toHaveText('Verse');
  await page.click('#context-menu .ctx-item[data-action="section-duplicate"]');
  const after = await getState(page);
  const starts = (i) => after.tracks[i].clips.map((c) => c.startTime).sort((a, b) => a - b);
  expect(starts(0)).toEqual([2, 4]);
  expect(starts(1)).toEqual([6]);
  expect(after.markers.map((m) => [m.name, m.time])).toEqual([['Start', 0], ['Verse', 2], ['Verse', 4], ['Outro', 6]]);
  const hist = await getHistory(page);
  expect(hist.size).toBe(histBefore + 1);
  expect(hist.labels.slice(-1)).toEqual(['Duplicate section "Verse"']);

  await page.keyboard.press('Control+z');
  const undone = await getState(page);
  expect(undone.markers).toEqual(before.markers);
  expect(undone.tracks.map((t) => t.clips.map((c) => c.startTime))).toEqual(before.tracks.map((t) => t.clips.map((c) => c.startTime)));
});

test('marker menu: recolor, loop section, select section clips, delete', async ({ page, pageErrors }) => {
  const box = await setup(page);
  await addMarker(page, box, 2);
  const flag = { x: box.x + timeX(2) + 5, y: box.y + FLAG_Y };

  await page.mouse.click(flag.x, flag.y, { button: 'right' });
  await page.click('#ctx-marker-colors .ctx-swatch[data-color="#4caf82"]');
  expect((await markers(page))[0].color).toBe('#4caf82');

  await page.mouse.click(flag.x, flag.y, { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="section-loop"]');
  const st = await getState(page);
  expect(st.loopRegion).toEqual({ start: 2, end: 6 }); // last section runs to the arrangement end
  expect((await page.evaluate(() => window.__musica.getTransport())).loop).toBe(true);

  await page.mouse.click(flag.x, flag.y, { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="section-select"]');
  await expect(page.locator('.toast', { hasText: 'Selected 2 clips' })).toBeVisible();

  await page.mouse.click(flag.x, flag.y, { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="marker-delete"]');
  expect(await markers(page)).toEqual([]);
});
