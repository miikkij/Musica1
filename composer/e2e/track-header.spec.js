import {
  test, expect, mockApi, dragClipToTimeline, getState, getHistory, trackY, timeX, LAYOUT,
} from './fixtures.js';

// Header geometry (model/trackheader.js headerLayout, relative to the track top).
const H = { mute: [20, 37], solo: [48, 37], auto: [82, 37], pan: [116, 37], volume: [8, 60, 96], swatch: [14, 13] };

async function setup(page) {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await dragClipToTimeline(page, 'pad.wav', timeX(0.1), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  const box = await page.locator('#timeline-canvas').boundingBox();
  return { box, top: box.y + LAYOUT.ruler };
}

test('track height: drag the header bottom edge, saved in the project, double-click resets', async ({ page, pageErrors }) => {
  const { box, top } = await setup(page);
  const edgeY = top + 90 - 2;
  await page.mouse.move(box.x + 80, edgeY);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + 80, edgeY + i * 10);
  await page.mouse.up();
  let st = await getState(page);
  expect(st.tracks[0].height).toBe(150);
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Track height']);

  // Saved as part of the project JSON.
  const api = await page.evaluate(() => window.__musica.getState());
  expect(api.tracks[0].height).toBe(150);

  // Dragging far beyond the limits clamps.
  await page.mouse.move(box.x + 80, top + 150 - 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, top + 150 - 2 + 600, { steps: 6 });
  await page.mouse.up();
  expect((await getState(page)).tracks[0].height).toBe(240);

  await page.mouse.dblclick(box.x + 80, top + 240 - 2);
  st = await getState(page);
  expect('height' in st.tracks[0]).toBe(false);
  await page.keyboard.press('Control+z');
  expect((await getState(page)).tracks[0].height).toBe(240);
});

test('pan knob drags vertically and double-click centres; volume readout is in dB', async ({ page, pageErrors }) => {
  const { box, top } = await setup(page);
  const [px, py] = H.pan;
  await page.mouse.move(box.x + px, top + py);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + px, top + py - i * 5);
  await page.mouse.up();
  expect((await getState(page)).tracks[0].pan).toBeCloseTo(0.3, 2);
  await expect(page.locator('#timeline-canvas')).toHaveAttribute('title', /Pan/);

  await page.mouse.move(box.x + px, top + py);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + px, top + py + i * 10);
  await page.mouse.up();
  expect((await getState(page)).tracks[0].pan).toBeCloseTo(-0.3, 2);

  await page.mouse.dblclick(box.x + px, top + py);
  expect((await getState(page)).tracks[0].pan).toBe(0);

  // Volume: click at half the bar = 0.5 gain (-6 dB); the stored model stays 0..1.
  const [vx, vy, vw] = H.volume;
  await page.mouse.click(box.x + vx + vw / 2, top + vy);
  expect((await getState(page)).tracks[0].volume).toBeCloseTo(0.5, 2);
  await expect.poll(() => page.evaluate(() => window.__musica.getHeaderReadouts?.()[0])).toEqual({ pan: 'C', volume: '-6.0 dB' });
  await page.mouse.dblclick(box.x + vx + vw / 2, top + vy);
  expect((await getState(page)).tracks[0].volume).toBe(1);

  // Mute / solo toggles with clear hit targets.
  await page.mouse.click(box.x + H.mute[0], top + H.mute[1]);
  await page.mouse.click(box.x + H.solo[0], top + H.solo[1]);
  const t = (await getState(page)).tracks[0];
  expect([t.mute, t.solo]).toEqual([true, true]);
});

test('the colour strip opens a palette that recolours the track', async ({ page, pageErrors }) => {
  const { box, top } = await setup(page);
  await page.mouse.click(box.x + H.swatch[0], top + H.swatch[1]);
  const pop = page.locator('.color-popover');
  await expect(pop).toBeVisible();
  await pop.locator('.color-swatch[data-color="#94d82d"]').click();
  await expect(pop).toHaveCount(0);
  expect((await getState(page)).tracks[0].color).toBe('#94d82d');
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Track colour']);
  // Escape closes without a change.
  await page.mouse.click(box.x + H.swatch[0], top + H.swatch[1]);
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
});

test('meters run while playing (track and master, loudness readout) and idle when stopped', async ({ page, pageErrors }) => {
  await setup(page);
  await page.click('#btn-play');
  await expect.poll(async () => (await page.evaluate(() => window.__musica.getMeters())).active).toBe(true);
  await expect.poll(async () => {
    const m = await page.evaluate(() => window.__musica.getMeters());
    return Math.max(...m.masterDb) > -40 && Object.values(m.tracks).some((db) => db > -40);
  }, { timeout: 4000 }).toBe(true);
  await expect.poll(() => page.locator('#master-lufs').textContent(), { timeout: 4000 }).toMatch(/≈ −\d+ LUFS/);
  await page.click('#btn-stop');
  await expect.poll(async () => (await page.evaluate(() => window.__musica.getMeters())).active).toBe(false);
  await expect(page.locator('#master-lufs')).toHaveText('— LUFS');

  // A deleted track's meter is dropped (undo removes the track the drop created).
  expect(Object.keys((await page.evaluate(() => window.__musica.getMeters())).tracks)).toHaveLength(1);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(0);
  await expect.poll(async () => Object.keys((await page.evaluate(() => window.__musica.getMeters())).tracks)).toEqual([]);
});

test('separate pan/volume gestures are separate undo steps; double-click reset is its own', async ({ page, pageErrors }) => {
  const { box, top } = await setup(page);
  const size = async () => (await getHistory(page)).size;
  const [px, py] = H.pan;
  const panDrag = async (dy) => {
    await page.mouse.move(box.x + px, top + py);
    await page.mouse.down();
    for (let i = 1; i <= 4; i++) await page.mouse.move(box.x + px, top + py + (i * dy) / 4);
    await page.mouse.up();
  };
  const before = await size();
  await panDrag(-20);
  const firstPan = (await getState(page)).tracks[0].pan;
  await panDrag(-20); // right away: still a second gesture
  expect(await size()).toBe(before + 2);
  await page.keyboard.press('Control+z');
  expect((await getState(page)).tracks[0].pan).toBeCloseTo(firstPan, 6);

  // Volume click, then a double-click reset right after: undo goes back to the click's value.
  const [vx, vy, vw] = H.volume;
  await page.mouse.click(box.x + vx + vw / 2, top + vy);
  await page.mouse.dblclick(box.x + vx + vw / 2, top + vy);
  expect((await getState(page)).tracks[0].volume).toBe(1);
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Reset track volume']);
  await page.keyboard.press('Control+z');
  expect((await getState(page)).tracks[0].volume).toBeCloseTo(0.5, 2);
});

test('master slider: two drags are two steps, an arrow-key burst is one', async ({ page, pageErrors }) => {
  await setup(page);
  const size = async () => (await getHistory(page)).size;
  const slider = page.locator('#input-master-vol');
  const sb = await slider.boundingBox();
  const drag = async (fromF, toF) => {
    await page.mouse.move(sb.x + sb.width * fromF, sb.y + sb.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 4; i++) await page.mouse.move(sb.x + sb.width * (fromF + ((toF - fromF) * i) / 4), sb.y + sb.height / 2);
    await page.mouse.up();
  };
  const before = await size();
  await drag(0.95, 0.7);
  await drag(0.7, 0.4);
  expect(await size()).toBe(before + 2);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  expect(await size()).toBe(before + 3);
});
