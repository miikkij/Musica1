import { test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX } from './fixtures.js';

const RC = {
  id: 'rc_gradio',
  name: 'Stable Audio (RC Gradio)',
  capabilities: ['init_audio', 'loop', 'oneshot', 'variations'],
  available: true,
  reason: '',
  params_schema: {
    type: 'object',
    required: ['prompt'],
    properties: {
      prompt: { type: 'string', 'x-widget': 'prompt' },
      bars: { type: 'integer', title: 'Bars', enum: [4, 8], default: 4, 'x-modes': ['loop', 'variations'] },
      bpm: { type: 'integer', title: 'BPM', enum: [100, 110, 120, 128], 'x-project': 'bpm' },
      key: { type: 'string', 'x-project': 'key', 'x-modes': ['loop', 'variations'] },
      oneshot_note_name: { type: 'string', title: 'Note', enum: ['C', 'A'], default: 'C', 'x-modes': ['oneshot'] },
      count: { type: 'integer', title: 'Takes', minimum: 2, maximum: 8, default: 4, 'x-modes': ['variations'] },
      generate_midi: { type: 'boolean', title: 'MIDI', default: true },
      steps: { type: 'integer', 'x-widget': 'options' },
    },
  },
};
const ACE = {
  id: 'ace_step', name: 'ACE-Step 1.5', capabilities: ['song', 'repaint', 'extend', 'add_part'],
  available: false, reason: 'ACE-Step API not running at http://127.0.0.1:8011', params_schema: { type: 'object', properties: {} },
};

/**
 * Mock the generation backend on top of mockApi: POST /api/generate starts a job;
 * the SSE stream then delivers progress and done events (EventSource reconnects
 * quickly because each mocked stream ends), and the new clips show up in /api/clips.
 */
async function mockGeneration(page, api, { takes = 1 } = {}) {
  const gen = { posts: [], job: null };
  const files = Array.from({ length: takes }, (_, i) => `Loops/gen_take${i + 1}.wav`);
  const result = {
    files,
    midi: null,
    items: files.map((f, i) => ({ filename: f, midi: i === 0 ? 'Loops/gen_take1.mid' : null, meta: { seed: 10 + i, take: i + 1 } })),
    meta: { generator: 'rc_gradio', mode: takes > 1 ? 'variations' : 'loop', group: takes > 1 ? 'var_1' : null },
  };
  let streamCalls = 0;

  await page.route('**/api/generators*', (route) => route.fulfill({ json: [RC, ACE] }));
  await page.route('**/api/generate', (route) => {
    gen.posts.push(JSON.parse(route.request().postData()));
    gen.job = { id: 'job1', job_id: 'job1', kind: 'generate', state: 'queued', progress: 0, message: '' };
    return route.fulfill({ status: 202, json: gen.job });
  });
  await page.route('**/api/jobs/job1', (route) => route.fulfill({
    json: gen.job?.state === 'done' ? gen.job : { ...gen.job, state: 'running', progress: 0.5 },
  }));
  await page.route('**/api/events', (route) => {
    streamCalls += 1;
    let body = 'retry: 150\n\n';
    if (gen.job && gen.job.state !== 'done') {
      const progress = { type: 'job_progress', id: 'job1', kind: 'generate', state: 'running', progress: 0.4, message: 'Generating (~3 s left)' };
      if (!gen.sentProgress) {
        gen.sentProgress = true;
        body += `data: ${JSON.stringify(progress)}\n\n`;
      } else {
        gen.job = { ...gen.job, state: 'done', progress: 1, message: 'Done', result };
        // A re-run writes the same file names: the real list never has a file twice.
        api.clips.push(...files.filter((f) => !api.clips.includes(f)));
        body += files.map((f) => `data: ${JSON.stringify({ type: 'clip_added', filename: f })}\n\n`).join('');
        body += `data: ${JSON.stringify({ type: 'job_done', ...gen.job })}\n\n`;
      }
    }
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body });
  });
  gen.streamCalls = () => streamCalls;
  return gen;
}

