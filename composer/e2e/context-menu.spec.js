import {
  test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX, getHistory,
} from './fixtures.js';

async function setup(page) {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await dragClipToTimeline(page, 'pad.wav', timeX(2) + 4, trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  return page.locator('#timeline-canvas').boundingBox();
}

const focused = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return el?.dataset?.submenu || el?.dataset?.action || el?.id || el?.tagName;
});

test('clip menu: submenus and items are reachable by keyboard; shortcut hints are shown', async ({ page, pageErrors }) => {
  const box = await setup(page);
  await page.mouse.click(box.x + timeX(3), box.y + trackY(0), { button: 'right' });
  const menu = page.locator('#context-menu');
  await expect(menu).toHaveClass(/visible/);

  // Right-aligned hints for the items with a shortcut.
  await expect(menu.locator('.ctx-item[data-action="duplicate"] .ctx-shortcut')).toHaveText('D');
  await expect(menu.locator('.ctx-item[data-action="split"] .ctx-shortcut')).toHaveText('S');
  await expect(menu.locator('.ctx-item[data-action="delete"] .ctx-shortcut')).toHaveText('Del');
  // Grouped items live in submenus.
  for (const g of ['loop', 'ai', 'tempo']) await expect(menu.locator(`.ctx-parent[data-submenu="${g}"]`)).toBeVisible();
  await expect(menu.locator('.ctx-item[data-action="loop4"]')).toBeHidden();

  await page.keyboard.press('ArrowDown');
  expect(await focused(page)).toBe('split');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  expect(await focused(page)).toBe('loop');
  await page.keyboard.press('ArrowRight');
  await expect(menu.locator('.ctx-parent[data-submenu="loop"]')).toHaveAttribute('aria-expanded', 'true');
  expect(await focused(page)).toBe('loop2');
  await page.keyboard.press('ArrowLeft');
  expect(await focused(page)).toBe('loop');
  await expect(menu.locator('.ctx-item[data-action="loop2"]')).toBeHidden();
  await page.keyboard.press('Enter'); // Enter opens a submenu too
  await page.keyboard.press('ArrowDown');
  expect(await focused(page)).toBe('loop4');
  await page.keyboard.press('Enter');
  await expect(menu).not.toHaveClass(/visible/);
  expect((await getState(page)).tracks[0].clips[0].loopCount).toBe(4);
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Loop x4']);

  // Escape closes the menu without running anything.
  await page.mouse.click(box.x + timeX(3), box.y + trackY(0), { button: 'right' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(menu).not.toHaveClass(/visible/);
});

test('submenus flip to the left near the right edge of the window', async ({ page, pageErrors }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  const box = await setup(page);
  await page.mouse.click(box.x + timeX(3), box.y + trackY(0), { button: 'right' });
  const parent = page.locator('#context-menu .ctx-parent[data-submenu="ai"]');
  await parent.hover();
  const sub = parent.locator('.ctx-submenu');
  await expect(sub).toBeVisible();
  await expect(sub).toHaveClass(/flip-x/);
  const pb = await parent.boundingBox();
  const sb = await sub.boundingBox();
  expect(sb.x + sb.width).toBeLessThanOrEqual(pb.x + 1);
});
