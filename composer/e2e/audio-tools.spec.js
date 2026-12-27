/**
 * Audio tools (Session 3): badges, Match Project Tempo, Split to Stems, jobs panel.
 * The backend is mocked; these check the composer side of each flow.
 */
import {
  test, expect, mockApi, dragClipToTimeline, getState, getHistory, trackY, timeX, openSubmenu,
} from './fixtures.js';

const META = { 'Loops/beat.wav': { bpm: 120, bpmSource: 'beats+loop', key: 'A minor', keyConfidence: 0.8, lufs: -12 } };

/** mockApi plus clip meta, /api/stretch, /api/stems and /api/jobs (registered later = matched first). */
async function mockAudioTools(page) {
  const api = await mockApi(page, { clips: ['Loops/beat.wav'] });
  api.requests = [];
  api.jobs = {};
  await page.route('**/api/clips', (route) => route.fulfill({
    json: api.clips.map((f) => ({
      filename: f, name: f.split('/').pop(), folder: f.split('/').slice(0, -1).join('/'),
      duration: 2, sampleRate: 44100, modified: 0, meta: META[f] || {},
    })),
  }));
  await page.route('**/api/stretch', async (route) => {
    const body = JSON.parse(route.request().postData());
    api.requests.push({ path: 'stretch', body });
    const out = `Stretched/${body.filename.replace(/\.wav$/, '')}_${body.target_bpm}bpm.wav`;
    api.clips.push(out);
    return route.fulfill({ json: { output_filename: out, engine: 'signalsmith', rate: body.target_bpm / body.original_bpm, duration: 2, cached: false } });
  });
  await page.route('**/api/stems/presets', (route) => route.fulfill({
    json: [
      { id: 'vocals', label: 'Vocals + instrumental', stems: ['vocals', 'instrumental'], engine: 'demucs', available: true },
      { id: '4stem', label: '4 stems: drums, bass, other, vocals', stems: ['drums', 'bass', 'other', 'vocals'], engine: 'demucs', available: true },
      { id: 'vocals-roformer', label: 'BS-RoFormer', stems: ['vocals', 'instrumental'], engine: 'audio-separator', available: false },
    ],
  }));
  await page.route('**/api/stems', async (route) => {
    const body = JSON.parse(route.request().postData());
    api.requests.push({ path: 'stems', body });
    const names = ['drums', 'bass', 'other', 'vocals'];
    const stems = names.map((n) => ({ name: n, filename: `Stems/Loops__beat/4stem/${n}.wav` }));
    stems.forEach((s) => api.clips.push(s.filename));
    api.jobs.j1 = { id: 'j1', kind: 'stems', state: 'running', progress: 0.4, message: 'Separating', result: null, error: null };
    api.finishJob = () => Object.assign(api.jobs.j1, {
      state: 'done', progress: 1, result: { source: body.filename, preset: '4stem', stems, cached: false },
    });
    return route.fulfill({ status: 202, json: { status: 'queued', job: api.jobs.j1 } });
  });
  await page.route('**/api/jobs**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/jobs') return route.fulfill({ json: Object.values(api.jobs) });
    const job = api.jobs[path.split('/')[3]];
    return job ? route.fulfill({ json: job }) : route.fulfill({ status: 404, json: { detail: 'Job not found' } });
  });
  return api;
}

async function selectAndOpenMenu(page, t, track) {
  const canvas = page.locator('#timeline-canvas');
  const box = await canvas.boundingBox();
  await page.mouse.click(box.x + timeX(t), box.y + trackY(track));
  await page.mouse.click(box.x + timeX(t), box.y + trackY(track), { button: 'right' });
  await expect(page.locator('#context-menu')).toHaveClass(/visible/);
}

test('library badges warn against the project tempo and key', async ({ page, pageErrors }) => {
  await mockAudioTools(page);
  await page.goto('/');
  const badges = page.locator('#clip-list li .clip-badge');
  await expect(badges).toHaveText(['120', 'Am']);
  // Project defaults: 120 BPM, no key -> nothing warns.
  await expect(badges.nth(0)).not.toHaveClass(/warn/);
  await expect(badges.nth(1)).not.toHaveClass(/warn/);
  // C minor: Am is not its pitch set -> key warns, tempo doesn't.
  await page.selectOption('#select-key-note', 'C');
  await expect(badges.nth(1)).toHaveClass(/warn/);
  await page.selectOption('#select-key-scale', 'major');
  await expect(badges.nth(1)).not.toHaveClass(/warn/); // relative major
  await page.fill('#input-bpm', '128');
  await page.locator('#input-bpm').dispatchEvent('input');
  await expect(badges.nth(0)).toHaveClass(/warn/);
});

