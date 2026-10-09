import { test, expect, mockApi } from './fixtures.js';

const EVIL = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';

test('generation options from a project never reach the DOM as HTML', async ({ page, pageErrors }) => {
  const project = {
    version: 2, name: 'evil', bpm: 120, timeSignature: [4, 4], masterVolume: 1, loopRegion: null, tracks: [],
    generationOpts: {
      sampler_type: EVIL,
      steps: EVIL,
      cfg_scale: `7${EVIL}`,
      seed: EVIL,
      sigma_min: EVIL,
      sigma_max: EVIL,
      cfg_rescale: EVIL,
      negative_prompt: `</textarea>${EVIL}`,
      summaryMode: EVIL,
    },
  };
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  await mockApi(page);
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [{
    id: 'rc_gradio', name: 'RC', capabilities: ['loop'], available: true, reason: '',
    params_schema: { type: 'object', properties: { steps: { type: 'integer', 'x-widget': 'options' } } },
  }] }));
  await page.goto('/');
  await page.waitForTimeout(500);

  // Both summary modes, then the Options dialog.
  await page.click('#info-toggle-btn');
  await page.click('#info-toggle-btn');
  await page.click('#btn-gen-options');
  await expect(page.locator('#opt-neg')).toBeVisible();
  await page.waitForTimeout(300);

  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(await page.locator('#gen-info-block img, .dialog-box img').count()).toBe(0);
  // Invalid values fell back to defaults; the negative prompt is kept as plain text.
  await expect(page.locator('#opt-sampler')).toHaveValue('dpmpp-3m-sde');
  await expect(page.locator('#opt-steps-num')).toHaveValue('100');
  await expect(page.locator('#opt-neg')).toHaveValue(`</textarea>${EVIL}`);
});
