import { test, expect, mockApi, getTransport } from './fixtures.js';

test('command palette: Ctrl+K, fuzzy search, shortcut hints, arrows + Enter run an action, Escape closes', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);

  await page.keyboard.press('Control+k');
  const palette = page.locator('.palette');
  await expect(palette).toBeVisible();
  await expect(page.locator('.palette-input')).toBeFocused();
  // Every action is listed with its shortcut from the registry.
  await expect(palette.locator('.palette-item[data-action="export"]')).toBeVisible();
  await expect(palette.locator('.palette-item[data-action="redo"] .palette-kbd')).toHaveText('Ctrl+Shift+Z / Ctrl+Y');
  await expect(palette.locator('.palette-item[data-action="undo"]')).toHaveClass(/disabled/); // nothing to undo

  await page.keyboard.type('metro');
  const first = palette.locator('.palette-item').first();
  await expect(first).toHaveAttribute('data-action', 'metronome');
  await expect(first.locator('mark')).toHaveText(['Metro']);
  await expect(first.locator('.palette-kbd')).toHaveText('M');
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect.poll(async () => (await getTransport(page)).metronome).toBe(true);

  // Arrow keys move the selection.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('mode');
  const selected = palette.locator('.palette-item[aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  expect(await palette.locator('.palette-item').first().getAttribute('aria-selected')).toBe('true');
  for (let i = 0; i < 4 && (await selected.getAttribute('data-action')) !== 'mode-move'; i++) await page.keyboard.press('ArrowDown');
  await expect(selected).toHaveAttribute('data-action', 'mode-move');
  await page.keyboard.press('ArrowUp');
  await expect(selected).not.toHaveAttribute('data-action', 'mode-move');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('#btn-mode-move')).toHaveClass(/active/);

  // Escape closes without running anything; focus returns.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('zzzz');
  await expect(page.locator('.palette-empty')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);

  // The context menu and toolbar take their hints from the same registry.
  await expect(page.locator('#btn-zoom-fit')).toHaveAttribute('title', 'Zoom to fit (F)');
});

test('palette: Enter on an action that opens a dialog keeps the dialog open', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('keyboard shortcuts');
  await expect(page.locator('.palette-item').first()).toHaveAttribute('data-action', 'help');
  await page.keyboard.press('Enter');
  await expect(page.locator('.palette')).toHaveCount(0);
  const dialog = page.locator('.dialog-box');
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(200);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Help');
});

test('cleanup from the palette: empty the trash after a question; stems move to the trash', async ({ page, pageErrors }) => {
  await mockApi(page);
  const posts = [];
  await page.route('**/api/cleanup/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    posts.push([path, JSON.parse(route.request().postData() || '{}')]);
    if (path.endsWith('/report')) {
      return route.fulfill({ json: { trash: { entries: 2, files: 3, bytes: 5 * 1024 * 1024, oldest: '20261201-000000' },
        derived: { count: 2, bytes: 3 * 1024 * 1024, files: [{ filename: 'Stems/x/4stem/drums.wav', bytes: 2e6 }] } } });
    }
    if (path.endsWith('/trash/empty')) return route.fulfill({ json: { removed: 2, bytes: 5 * 1024 * 1024, failed: 0 } });
    return route.fulfill({ json: { moved: ['Stems/x/4stem/drums.wav', 'Stems/x/4stem/bass.wav'], bytes: 3 * 1024 * 1024, skipped: [] } });
  });
  await page.goto('/');

  await page.keyboard.press('Control+k');
  await page.fill('.palette-input', 'empty the trash');
  await page.keyboard.press('Enter');
  await expect(page.locator('.dialog-box')).toContainText('3 file(s) (5.0 MB)');
  await page.click('.dialog-box .dialog-ok');
  await expect(page.locator('.toast', { hasText: 'Trash emptied: 5.0 MB freed' })).toBeVisible();

  await page.keyboard.press('Control+k');
  await page.fill('.palette-input', 'clean up unused stretched');
  await page.keyboard.press('Enter');
  await expect(page.locator('.dialog-box')).toContainText('2 stretched clip(s) or stem(s) (3.0 MB)');
  await page.click('.dialog-box .dialog-ok');
  await expect(page.locator('.toast', { hasText: 'Moved 2 file(s) (3.0 MB) to the trash' })).toBeVisible();
  expect(posts.map(([p]) => p)).toEqual(['/api/cleanup/report', '/api/cleanup/trash/empty', '/api/cleanup/report', '/api/cleanup/derived']);
  expect(posts[3][1]).toEqual({ keep: [] });
});
