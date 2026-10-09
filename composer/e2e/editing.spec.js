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
