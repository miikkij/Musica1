import { test, expect, mockApi } from './fixtures.js';

const RC = {
  id: 'rc_gradio', name: 'RC', capabilities: ['loop'], available: true, reason: '',
  params_schema: { type: 'object', required: ['prompt'], properties: { prompt: { type: 'string', 'x-widget': 'prompt' } } },
};

test('a tracked job that vanished after a backend restart is reported as interrupted', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [RC] }));
  await page.route('**/api/generate', (route) => route.fulfill({
    status: 202, json: { id: 'gone', job_id: 'gone', kind: 'generate', state: 'running', progress: 0.1 } }));
  // The backend restarted: it no longer knows the job.
  await page.route('**/api/jobs/gone', (route) => route.fulfill({ status: 404, json: { detail: 'Job not found' } }));
  await page.goto('/');
  await page.fill('#gen-prompt', 'pad');
  await page.keyboard.press('Escape');
  await page.click('#btn-generate');
  await expect(page.locator('#jobs-panel .job-row')).toHaveCount(1);
  await expect(page.locator('.toast', { hasText: 'Interrupted' })).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#jobs-panel .job-row')).toHaveCount(0);
  await expect(page.locator('#gen-status')).toContainText('Interrupted');
});

test('the event stream reconnects after the server answered 500', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  let calls = 0;
  await page.route('**/api/events', (route) => {
    calls += 1;
    if (calls === 1) return route.fulfill({ status: 500, body: 'proxy error' });   // EventSource gives up
    api.clips.push('Loops/new.wav');
    return route.fulfill({ status: 200, contentType: 'text/event-stream',
      body: `retry: 60000\n\ndata: ${JSON.stringify({ type: 'clip_added', filename: 'Loops/new.wav' })}\n\n` });
  });
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await expect(page.locator('#clip-list .clip-name[data-filename="Loops/new.wav"]')).toBeVisible({ timeout: 10000 });
  expect(calls).toBeGreaterThanOrEqual(2);
});

test('a job started while the job list is loading is not marked interrupted', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [RC] }));
  await page.route('**/api/jobs', async (route) => {
    await new Promise((r) => setTimeout(r, 2500));          // slow resync: still in flight when we generate
    return route.fulfill({ json: [] });
  });
  await page.route('**/api/generate', (route) => route.fulfill({
    status: 202, json: { id: 'fresh', job_id: 'fresh', kind: 'generate', state: 'running', progress: 0.1 } }));
  await page.route('**/api/jobs/fresh', (route) => route.fulfill({
    json: { id: 'fresh', kind: 'generate', state: 'running', progress: 0.3, message: 'Generating' } }));
  await page.goto('/');
  await page.fill('#gen-prompt', 'pad');
  await page.keyboard.press('Escape');
  await page.click('#btn-generate');
  await expect(page.locator('#jobs-panel .job-row')).toHaveCount(1);
  await page.waitForTimeout(3500);                          // the delayed list ([]) has arrived by now
  await expect(page.locator('.toast', { hasText: 'Interrupted' })).toHaveCount(0);
  await expect(page.locator('#jobs-panel .job-row')).toHaveCount(1);
});
