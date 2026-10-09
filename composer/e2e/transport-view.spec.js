import {
  test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX,
} from './fixtures.js';

async function setup(page) {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await dragClipToTimeline(page, 'pad.wav', timeX(2) + 4, trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  return page.locator('#timeline-canvas').boundingBox();
}

test('position readout follows seeks; click swaps bars and time', async ({ page, pageErrors }) => {
  const box = await setup(page);
  await expect(page.locator('#lcd-primary')).toHaveText('1.1.000');
  await page.mouse.click(box.x + timeX(2.75), box.y + 30); // ruler click seeks
  await expect(page.locator('#lcd-primary')).toHaveText('2.2.480');
  await expect(page.locator('#lcd-secondary')).toHaveText('00:02.750');
  await page.click('#position-lcd');
  await expect(page.locator('#lcd-primary')).toHaveText('00:02.750');
  await expect(page.locator('#lcd-secondary')).toHaveText('2.2.480');
  // The choice is a view preference.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('composer_view') || '{}').lcd), { timeout: 5000 }).toBe('time');
});

test('F zooms to fit the arrangement; Follow is a toggle', async ({ page, pageErrors }) => {
  await setup(page);
  const zoom = () => page.evaluate(() => JSON.parse(localStorage.getItem('composer_view') || '{}').pixelsPerSecond);
  await page.keyboard.press('f');
  await page.click('#btn-follow'); // also saves the view prefs
  await expect.poll(zoom, { timeout: 5000 }).toBeGreaterThan(200); // 4 s of content in ~1000 px
  await expect(page.locator('#btn-follow')).toHaveAttribute('aria-pressed', 'true');
  await page.click('#btn-zoom-fit');
  await page.click('#btn-follow');
  await expect(page.locator('#btn-follow')).toHaveAttribute('aria-pressed', 'false');
});