test('generate a loop: job progress, clip appears, meta travels to the timeline', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api);
  await page.goto('/');

  // Generator selector lists the unavailable one disabled, with its reason.
  await expect(page.locator('#gen-generator option')).toHaveCount(2);
  await expect(page.locator('#gen-generator option[value="ace_step"]')).toBeDisabled();
  await expect(page.locator('#gen-generator option[value="ace_step"]')).toHaveAttribute('title', /not running/);
  await expect(page.locator('#gen-mode option')).toHaveText(['Loop', 'One-shot', 'Variations']);
  await expect(page.locator('#btn-gen-options')).toBeVisible();

  // Schema form: bars for loop, note for one-shot.
  await expect(page.locator('#gen-f-bars')).toBeVisible();
  await page.selectOption('#gen-mode', 'oneshot');
  await expect(page.locator('#gen-f-oneshot_note_name')).toBeVisible();
  await expect(page.locator('#gen-f-bars')).toHaveCount(0);
  await page.selectOption('#gen-mode', 'loop');
  await page.selectOption('#gen-f-bars', '8');

  await page.fill('#gen-prompt', 'Rhodes Piano, Warm');
  await page.keyboard.press('Escape');
  await page.click('#btn-generate');

  await expect.poll(() => gen.posts.length).toBe(1);
  expect(gen.posts[0]).toMatchObject({
    generator: 'rc_gradio', mode: 'loop',
    params: { prompt: 'Rhodes Piano, Warm', bars: 8, bpm: 120, generate_midi: true },
  });
  expect(gen.posts[0].params.key).toBeUndefined();   // no project key set

  await expect(page.locator('#gen-status')).toHaveText(/Done: gen_take1\.wav/, { timeout: 10000 });
  await expect(page.locator('#gen-history li').first()).toContainText('Loop: Rhodes Piano, Warm');
  await expect(page.locator('#clip-list .clip-name[data-filename="Loops/gen_take1.wav"]')).toBeVisible();

  // Dropping the generated clip keeps its generation meta (MIDI, seed) on the timeline clip.
  await dragClipToTimeline(page, 'Loops/gen_take1.wav', timeX(0.1), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  const clip = (await getState(page)).tracks[0].clips[0];
  expect(clip.meta).toMatchObject({ midi: 'Loops/gen_take1.mid', seed: 10 });
});

test('variations land as a group in the library', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api, { takes: 3 });
  await page.goto('/');
  await page.selectOption('#gen-mode', 'variations');
  await page.fill('#gen-f-count', '3');
  await page.fill('#gen-prompt', 'Pad, Warm');
  await page.keyboard.press('Escape');
  await page.click('#btn-generate');

  await expect.poll(() => gen.posts.length).toBe(1);
  expect(gen.posts[0]).toMatchObject({ mode: 'variations', count: 3 });
  expect(gen.posts[0].params.count).toBeUndefined();

  await expect(page.locator('#clip-list li.clip-group')).toContainText('Pad, Warm (3)', { timeout: 10000 });
  await expect(page.locator('#clip-list li.clip-take')).toHaveCount(3);
  await expect(page.locator('#clip-list li.clip-group button')).toHaveText('▶ Audition');
});

test('unsupported project BPM: offers the nearest allowed tempo, Cancel sends nothing', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api);
  await page.goto('/');
  await page.fill('#input-bpm', '125');
  await page.fill('#gen-prompt', 'Bass');
  await page.keyboard.press('Escape');
  await page.click('#btn-generate');
  await expect(page.locator('.dialog-list-item', { hasText: 'Generate at 128 BPM and match tempo to 125' })).toBeVisible();
  await page.click('.dialog-list-item:has-text("Cancel")');
  await expect(page.locator('#gen-status')).toHaveText(/125 BPM isn't supported/);
  expect(gen.posts).toHaveLength(0);
});

