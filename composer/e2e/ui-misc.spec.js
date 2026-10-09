import { test, expect, mockApi } from './fixtures.js';

test('help describes wheel scrolling correctly and has no stale header shortcuts', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await page.keyboard.press('h');
  const body = page.locator('.dialog-box');
  await expect(body).toContainText('Scroll');
  const text = await body.innerText();
  expect(text).toMatch(/Shift\+scroll\s+Scroll the timeline left\/right/i);
  expect(text).toMatch(/Scroll\s+Scroll tracks up\/down/i);
  expect(text).not.toMatch(/M on header|S on header/);
});

test('closing dialogs removes their keydown listeners', async ({ page, pageErrors }) => {
  await page.addInitScript(() => {
    window.__keydown = 0;
    const add = Document.prototype.addEventListener;
    const remove = Document.prototype.removeEventListener;
    Document.prototype.addEventListener = function (type, fn, opts) {
      if (type === 'keydown') window.__keydown += 1;
      return add.call(this, type, fn, opts);
    };
    Document.prototype.removeEventListener = function (type, fn, opts) {
      if (type === 'keydown') window.__keydown -= 1;
      return remove.call(this, type, fn, opts);
    };
  });
  await mockApi(page);
  await page.goto('/');
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => window.__keydown);
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('h');                         // dialogInfo
    await page.click('.dialog-box .dialog-btn');            // closed with its button
    await page.click('#btn-gen-help');                      // showDialog
    await page.click('.dialog-box .dialog-btn');
  }
  expect(await page.evaluate(() => window.__keydown)).toBe(before);
});

test('a new project has no key, so key badges are not tinted', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.route('**/api/clips', (route) => route.fulfill({ json: [{
    filename: 'Loops/fs.wav', name: 'fs', folder: 'Loops', duration: 2, sampleRate: 44100, modified: 0,
    meta: { bpm: 120, key: 'F# major', keyConfidence: 0.9 } }] }));
  await page.goto('/');
  await expect(page.locator('#select-key-note')).toHaveValue('');
  const badge = page.locator('#clip-list .clip-badge', { hasText: 'Gb' });   // F# major, spelled conventionally
  await expect(badge).toBeVisible();
  await expect(badge).not.toHaveClass(/warn/);
  // Choosing a project key turns the clash check on.
  await page.selectOption('#select-key-note', 'C');
  await expect(page.locator('#clip-list .clip-badge', { hasText: 'Gb' })).toHaveClass(/warn/);
});
