import { test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX } from './fixtures.js';

test('toolbar, transport and menus: text >= 11 px, icon-only buttons labelled, focus visible', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await dragClipToTimeline(page, 'pad.wav', timeX(1), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  const box = await page.locator('#timeline-canvas').boundingBox();
  await page.mouse.click(box.x + timeX(1.5), box.y + trackY(0), { button: 'right' });
  await expect(page.locator('#context-menu')).toHaveClass(/visible/);

  const report = await page.evaluate(() => {
    const scope = [...document.querySelectorAll('#transport *, #toolbar *, #context-menu *')];
    const visible = scope.filter((el) => el.offsetParent !== null && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
    const small = visible.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 11).map((el) => `${el.tagName}#${el.id}.${el.className}`);
    const buttons = [...document.querySelectorAll('#transport button, #toolbar button')].filter((b) => b.offsetParent !== null);
    const unlabelled = buttons.filter((b) => !/[a-z]{2}/i.test(b.textContent) && !b.getAttribute('aria-label')).map((b) => b.id);
    return { small, unlabelled };
  });
  expect(report.small).toEqual([]);
  expect(report.unlabelled).toEqual([]);
  await page.keyboard.press('Escape');

  // Keyboard focus shows a ring.
  await page.focus('#btn-zoom-fit');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  expect(outline).not.toBe('none');
});

test('dialogs trap focus and give it back when they close', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await page.focus('#project-name');
  await page.keyboard.press('Enter'); // opens the rename prompt
  const dialog = page.locator('.dialog-box[role="dialog"]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(page.locator('.dialog-input')).toBeFocused();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('.dialog-box'))).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  expect(await page.evaluate(() => !!document.activeElement.closest('.dialog-box'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#project-name')).toBeFocused();

  // dialogInfo (help) focuses its OK button and restores focus too.
  await page.keyboard.press('h');
  await expect(page.locator('.dialog-box .dialog-ok')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#project-name')).toBeFocused();
});