test('unsupported project BPM: generate at the nearest tempo, then match tempo', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api);
  const stretches = [];
  await page.route('**/api/stretch', (route) => {
    const body = JSON.parse(route.request().postData());
    stretches.push(body);
    api.clips.push('Stretched/Loops/gen_take1_125bpm_from128.wav');
    return route.fulfill({ json: { output_filename: 'Stretched/Loops/gen_take1_125bpm_from128.wav', engine: 'signalsmith',
      rate: 125 / 128, duration: 1.9, cached: false } });
  });
  await page.goto('/');
  await page.fill('#input-bpm', '125');
  await page.fill('#gen-prompt', 'Bass');
  await page.keyboard.press('Escape');
  await page.click('#btn-generate');
  await page.click('.dialog-list-item:has-text("Generate at 128 BPM")');

  await expect.poll(() => gen.posts.length).toBe(1);
  expect(gen.posts[0].params.bpm).toBe(128);
  await expect.poll(() => stretches.length, { timeout: 10000 }).toBe(1);
  expect(stretches[0]).toMatchObject({ filename: 'Loops/gen_take1.wav', original_bpm: 128, target_bpm: 125 });
  await expect(page.locator('#gen-status')).toHaveText(/Done: gen_take1_125bpm_from128\.wav/);
  // The history (and so the clip meta on drop) points at the tempo-matched file and its source.
  const hist = await page.evaluate(() => JSON.parse(localStorage.getItem('composer_gen_history')));
  expect(hist[0].files).toEqual(['Stretched/Loops/gen_take1_125bpm_from128.wav']);
  expect(hist[0].items[0].meta).toMatchObject({ derivedFrom: 'Loops/gen_take1.wav', sourceBpm: 128, bpm: 125 });
});

test('a generator without sampler options hides the Options button', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  await mockGeneration(page, api);
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [RC, {
    ...ACE, available: true, reason: '', capabilities: ['song'],
    params_schema: { type: 'object', properties: { prompt: { type: 'string', 'x-widget': 'prompt' },
      lyrics: { type: 'string', title: 'Lyrics', 'x-widget': 'textarea', 'x-modes': ['song'] } } },
  }] }));
  await page.goto('/');
  await page.selectOption('#gen-generator', 'ace_step');
  await expect(page.locator('#gen-mode')).toHaveValue('song');
  await expect(page.locator('#gen-f-lyrics')).toBeVisible();
  await expect(page.locator('#btn-gen-options')).toBeHidden();
});

test('the periodic generator refresh does not rebuild the form or steal focus', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  await mockGeneration(page, api);
  let calls = 0;
  await page.route('**/api/generators*', (route) => { calls += 1; return route.fulfill({ json: [RC, ACE] }); });
  await page.goto('/');
  await page.selectOption('#gen-mode', 'variations');
  await page.fill('#gen-f-count', '5');
  await page.focus('#gen-f-count');
  const before = calls;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));   // triggers a refresh
  await expect.poll(() => calls).toBeGreaterThan(before);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('gen-f-count');
  await expect(page.locator('#gen-f-count')).toHaveValue('5');
});

test('results under Generate: preview, drag onto the timeline, run again with the same or a new seed', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api);
  const withSeed = { ...RC, params_schema: { ...RC.params_schema, properties: {
    ...RC.params_schema.properties, seed: { type: 'integer', default: -1, 'x-widget': 'options' } } } };
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [withSeed, ACE] }));
  await page.goto('/');
  await page.fill('#gen-prompt', 'Rhodes Piano, Warm');
  await page.keyboard.press('Escape');
  await page.click('#btn-generate');
  await expect.poll(() => gen.posts.length).toBe(1);
  expect(gen.posts[0].params.seed).toBe(-1);

  const take = page.locator('#gen-results li.gen-result-take[data-filename="Loops/gen_take1.wav"]');
  await expect(take).toBeVisible({ timeout: 10000 });
  await expect(take.locator('.clip-name')).toHaveText('Rhodes Piano Warm');
  await expect(page.locator('#gen-results .gen-result-title')).toHaveText('Loop · seed 10');

  // Preview from the result row (shared with the library row of the same file).
  await take.hover();
  await take.locator('.clip-play').click();
  await expect(take).toHaveClass(/previewing/);
  await take.locator('.clip-play').click();
  await expect(take).not.toHaveClass(/previewing/);

  // Drag the result onto the timeline: same payload as a library drag (MIDI, seed).
  await take.dragTo(page.locator('#timeline-canvas'), { targetPosition: { x: timeX(0.1), y: trackY(0) } });
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  const clip = (await getState(page)).tracks[0].clips[0];
  expect(clip.filename).toBe('Loops/gen_take1.wav');
  expect(clip.meta).toMatchObject({ midi: 'Loops/gen_take1.mid', seed: 10, take: 1 });

  // Again (same seed) re-sends the request with the take's seed; New seed with -1.
  await page.click('#gen-results button:has-text("Again (same seed)")');
  await expect.poll(() => gen.posts.length).toBe(2);
  expect(gen.posts[1]).toEqual({ ...gen.posts[0], params: { ...gen.posts[0].params, seed: 10 } });
  await expect(page.locator('#gen-status')).toHaveText(/Done/, { timeout: 10000 });
  await page.click('#gen-results button:has-text("New seed")');
  await expect.poll(() => gen.posts.length).toBe(3);
  expect(gen.posts[2].params).toEqual({ ...gen.posts[0].params, seed: -1 });

  // Clear hides the list; the clip stays in the library.
  await page.click('#btn-gen-results-clear');
  await expect(page.locator('#gen-results')).toBeHidden();
  await expect(page.locator('#clip-list li[data-filename="Loops/gen_take1.wav"]')).toBeVisible();
});

