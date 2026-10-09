import { test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX } from './fixtures.js';

async function seed(page, autosave, genOpts) {
  await page.addInitScript(([a, g]) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', a);
      if (g) localStorage.setItem('composer_gen_opts', JSON.stringify(g));
      sessionStorage.setItem('seeded', '1');
    }
  }, [autosave, genOpts]);
}

/**
 * Make the startup restore fail with a runtime error: the time-signature select's
 * value setter throws on its third use (startup sync, the store's 'applied' listener, then the one
 * is inside the autosave restore). Projects are sanitised so thoroughly that no
 * stored document makes the restore throw, so the failure is injected.
 */
async function failRestoreOnce(page) {
  await page.addInitScript(() => {
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    let calls = 0;
    Object.defineProperty(HTMLSelectElement.prototype, 'value', {
      ...desc,
      set(v) {
        if (this.id === 'select-time-sig' && ++calls === 3) throw new Error('injected restore failure');
        desc.set.call(this, v);
      },
    });
  });
}

const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('composer_autosave') || 'null'));

test('autosave resumes after New when the startup restore failed', async ({ page, pageErrors }) => {
  // The restore fails and autosave pauses to protect the stored project.
  await seed(page, JSON.stringify({ version: 2, name: 'old', bpm: 99, tracks: [] }));
  await failRestoreOnce(page);
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('.toast', { hasText: 'Autosave restore failed' })).toBeVisible();

  await page.click('#btn-new');
  await page.click('.dialog-list-item:has-text("Yes")');
  await dragClipToTimeline(page, 'pad.wav', timeX(0.1), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  await expect.poll(async () => (await stored(page))?.tracks?.length, { timeout: 8000 }).toBe(1);
});

test('autosave resumes after loading a project when the startup restore failed', async ({ page, pageErrors }) => {
  await seed(page, JSON.stringify({ version: 2, name: 'old', bpm: 99, tracks: [] }));
  await failRestoreOnce(page);
  await mockApi(page, { projects: { good: { version: 2, name: 'good', bpm: 128, timeSignature: [4, 4], masterVolume: 1,
    loopRegion: null, generationOpts: {}, tracks: [] } } });
  await page.goto('/');
  await expect(page.locator('.toast', { hasText: 'Autosave restore failed' })).toBeVisible();
  await page.click('#btn-load');
  await page.click('.dialog-list-item:has-text("good")');
  await expect.poll(async () => (await stored(page))?.bpm, { timeout: 8000 }).toBe(128);
});

test('New Project resets the generation options to defaults', async ({ page, pageErrors }) => {
  await seed(page, JSON.stringify({ version: 2, tracks: [] }), { steps: 33, cfg_scale: 3, negative_prompt: 'noise' });
  await mockApi(page);
  await page.goto('/');
  await page.click('#btn-new');
  await page.click('.dialog-list-item:has-text("Yes")');
  const opts = await page.evaluate(() => JSON.parse(localStorage.getItem('composer_gen_opts')));
  expect(opts).toMatchObject({ steps: 100, cfg_scale: 7, negative_prompt: '' });
});

test('loading a project resets generation options before applying its own', async ({ page, pageErrors }) => {
  await seed(page, JSON.stringify({ version: 2, tracks: [] }), { steps: 33, negative_prompt: 'noise', sampler_type: 'k-heun' });
  const base = { version: 2, bpm: 120, timeSignature: [4, 4], masterVolume: 1, loopRegion: null, tracks: [] };
  await mockApi(page, { projects: {
    withOpts: { ...base, name: 'withOpts', generationOpts: { cfg_scale: 5 } },
    noOpts: { ...base, name: 'noOpts', generationOpts: {} },
  } });
  await page.goto('/');
  const opts = () => page.evaluate(() => JSON.parse(localStorage.getItem('composer_gen_opts')));

  await page.click('#btn-load');
  await page.click('.dialog-list-item:has-text("withOpts")');
  await expect.poll(async () => (await opts()).cfg_scale).toBe(5);
  expect(await opts()).toMatchObject({ steps: 100, negative_prompt: '', sampler_type: 'dpmpp-3m-sde' });

  await page.evaluate(() => localStorage.setItem('composer_gen_opts', JSON.stringify({ steps: 44 })));
  await page.click('#btn-load');
  await page.click('.dialog-list-item:has-text("noOpts")');
  await expect.poll(async () => (await opts()).cfg_scale).toBe(7);
  expect((await opts()).steps).toBe(100);
});