test('match project tempo swaps in the stretched render as one undo step', async ({ page, pageErrors }) => {
  const api = await mockAudioTools(page);
  await page.goto('/');
  await dragClipToTimeline(page, 'Loops/beat.wav', timeX(0.2), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  expect((await getState(page)).tracks[0].clips[0].meta).toMatchObject({ bpm: 120, key: 'A minor' });

  await page.fill('#input-bpm', '128');
  await page.locator('#input-bpm').dispatchEvent('input');
  await selectAndOpenMenu(page, 1, 0);
  await openSubmenu(page, 'tempo');
  await page.click('#context-menu .ctx-item:not(.ctx-parent):has-text("Match Project Tempo")');

  await expect.poll(async () => (await getState(page)).tracks[0]?.clips[0]?.filename).toBe('Stretched/Loops/beat_128bpm.wav');
  expect(api.requests.find((r) => r.path === 'stretch').body).toMatchObject({
    filename: 'Loops/beat.wav', original_bpm: 120, target_bpm: 128, semitones: 0,
  });
  const clip = (await getState(page)).tracks[0].clips[0];
  expect(clip.meta).toMatchObject({ bpm: 128, derivedFrom: 'Loops/beat.wav', sourceBpm: 120, semitones: 0, key: 'A minor' });
  expect(clip.startTime).toBe(0);
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Match project tempo']);

  await page.keyboard.press('Control+z');
  expect((await getState(page)).tracks[0].clips[0].filename).toBe('Loops/beat.wav');
});

test('split to stems adds aligned stem tracks and mutes the source', async ({ page, pageErrors }) => {
  const api = await mockAudioTools(page);
  await page.goto('/');
  await dragClipToTimeline(page, 'Loops/beat.wav', timeX(2.2), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);

  await selectAndOpenMenu(page, 3, 0);
  await openSubmenu(page, 'ai');
  await page.click('#context-menu .ctx-item:not(.ctx-parent):has-text("Split to Stems")');
  // Only installed presets are offered.
  await expect(page.locator('.dialog-list-item')).toHaveText(['Vocals + instrumental', '4 stems: drums, bass, other, vocals']);
  await page.click('.dialog-list-item:has-text("4 stems")');

  // The job shows in the jobs panel until it finishes (the widget polls GET /api/jobs/{id}).
  await expect(page.locator('#jobs-panel .job-row')).toHaveCount(1);
  await expect(page.locator('#jobs-panel .job-label')).toHaveText('Stems: beat');
  api.finishJob();
  await expect.poll(async () => (await getState(page)).tracks.length, { timeout: 10000 }).toBe(5);
  await expect(page.locator('#jobs-panel')).toBeHidden();

  const state = await getState(page);
  expect(state.tracks[0].mute).toBe(true);
  expect(state.tracks.slice(1).map((t) => t.name)).toEqual(['beat – drums', 'beat – bass', 'beat – other', 'beat – vocals']);
  const src = state.tracks[0].clips[0];
  for (const t of state.tracks.slice(1)) {
    expect(t.clips).toHaveLength(1);
    expect(t.clips[0]).toMatchObject({ startTime: src.startTime, offset: src.offset, duration: src.duration, loopCount: src.loopCount });
    expect(t.clips[0].meta.stemOf).toBe('Loops/beat.wav');
  }
  expect((await getHistory(page)).labels.slice(-1)).toEqual(['Split to stems']);
  await page.keyboard.press('Control+z');
  expect((await getState(page)).tracks).toHaveLength(1);
  expect((await getState(page)).tracks[0].mute).toBe(false);
});

test('export asks for a loudness target and shows the measured LUFS', async ({ page, pageErrors }) => {
  await mockAudioTools(page);
  let exportUrl = null;
  await page.route('**/api/export**', (route) => {
    exportUrl = new URL(route.request().url());
    return route.fulfill({
      body: Buffer.from('RIFF'), contentType: 'audio/wav',
      headers: { 'X-Musica1-LUFS': '-14.1', 'X-Musica1-True-Peak': '-1.0', 'Access-Control-Expose-Headers': 'X-Musica1-LUFS, X-Musica1-True-Peak' },
    });
  });
  await page.goto('/');
  await dragClipToTimeline(page, 'Loops/beat.wav', timeX(0.2), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  await page.click('#btn-export');
  await page.check('#export-fmt-wav');
  await page.selectOption('#export-loudness', '1'); // -14 LUFS
  await page.click('.export-dialog .dialog-ok');
  await expect(page.locator('.toast-success', { hasText: 'Mix exported as WAV (-14.1 LUFS · -1.0 dBTP)' })).toBeVisible();
  expect(exportUrl.searchParams.get('target_lufs')).toBe('-14');
  expect(exportUrl.searchParams.get('true_peak_limit_db')).toBe('-1');
  expect(exportUrl.searchParams.get('format')).toBe('wav');
});