test('a variation run shows as a group with Audition in the results', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api, { takes: 3 });
  await page.goto('/');
  await page.selectOption('#gen-mode', 'variations');
  await page.fill('#gen-f-count', '3');
  await page.fill('#gen-prompt', 'Pad, Warm');
  await page.keyboard.press('Escape');
  await page.click('#btn-generate');
  await expect.poll(() => gen.posts.length).toBe(1);
  const block = page.locator('#gen-results li.gen-result');
  await expect(block.locator('.gen-result-title')).toHaveText('◆ Pad, Warm (3)', { timeout: 10000 });
  await expect(block.locator('li.gen-result-take .clip-name')).toHaveText(['Take 1 · Pad Warm', 'Take 2 · Pad Warm', 'Take 3 · Pad Warm']);
  await block.locator('button:has-text("▶ Audition")').click();
  await expect(block.locator('button:has-text("■ Stop")')).toBeVisible();
  // Audition and previews share one slot: previewing a take stops the audition.
  const take2 = block.locator('li.gen-result-take').nth(1);
  await take2.hover();
  await take2.locator('.clip-play').click();
  await expect(take2).toHaveClass(/previewing/);
  await expect(block.locator('button:has-text("▶ Audition")')).toBeVisible();
});

test('an available ACE Music shows its credit link in the Generate panel', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  await mockGeneration(page, api);
  const FLASH = {
    id: 'ace_music', name: 'ACE Music Flash', capabilities: ['song', 'variations'], available: true, reason: '',
    attribution: { text: 'ACE Music', url: 'https://acemusic.ai', prefix: 'Songs by' },
    params_schema: { type: 'object', properties: { prompt: { type: 'string', 'x-widget': 'prompt' } } },
  };
  let flash = FLASH;
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [RC, flash] }));
  await page.goto('/');
  // Shown while RC Gradio is selected too: the licence wants it where music is made.
  await expect(page.locator('#gen-generator')).toHaveValue('rc_gradio');
  const link = page.locator('#gen-credits a');
  await expect(page.locator('#gen-credits')).toHaveText('Songs by ACE Music');
  await expect(link).toHaveAttribute('href', 'https://acemusic.ai');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  // Not installed (unavailable and not selected): no credit.
  flash = { ...FLASH, available: false, reason: 'ACE Music not running' };
  await page.locator('#gen-generator').dispatchEvent('mousedown');   // refreshes the list
  await expect(page.locator('#gen-credits')).toBeHidden();
});

