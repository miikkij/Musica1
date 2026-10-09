import {
  test, expect, mockApi, dragClipToTimeline, getState, getHistory, trackY, timeX,
} from './fixtures.js';

/** Load the app with `files` dropped one per track at `starts` (seconds, bar-snapped). */
async function setup(page, placements = [{ file: 'pad.wav', at: 2 }]) {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  for (let i = 0; i < placements.length; i++) {
    const { file, at, track = i } = placements[i];
    await dragClipToTimeline(page, file, timeX(at) + 4, trackY(track));
    await expect.poll(async () => (await getState(page)).tracks.reduce((n, t) => n + t.clips.length, 0)).toBe(i + 1);
  }
  return page.locator('#timeline-canvas').boundingBox();
}

/** Drag on the canvas in small steps (canvas-relative coordinates). */
async function drag(page, box, from, to, { steps = 8, modifiers = [] } = {}) {
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.move(box.x + from.x, box.y + from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(box.x + from.x + ((to.x - from.x) * i) / steps, box.y + from.y + ((to.y - from.y) * i) / steps);
  }
  await page.mouse.up();
  for (const m of modifiers) await page.keyboard.up(m);
}

const clips = async (page) => (await getState(page)).tracks.flatMap((t) => t.clips);

test('left-edge trim moves start and offset together, one undo step', async ({ page, pageErrors }) => {
  const box = await setup(page);
  await page.selectOption('#select-snap', '1/4');
  await page.keyboard.press('2');
  // Grab 2 px inside the left edge (clip starts at 2 s) and drag to 2.5 s.
  await drag(page, box, { x: timeX(2) + 2, y: trackY(0) }, { x: timeX(2.5) + 2, y: trackY(0) });
  let [c] = await clips(page);
  expect(c.startTime).toBeCloseTo(2.5, 6);
  expect(c.offset).toBeCloseTo(0.5, 6);
  expect(c.duration).toBeCloseTo(1.5, 2);
  expect(c.startTime + c.duration * c.loopCount).toBeCloseTo(4, 2); // the end stays
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Trim clip start']);

  await page.keyboard.press('Control+z');
  [c] = await clips(page);
  expect(c.startTime).toBe(2);
  expect(c.offset).toBe(0);
});

test('S splits the selected clip at the playhead, one undo step; Split Here from the menu', async ({ page, pageErrors }) => {
  const box = await setup(page);
  // Cursor mode: clicking the clip at 3 s selects it and puts the playhead there.
  await page.mouse.click(box.x + timeX(3), box.y + trackY(0));
  await page.keyboard.press('s');
  let cs = (await clips(page)).sort((a, b) => a.startTime - b.startTime);
  expect(cs).toHaveLength(2);
  expect(cs[0]).toMatchObject({ startTime: 2, offset: 0, loopCount: 1 });
  expect(cs[0].duration).toBeCloseTo(1, 6);
  expect(cs[1].startTime).toBeCloseTo(3, 6);
  expect(cs[1].offset).toBeCloseTo(1, 6);
  expect(cs[1].startTime + cs[1].duration * cs[1].loopCount).toBeCloseTo(4, 2);
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Split clip']);

  await page.keyboard.press('Control+z');
  expect(await clips(page)).toHaveLength(1);

  // Context menu: Split Here at the (snapped) right-click position.
  await page.selectOption('#select-snap', '1/4');
  await page.mouse.click(box.x + timeX(3.6), box.y + trackY(0), { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="split"]');
  cs = (await clips(page)).sort((a, b) => a.startTime - b.startTime);
  expect(cs).toHaveLength(2);
  expect(cs[1].startTime).toBeCloseTo(3.5, 6);
});

test('dragging the fade-in handle stores fadeIn in the project; double-click removes it', async ({ page, pageErrors }) => {
  const box = await setup(page);
  await page.keyboard.press('2');
  const top = trackY(0) - 45 + 2; // clip top edge
  // Fade-in handle sits at the clip's top-left corner (fade 0).
  await drag(page, box, { x: timeX(2) + 1, y: top + 3 }, { x: timeX(2.5) + 1, y: top + 3 });
  let [c] = (await getState(page)).tracks[0].clips;
  expect(c.fadeIn).toBeGreaterThan(0.45);
  expect(c.fadeIn).toBeLessThan(0.55);
  expect('fadeOut' in c).toBe(false);
  expect(c.startTime).toBe(2); // the clip itself didn't move
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Fade in']);

  // Fade-out handle at the top-right corner.
  await drag(page, box, { x: timeX(4) - 1, y: top + 3 }, { x: timeX(3.75) - 1, y: top + 3 });
  [c] = (await getState(page)).tracks[0].clips;
  expect(c.fadeOut).toBeCloseTo(0.25, 1);

  // Double-click the fade-in handle (now at 2.5 s) removes the fade.
  await page.mouse.dblclick(box.x + timeX(2) + c.fadeIn * 80, box.y + top + 3);
  [c] = (await getState(page)).tracks[0].clips;
  expect('fadeIn' in c).toBe(false);
  expect(c.fadeOut).toBeGreaterThan(0);
});
