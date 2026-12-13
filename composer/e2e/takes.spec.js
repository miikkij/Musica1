import { test, expect, mockApi } from './fixtures.js';

async function setup(page, { usedBy = [], inUse = false } = {}) {
  const api = await mockApi(page);
  const calls = { favorite: [], deleted: [], restored: [] };
  await page.route('**/api/clips/favorite', (route) => {
    const body = JSON.parse(route.request().postData());
    calls.favorite.push(body);
    return route.fulfill({ json: body });
  });
  await page.route('**/api/clips/restore', (route) => {
    const { trash } = JSON.parse(route.request().postData());
    calls.restored.push(trash);
    api.clips.push('pad.wav');
    return route.fulfill({ json: { filename: 'pad.wav', restored: ['pad.wav'] } });
  });
  await page.route('**/api/clips/pad.wav*', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    const force = new URL(route.request().url()).searchParams.get('force') === 'true';
    if (inUse) {
      return route.fulfill({ status: 409, json: { detail: 'pad.wav is in use right now (playing or being analysed): try again in a moment' } });
    }
    if (usedBy.length && !force) {
      return route.fulfill({ status: 409, json: { detail: { message: `Used by ${usedBy.length} saved project(s)`, projects: usedBy } } });
    }
    calls.deleted.push({ force });
    api.clips = api.clips.filter((c) => c !== 'pad.wav');
    return route.fulfill({ json: { filename: 'pad.wav', trash: '20261212-120000/pad.wav', moved: ['pad.wav'] } });
  });
  await page.goto('/');
  await expect(page.locator('#clip-list li.clip-row')).toHaveCount(2);
  return { api, calls };
}

test('star takes with F or the star button; the Favorites chip shows only them', async ({ page, pageErrors }) => {
  const { calls } = await setup(page);
  const pad = page.locator('#clip-list li[data-filename="pad.wav"]');
  await pad.focus();
  await page.keyboard.press('f');
  await expect(pad).toHaveClass(/starred/);
  await expect(pad.locator('.clip-star')).toHaveAttribute('aria-pressed', 'true');
  expect(calls.favorite).toEqual([{ filename: 'pad.wav', favorite: true }]);

  await page.click('.lib-chip[data-chip="favorites"]');
  await expect(page.locator('#clip-list li.clip-row')).toHaveCount(1);
  await expect(page.locator('#clip-count')).toHaveText('1 / 2');

  await page.locator('#clip-list li[data-filename="pad.wav"] .clip-star').click();
  await expect.poll(() => calls.favorite.length).toBe(2);
  expect(calls.favorite[1]).toEqual({ filename: 'pad.wav', favorite: false });
  await expect(page.locator('#clip-list li.clip-row')).toHaveCount(0); // filter still on: nothing starred
});

test('Delete on a focused row asks, moves the take to the trash, and Undo restores it', async ({ page, pageErrors }) => {
  const { calls } = await setup(page);
  const pad = page.locator('#clip-list li[data-filename="pad.wav"]');
  await pad.focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('.dialog-title', { hasText: 'Delete take?' })).toBeVisible();
  await page.keyboard.press('Escape'); // focus goes back to the row, still from the keyboard
  expect(calls.deleted).toHaveLength(0);
  await expect(pad).toBeFocused();
  await page.keyboard.press('Delete');
  await page.click('.dialog-box .dialog-ok');
  await expect(page.locator('#clip-list li[data-filename="pad.wav"]')).toHaveCount(0);
  expect(calls.deleted).toEqual([{ force: false }]);
  await expect(page.locator('#clip-list li[data-filename="Loops/beat.wav"]')).toBeFocused(); // keyboard carries on

  await page.click('.toast .toast-action:has-text("Undo")');
  await expect.poll(() => calls.restored).toEqual(['20261212-120000/pad.wav']);
  await expect(page.locator('#clip-list li[data-filename="pad.wav"]')).toHaveCount(1);
});

test('a take used by saved projects needs a second confirmation', async ({ page, pageErrors }) => {
  const { calls } = await setup(page, { usedBy: ['song', 'demo'] });
  await page.locator('#clip-list li[data-filename="pad.wav"]').hover();
  await page.click('#clip-list li[data-filename="pad.wav"] .clip-delete');
  await page.click('.dialog-box .dialog-ok');
  await expect(page.locator('.dialog-title', { hasText: 'Used by saved projects' })).toBeVisible();
  await expect(page.locator('.dialog-body')).toContainText('song, demo');
  await page.click('.dialog-box .dialog-ok:has-text("Delete anyway")');
  await expect.poll(() => calls.deleted).toEqual([{ force: true }]);
});

test('a row focused by a mouse drag leaves F and Delete to the timeline', async ({ page, pageErrors }) => {
  const { calls } = await setup(page);
  const pad = page.locator('#clip-list li[data-filename="pad.wav"]');
  await pad.click(); // mouse focus, as after dragging a clip out of the library
  await expect(pad).toBeFocused();
  await page.keyboard.press('f');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(200);
  expect(calls.favorite).toHaveLength(0);
  await expect(page.locator('.dialog-overlay')).toHaveCount(0);
  // Arrow keys make it a keyboard focus again.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowDown');
  await expect(pad).toBeFocused();
  await page.keyboard.press('f');
  await expect.poll(() => calls.favorite.length).toBe(1);
});

test('a take that is in use right now says so (no "saved projects" question)', async ({ page, pageErrors }) => {
  const { calls } = await setup(page, { inUse: true });
  await page.locator('#clip-list li[data-filename="pad.wav"]').hover();
  await page.click('#clip-list li[data-filename="pad.wav"] .clip-delete');
  await page.click('.dialog-box .dialog-ok');
  await expect(page.locator('.toast', { hasText: 'in use right now' })).toBeVisible();
  await expect(page.locator('.dialog-title', { hasText: 'Used by saved projects' })).toHaveCount(0);
  expect(calls.deleted).toHaveLength(0);
  await expect(page.locator('#clip-list li[data-filename="pad.wav"]')).toHaveCount(1);
});