test('ACE Music can be started and stopped from the Generate panel', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  await mockGeneration(page, api);
  const base = {
    id: 'ace_music', name: 'ACE Music Flash', capabilities: ['song', 'variations'],
    attribution: { text: 'ACE Music', url: 'https://acemusic.ai', prefix: 'Songs by' },
    params_schema: { type: 'object', properties: { prompt: { type: 'string', 'x-widget': 'prompt' } } },
  };
  const states = {
    stopped: { available: false, reason: 'ACE Music not running', state: 'stopped', controls: ['start'] },
    starting: { available: false, reason: 'ACE Music is starting (1-4 min)', state: 'starting', controls: [] },
    ready: { available: true, reason: '', state: 'ready', controls: ['stop'] },
    stopping: { available: false, reason: 'ACE Music is stopping', state: 'stopping', controls: [] },
  };
  let now = 'stopped';
  const posts = [];
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [RC, { ...base, ...states[now] }] }));
  await page.route('**/api/generators/ace_music/*', (route) => {
    const action = route.request().url().split('/').pop();
    posts.push(action);
    now = action === 'start' ? 'starting' : 'stopping';
    return route.fulfill({ json: { status: 'ok', message: action === 'start' ? 'Starting ACE Music (1-4 min)' : 'ACE Music is stopping', ...base, ...states[now] } });
  });
  await page.goto('/');

  // Not running, but selectable: the panel can start it. Generate stays disabled.
  await expect(page.locator('#gen-generator option[value="ace_music"]')).toBeEnabled();
  await page.selectOption('#gen-generator', 'ace_music');
  await expect(page.locator('#gen-service-text')).toHaveText('ACE Music Flash: Not running');
  await expect(page.locator('#btn-generate')).toBeDisabled();
  await page.click('#btn-gen-service');
  await expect.poll(() => posts).toEqual(['start']);
  await expect(page.locator('#gen-service-text')).toHaveText('ACE Music Flash: Loading models…');
  await expect(page.locator('#btn-gen-service')).toBeHidden();

  // The models are loaded: Generate works and Stop frees the GPU.
  now = 'ready';
  await expect(page.locator('#gen-service-text')).toHaveText('ACE Music Flash: Running', { timeout: 8000 });
  await expect(page.locator('#btn-generate')).toBeEnabled();
  await expect(page.locator('#btn-gen-service')).toHaveText('Stop');
  await page.click('#btn-gen-service');
  await expect.poll(() => posts).toEqual(['start', 'stop']);
  await expect(page.locator('#gen-service-text')).toHaveText('ACE Music Flash: Stopping…');

  // RC Gradio has no service row.
  await page.selectOption('#gen-generator', 'rc_gradio');
  await expect(page.locator('#gen-service')).toBeHidden();
});

test('Listen plays an ACE Music song while it is being written', async ({ page, pageErrors }) => {
  await mockApi(page);
  const FLASH = {
    id: 'ace_music', name: 'ACE Music Flash', capabilities: ['song', 'variations'], available: true, reason: '',
    state: 'ready', controls: ['stop'], live: true,
    attribution: { text: 'ACE Music', url: 'https://acemusic.ai', prefix: 'Songs by' },
    params_schema: { type: 'object', required: ['prompt'], properties: { prompt: { type: 'string', 'x-widget': 'prompt' } } },
  };
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [FLASH] }));
  await page.route('**/api/generate', (route) => route.fulfill({ status: 202, json: {
    id: 'job1', job_id: 'job1', kind: 'generate', state: 'running', progress: 0.3, message: 'Composing', generator: 'ace_music' } }));
  await page.route('**/api/jobs/job1', (route) => route.fulfill({ json: {
    id: 'job1', kind: 'generate', state: 'running', progress: 0.3, message: 'Composing' } }));
  await page.route('**/api/events', (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'retry: 500\n\n' }));
  const pcm = [];
  await page.route('**/api/generators/ace_music/live', (route) => route.fulfill({ json: {
    active: true, job_id: 'job1', running: true, count: 1, sample_rate: 48000, channels: 2,
    takes: [{ session: 's'.repeat(32), take: 1, end: 96000, done: false }] } }));
  await page.route('**/api/generators/ace_music/live/pcm*', (route) => {
    const url = new URL(route.request().url());
    const start = Number(url.searchParams.get('start'));
    const end = Number(url.searchParams.get('end'));
    pcm.push([start, end, url.searchParams.get('session')]);
    return route.fulfill({ body: Buffer.alloc((end - start) * 8), contentType: 'application/octet-stream' });
  });
  await page.goto('/');
  await expect(page.locator('#gen-generator')).toHaveValue('ace_music');
  await expect(page.locator('#btn-gen-listen')).toBeHidden();
  await page.fill('#gen-prompt', 'synth pop');
  await page.click('#btn-generate');

  const listen = page.locator('#btn-gen-listen');
  await expect(listen).toBeVisible();
  await listen.click();
  await expect(listen).toHaveText('Stop listening');
  await expect.poll(() => pcm).toEqual([[0, 96000, 's'.repeat(32)]]);   // what exists, once
  await listen.click();
  await expect(listen).toHaveText('Listen');
});

