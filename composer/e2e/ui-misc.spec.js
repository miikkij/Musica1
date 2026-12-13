import { test, expect, mockApi, PKG_VERSION } from './fixtures.js';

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

test('Help shows the version; a page from another version than the server warns', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await page.keyboard.press('h');
  await expect(page.locator('.help-version')).toHaveText(new RegExp(`^Musica1 (page )?${PKG_VERSION.replace(/\./g, '\\.')}`));
  await expect(page.locator('.toast', { hasText: 'Reload the page' })).toHaveCount(0);

  await page.route('**/api/health', (route) => route.fulfill({ json: { status: 'ok', version: '99.0.0', build: 'zzz' } }));
  await page.reload();
  await expect(page.locator('.toast', { hasText: `This page is version ${PKG_VERSION}, the server runs 99.0.0` })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('page errors go to the server log and a toast; Help copies the diagnostics', async ({ page, context, pageErrors }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockApi(page);
  const reported = [];
  await page.route('**/api/diagnostics/client-error', (route) => {
    reported.push(JSON.parse(route.request().postData()));
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/diagnostics', (route) => route.fulfill({ json: { version: PKG_VERSION, log_tail: ['a line'] } }));
  await page.goto('/');

  await page.evaluate(() => { setTimeout(() => { throw new Error('boom-test'); }, 0); });
  await expect(page.locator('.toast', { hasText: 'Something went wrong: boom-test' })).toBeVisible();
  await expect.poll(() => reported.length).toBe(1);
  expect(reported[0]).toMatchObject({ kind: 'error', message: 'boom-test' });
  expect(pageErrors.length).toBeGreaterThan(0);
  expect(pageErrors.every((e) => e === 'Error: boom-test')).toBe(true);
  pageErrors.length = 0; // the thrown error was the point of this test

  await page.keyboard.press('h');
  await page.click('#btn-copy-diagnostics');
  await expect(page.locator('.toast', { hasText: 'Diagnostics copied' })).toBeVisible();
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(copied.page.version).toBe(PKG_VERSION);
  expect(copied.page.errors[0].message).toBe('boom-test');
  expect(copied.server.log_tail).toEqual(['a line']);
});
