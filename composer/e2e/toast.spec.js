import { test, expect, mockApi } from './fixtures.js';

test('a burst of toasts is capped and stays in the lower half, below the ruler and transport', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await page.evaluate(async () => {
    const { toast } = await import('/src/toast.js');
    toast('Something failed', 'error', 20000);
    for (let i = 0; i < 12; i++) toast(`Notice ${i}: a fairly long message that wraps onto a second line in the toast`, 'info', 20000);
  });
  const toasts = page.locator('#toast-container .toast');
  await expect(toasts).toHaveCount(4);
  // The newest ones are kept, and the error outlives the info toasts it was older than.
  await expect(toasts.last()).toContainText('Notice 11');
  await expect(page.locator('#toast-container .toast-error')).toHaveCount(1);
  const geo = await page.evaluate(() => {
    const c = document.getElementById('toast-container').getBoundingClientRect();
    const canvas = document.getElementById('timeline-canvas').getBoundingClientRect();
    return {
      top: c.top,
      half: window.innerHeight / 2,
      ruler: canvas.top + 40,
      transport: document.getElementById('transport').getBoundingClientRect().bottom,
    };
  });
  expect(geo.top).toBeGreaterThanOrEqual(geo.half);
  expect(geo.top).toBeGreaterThan(geo.ruler);
  expect(geo.top).toBeGreaterThan(geo.transport);
});