test('prompt autocomplete is a combobox: arrows and Enter pick, Tab leaves; the guide lists the dictionary', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  const input = page.locator('#gen-prompt');
  const list = page.locator('#prompt-autocomplete');
  await expect(input).toHaveAttribute('role', 'combobox');
  await expect(input).toHaveAttribute('aria-expanded', 'false');
  await expect(list).toHaveAttribute('role', 'listbox');

  await input.click();
  await page.keyboard.type('Pad, wa');
  await expect(input).toHaveAttribute('aria-expanded', 'true');
  await expect(list.locator('[role="option"]')).toHaveText([/Warm/, /Wavetable Bass/]);
  await expect(input).toHaveAttribute('aria-activedescendant', 'ac-opt-0');
  await expect(list.locator('#ac-opt-0')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(input).toHaveAttribute('aria-activedescendant', 'ac-opt-1');
  await expect(list.locator('#ac-opt-1')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue('Pad, Wavetable Bass, ');
  await expect(input).toHaveAttribute('aria-expanded', 'false');

  // Tab moves on and inserts nothing.
  await page.keyboard.type('bri');
  await expect(input).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(input).toHaveValue('Pad, Wavetable Bass, bri');
  await expect(input).not.toBeFocused();
  await expect(list).not.toBeVisible();

  // The guide is generated from the same dictionary (Glockenspiel was missing from the old copy).
  await page.click('#btn-gen-help');
  const guide = page.locator('.prompt-guide');
  await expect(guide).toContainText('Glockenspiel');
  await expect(guide.locator('.pg-cat')).toHaveCount(5); // four categories + tips
  expect(pageErrors).toEqual([]);
});

test('Generate Takes into Loop Region: variations sized for the region land as take lanes, the first comped in', async ({ page, pageErrors }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify({
        version: 2, name: 'r', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
        loopRegion: { start: 0, end: 6 }, tracks: [],
      }));
      sessionStorage.setItem('seeded', '1');
    }
  });
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api, { takes: 3 });
  await page.goto('/');
  await page.fill('#gen-prompt', 'Pad, Warm');
  await page.keyboard.press('Escape');

  const box = await page.locator('#timeline-canvas').boundingBox();
  await page.mouse.click(box.x + timeX(3), box.y + trackY(0), { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="generate-region"]');
  await page.fill('.dialog-input', '3');
  await page.keyboard.press('Enter');

  await expect.poll(() => gen.posts.length).toBe(1);
  // 6 s at 120 BPM = 3 bars: the smallest allowed bar count that covers it is 4.
  expect(gen.posts[0]).toMatchObject({ generator: 'rc_gradio', mode: 'variations', count: 3 });
  expect(gen.posts[0].params).toMatchObject({ bars: 4, prompt: 'Pad, Warm' });

  await expect.poll(async () => (await getState(page)).tracks[0]?.takes?.length || 0, { timeout: 10000 }).toBe(3);
  const track = (await getState(page)).tracks[0];
  expect(track.name).toBe('Pad');
  expect(track.takes.map((k) => k.clips[0].filename)).toEqual(['Loops/gen_take1.wav', 'Loops/gen_take2.wav', 'Loops/gen_take3.wav']);
  expect(track.clips).toHaveLength(1);
  expect(track.clips[0].filename).toBe('Loops/gen_take1.wav');
  expect(track.clips[0].startTime).toBe(0);
  expect(pageErrors).toEqual([]);
});

