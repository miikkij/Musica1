import {
  test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX,
} from './fixtures.js';

test('dirty indicator: edits, save, undo back to the saved state, New/Load warnings, rename', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  const dirty = page.locator('#project-dirty');
  await expect(page.locator('#project-name')).toHaveText('Untitled');
  await expect(dirty).toBeHidden();

  await dragClipToTimeline(page, 'pad.wav', timeX(2) + 4, trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  await expect(dirty).toBeVisible();
  await expect.poll(() => page.title()).toMatch(/^• Untitled/);

  // Ctrl+S on an Untitled project asks for a name, then clears the dirty state.
  await page.keyboard.press('Control+s');
  await page.fill('.dialog-input', 'my-song');
  await page.keyboard.press('Enter');
  await expect.poll(() => api.puts.length).toBe(1);
  await expect(dirty).toBeHidden();
  await expect(page.locator('#project-name')).toHaveText('my-song');
  await expect(page.locator('#project-saved')).toHaveText(/^Saved \d\d:\d\d$/);

  // Undo makes it dirty; redo back to the saved state is clean again.
  await page.keyboard.press('Control+z');
  await expect(dirty).toBeVisible();
  await page.keyboard.press('Control+Shift+z');
  await expect(dirty).toBeHidden();

  // New while dirty warns with a dialog; Cancel keeps everything.
  await page.keyboard.press('Control+z');
  await page.click('#btn-new');
  await expect(page.locator('.dialog-title', { hasText: 'Unsaved changes' })).toBeVisible();
  await page.click('.dialog-box button:has-text("Cancel")');
  expect(await page.evaluate(() => window.__musica.isDirty())).toBe(true);

  // Load while dirty warns too (Escape cancels).
  await page.click('#btn-load');
  await expect(page.locator('.dialog-title', { hasText: 'Unsaved changes' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.dialog-overlay')).toHaveCount(0);

  // Saving a named project doesn't ask again.
  await page.keyboard.press('Control+s');
  await expect.poll(() => api.puts.length).toBe(2);
  expect(api.puts[1].name).toBe('my-song');
  await expect(dirty).toBeHidden();

  // Renaming is a change too.
  await page.click('#project-name');
  await page.fill('.dialog-input', 'renamed song');
  await page.keyboard.press('Enter');
  await expect(page.locator('#project-name')).toHaveText('renamed song');
  await expect(dirty).toBeVisible();

  // New with Discard: a clean, empty project.
  await page.click('#btn-new');
  await page.click('.dialog-box button:has-text("Discard and start new")');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(0);
  await expect(dirty).toBeHidden();
  await expect(page.locator('#project-name')).toHaveText('Untitled');
});
