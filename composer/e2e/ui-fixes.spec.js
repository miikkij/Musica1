import { test, expect, mockApi } from './fixtures.js';

const RC = {
  id: 'rc_gradio', name: 'Stable Audio (RC Gradio)', capabilities: ['loop'], available: true, reason: '',
  params_schema: { type: 'object', required: ['prompt'], properties: { prompt: { type: 'string', 'x-widget': 'prompt' } } },
};

test('Save As over another saved project asks first; Cancel keeps it, Replace saves', async ({ page, pageErrors }) => {
  const api = await mockApi(page, { projects: { Demo: { version: 2, name: 'Demo', tracks: [] } } });
  await page.goto('/');

  await page.click('#btn-save');
  await page.fill('.dialog-input', 'demo'); // same name, other case: Windows treats it as the same file
  await page.keyboard.press('Enter');
  await expect(page.locator('.dialog-title', { hasText: 'Replace project?' })).toBeVisible();
  await page.click('.dialog-box .dialog-cancel');
  await expect(page.locator('.dialog-overlay')).toHaveCount(0);
  expect(api.puts).toHaveLength(0);

  await page.click('#btn-save');
  await page.fill('.dialog-input', 'demo');
  await page.keyboard.press('Enter');
  await page.click('.dialog-box .dialog-ok');
  await expect.poll(() => api.puts.length).toBe(1);
  expect(api.puts[0].name).toBe('demo');

  // The project now has that name: plain Save writes again without asking.
  await page.click('#btn-save');
  await expect.poll(() => api.puts.length).toBe(2);
});

test('a double click on Generate starts one job', async ({ page, pageErrors }) => {
  await mockApi(page);
  const posts = [];
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [RC] }));
  await page.route('**/api/generate', async (route) => {
    posts.push(route.request().postData());
    await new Promise((r) => setTimeout(r, 300)); // a slow start, while the second click lands
    return route.fulfill({ status: 202, json: { id: 'job1', job_id: 'job1', kind: 'generate', state: 'queued', progress: 0 } });
  });
  await page.route('**/api/jobs/job1', (route) => route.fulfill({ json: { id: 'job1', kind: 'generate', state: 'running', progress: 0.5 } }));
  await page.route('**/api/jobs', (route) => route.fulfill({ json: [] }));
  await page.goto('/');

  await page.fill('#gen-prompt', 'Warm Pad');
  await page.keyboard.press('Escape');
  await expect(page.locator('#btn-generate')).toBeEnabled();
  await page.dblclick('#btn-generate');
  await expect.poll(() => posts.length).toBe(1);
  await page.waitForTimeout(500);
  expect(posts).toHaveLength(1);
  await expect(page.locator('#btn-generate')).toBeEnabled(); // usable again once the job started
});