test('a section prompt on a marker generates that section as takes, the first comped in', async ({ page, pageErrors }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify({
        version: 2, name: 's', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
        markers: [{ id: 'v', time: 0, name: 'Verse', color: '#4dabf7' }, { id: 'c', time: 4, name: 'Chorus', color: '#e94560' }],
        tracks: [{ id: 't1', name: 'Keys', volume: 1, pan: 0, automation: [],
          clips: [{ id: 'k', filename: 'Loops/beat.wav', startTime: 0, offset: 0, duration: 2, loopCount: 4, meta: {} }] }],
      }));
      sessionStorage.setItem('seeded', '1');
    }
  });
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api, { takes: 2 });
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).markers?.length || 0).toBe(2);
  const box = await page.locator('#timeline-canvas').boundingBox();
  const markerMenu = async () => {
    await page.mouse.click(box.x + timeX(0) + 6, box.y + 7, { button: 'right' }); // the Verse flag
    await expect(page.locator('#ctx-marker-title')).toHaveText('Verse');
  };

  await markerMenu();
  await expect(page.locator('#context-menu .ctx-item[data-action="section-generate"]')).toHaveClass(/disabled/);
  await page.click('#context-menu .ctx-item[data-action="section-prompt"]');
  await page.fill('.dialog-input', 'Rhodes Piano, Warm');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getState(page)).markers[0].prompt).toBe('Rhodes Piano, Warm');

  await markerMenu();
  await page.click('#context-menu .ctx-item[data-action="section-generate"]');
  await page.fill('.dialog-input', '2');
  await page.keyboard.press('Enter');
  await expect.poll(() => gen.posts.length).toBe(1);
  // The section's prompt, not the (empty) Generate panel's; 4 s at 120 BPM = 2 bars -> 4.
  expect(gen.posts[0]).toMatchObject({ mode: 'variations', count: 2 });
  expect(gen.posts[0].params).toMatchObject({ prompt: 'Rhodes Piano, Warm', bars: 4 });
  await expect.poll(async () => (await getState(page)).tracks.at(-1)?.takes?.length || 0, { timeout: 10000 }).toBe(2);
  const track = (await getState(page)).tracks.at(-1);
  expect(track.name).toBe('Verse');
  expect(track.clips[0].filename).toBe('Loops/gen_take1.wav');
  expect(pageErrors).toEqual([]);
});

test('the Prompt Guide for ACE Music is a song library: search, Use fills the form and an empty project', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  const gen = await mockGeneration(page, api);
  const field = (type, extra = {}) => ({ type, ...extra });
  const FLASH = {
    id: 'ace_music', name: 'ACE Music Flash', capabilities: ['song', 'variations'], available: true, reason: '',
    params_schema: { type: 'object', required: ['prompt'], properties: {
      prompt: field('string', { 'x-widget': 'prompt' }),
      lyrics: field('string', { title: 'Lyrics', 'x-widget': 'textarea' }),
      duration: field('number', { title: 'Length (s)', default: 60 }),
      bpm: field('integer', { 'x-project': 'bpm' }),
      key: field('string', { 'x-project': 'key' }),
      time_signature: field('string', { 'x-project': 'timeSignature' }),
    } },
  };
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [FLASH] }));
  await page.goto('/');
  await expect(page.locator('#gen-generator')).toHaveValue('ace_music');

  await page.click('#btn-gen-help');
  const guide = page.locator('.song-guide');
  await expect(guide).toContainText('Section tags alone do not change the form');
  await guide.getByRole('searchbox').fill('folk duet');
  await expect(guide.locator('.sg-card')).toHaveCount(1);
  await guide.getByRole('button', { name: 'Use Two Lanterns' }).click();

  await expect(guide).toHaveCount(0);
  await expect(page.locator('#gen-mode')).toHaveValue('song');
  await expect(page.locator('#gen-prompt')).toHaveValue(/Acoustic folk waltz duet/);
  await expect(page.locator('#gen-f-lyrics')).toHaveValue(/\[Final Chorus - Close Harmony/);
  await page.click('#btn-generate');
  await expect.poll(() => gen.posts.length).toBe(1);
  expect(gen.posts[0]).toMatchObject({ generator: 'ace_music', mode: 'song',
    params: { duration: 180, bpm: 100, key: 'D major', time_signature: '3/4' } });

  // The dice picks from the same library.
  await page.click('#btn-random-prompt');
  await expect(page.locator('#gen-prompt')).not.toHaveValue(/Acoustic folk waltz duet/);
  expect(pageErrors).toEqual([]);
});
