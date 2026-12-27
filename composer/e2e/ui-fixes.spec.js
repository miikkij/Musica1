import { test, expect, mockApi, getState, getHistory, makeWav, timeX, trackY } from './fixtures.js';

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

test('Shift+Enter or a double-click inserts a library clip at the playhead, without dragging', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  const pad = page.locator('#clip-list li[data-filename="pad.wav"]');
  const beat = page.locator('#clip-list li[data-filename="Loops/beat.wav"]');
  await expect(pad).toBeVisible();

  // Nothing selected: a new track at the playhead (0).
  await pad.focus();
  await page.keyboard.press('Shift+Enter');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  let state = await getState(page);
  expect(state.tracks[0].clips).toHaveLength(1);
  expect(state.tracks[0].clips[0]).toMatchObject({ filename: 'pad.wav', startTime: 0 });
  expect(await page.locator('.preview-btn.playing, .clip-row.previewing').count()).toBe(0); // no preview started

  // The inserted clip's track is now the selected one: the next insert lands there, at the playhead.
  await beat.dblclick({ position: { x: 60, y: 10 } });
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(2);
  state = await getState(page);
  expect(state.tracks).toHaveLength(1);
  expect(state.tracks[0].clips.map((c) => c.filename).sort()).toEqual(['Loops/beat.wav', 'pad.wav']);
  expect((await getHistory(page)).undoLabel).toBe('Add clip');
});

test('the palette lists the tempo/key tools and AI actions; Ctrl+Enter generates from the prompt', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  await page.keyboard.press('Control+k');
  const palette = page.locator('.palette');
  for (const id of ['analyze', 'match-tempo', 'match-tempo-all', 'transpose', 'stems', 'ai-song', 'ai-extend']) {
    await expect(palette.locator(`.palette-item[data-action="${id}"]`)).toHaveCount(1);
  }
  await expect(palette.locator('.palette-item[data-action="generate"] .palette-kbd')).toHaveText('Ctrl+Enter');
  await expect(palette.locator('.palette-item[data-action="match-tempo-all"]')).toHaveClass(/disabled/); // no clips yet
  await page.keyboard.press('Escape');
});

test('audio files dropped from the computer are imported and placed where they land', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  const uploads = [];
  await page.route('**/api/clips/import**', async (route) => {
    const url = new URL(route.request().url());
    uploads.push({ name: url.searchParams.get('name'), type: route.request().headers()['content-type'] });
    api.clips.push('Imported/hum.wav');
    return route.fulfill({ json: { filename: 'Imported/hum.wav', duration: 2, sampleRate: 44100 } });
  });
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);

  const box = await page.locator('#timeline-canvas').boundingBox();
  const wav = makeWav();
  const dt = await page.evaluateHandle((bytes) => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(bytes)], 'hum.wav', { type: 'audio/wav' }));
    d.items.add(new File(['not audio'], 'notes.txt', { type: 'text/plain' }));
    return d;
  }, [...wav]);
  const at = { clientX: box.x + timeX(2) + 2, clientY: box.y + trackY(0) }; // on the bar grid (snap)
  await page.dispatchEvent('#timeline-canvas', 'dragover', { dataTransfer: dt, ...at });
  await page.dispatchEvent('#timeline-canvas', 'drop', { dataTransfer: dt, ...at });

  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  expect(uploads).toEqual([{ name: 'hum.wav', type: 'audio/wav' }]); // the .txt was skipped
  const clip = (await getState(page)).tracks[0].clips[0];
  expect(clip.filename).toBe('Imported/hum.wav');
  expect(clip.startTime).toBe(2);
});

test('unsaved changes: "Save first" saves, then goes on; projects can be deleted', async ({ page, pageErrors }) => {
  const api = await mockApi(page, { projects: { Old: { version: 2, name: 'Old', tracks: [] } } });
  const deleted = [];
  await page.route('**/api/project/Old', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deleted.push('Old');
    delete api.projects.Old;
    return route.fulfill({ json: { status: 'deleted', name: 'Old' } });
  });
  await page.goto('/');
  const pad = page.locator('#clip-list li[data-filename="pad.wav"]');
  await pad.focus();
  await page.keyboard.press('Shift+Enter');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);

  await page.click('#btn-new');
  await page.click('.dialog-box button:has-text("Save first")');
  await page.fill('.dialog-input', 'kept');
  await page.keyboard.press('Enter');
  await expect.poll(() => api.puts.map((p) => p.name)).toEqual(['kept']);
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(0); // then New went on

  await page.keyboard.press('Control+k');
  await page.keyboard.type('delete a saved');
  await page.keyboard.press('Enter');
  await page.click('.dialog-list-item:has-text("Old")');
  await page.click('.dialog-box .dialog-ok:has-text("Delete")');
  await expect.poll(() => deleted).toEqual(['Old']);
});

test('files still uploading when New is pressed stay in the library, not in the new project', async ({ page, pageErrors }) => {
  const api = await mockApi(page);
  let release;
  const gate = new Promise((r) => { release = r; });
  await page.route('**/api/clips/import**', async (route) => {
    await gate; // the upload is slow
    api.clips.push('Imported/hum.wav');
    return route.fulfill({ json: { filename: 'Imported/hum.wav', duration: 2, sampleRate: 44100 } });
  });
  await page.goto('/');
  const box = await page.locator('#timeline-canvas').boundingBox();
  const dt = await page.evaluateHandle((bytes) => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(bytes)], 'hum.wav', { type: 'audio/wav' }));
    return d;
  }, [...makeWav()]);
  const at = { clientX: box.x + timeX(2) + 2, clientY: box.y + trackY(0) };
  await page.dispatchEvent('#timeline-canvas', 'drop', { dataTransfer: dt, ...at });
  await page.click('#btn-new'); // nothing to discard: no dialog
  release();
  await expect(page.locator('.toast', { hasText: 'were not placed' })).toBeVisible();
  expect((await getState(page)).tracks).toHaveLength(0);
});
