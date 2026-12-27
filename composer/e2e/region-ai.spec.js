import { test, expect, mockApi, getState, getHistory, getTransport, trackY, timeX, newProject, openSubmenu, makeWav } from './fixtures.js';

const ACE = {
  id: 'ace_step', name: 'ACE-Step 1.5', capabilities: ['add_part', 'extend', 'extract_stem', 'repaint', 'song'],
  available: true, reason: '',
  params_schema: { type: 'object', properties: { track: { type: 'string', enum: ['bass', 'drums'] } } },
};

const project = {
  version: 2, name: 'ai', bpm: 120, timeSignature: [4, 4], masterVolume: 1, loopRegion: { start: 0.5, end: 1.5 },
  generationOpts: {},
  tracks: [{
    id: 't1', name: 'Keys', color: '#e94560', volume: 1, pan: 0, mute: false, solo: false, automation: [],
    clips: [{ id: 'c1', filename: 'Loops/beat.wav', startTime: 0, offset: 0, duration: 2, loopCount: 1, meta: { prompt: 'rhodes' } }],
  }],
};

async function setup(page, { available = true } = {}) {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  const api = await mockApi(page);
  const gen = { posts: [], done: true, available };
  const down = { ...ACE, available: false, reason: 'ACE-Step API not running at http://127.0.0.1:8011' };
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [gen.available ? ACE : down] }));
  await page.route('**/api/generate', (route) => {
    gen.posts.push(JSON.parse(route.request().postData()));
    api.clips.push('ACE/Repaint/r.wav');
    return route.fulfill({ status: 202, json: { id: 'job1', job_id: 'job1', kind: 'generate', state: 'queued', progress: 0 } });
  });
  await page.route('**/api/jobs/job1', (route) => route.fulfill({ json: !gen.done
    ? { id: 'job1', kind: 'generate', state: 'running', progress: 0.5, message: 'Generating' }
    : {
    id: 'job1', kind: 'generate', state: 'done', progress: 1, message: 'Done',
    result: { files: ['ACE/Repaint/r.wav'], items: [{ filename: 'ACE/Repaint/r.wav', midi: null,
      meta: { generator: 'ace_step', mode: 'repaint', region: [0.5, 1.5] } }], meta: {} },
  } }));
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(1);
  return gen;
}

test('regenerate region: repaint job, result on a new track, only the original clip muted, one undo', async ({ page, pageErrors }) => {
  const gen = await setup(page);
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await openSubmenu(page, 'ai');
  const item = page.locator('#context-menu .ctx-item[data-kind="clip"][data-action="ai-repaint"]');
  await expect(item).toBeVisible();
  await expect(item).not.toHaveClass(/disabled/);
  await item.click();

  await expect(page.locator('.dialog-input')).toHaveValue('rhodes');   // defaults to the clip's prompt
  await page.fill('.dialog-input', 'brighter keys');
  await page.keyboard.press('Enter');

  await expect.poll(() => gen.posts.length).toBe(1);
  expect(gen.posts[0]).toMatchObject({
    generator: 'ace_step', mode: 'repaint',
    params: { prompt: 'brighter keys', region_start: 0.5, region_end: 1.5, bpm: 120, time_signature: '4/4',
      source: { start: 0, end: 2 } },
  });

  await expect.poll(async () => (await getState(page)).tracks.length, { timeout: 10000 }).toBe(2);
  const state = await getState(page);
  expect(state.tracks[0].mute).toBe(false);          // the rest of the track keeps playing
  expect(state.tracks[0].clips[0]).toMatchObject({ id: 'c1', mute: true });
  expect(state.tracks[1].name).toBe('Keys (regen)');
  expect(state.tracks[1].clips[0]).toMatchObject({ filename: 'ACE/Repaint/r.wav', startTime: 0.5, offset: 0.5, duration: 1 });
  expect((await getHistory(page)).undoLabel).toBe('AI: Regenerate region');

  await page.keyboard.press('Control+z');
  const undone = await getState(page);
  expect(undone.tracks).toHaveLength(1);
  expect(undone.tracks[0].mute).toBe(false);
  expect(undone.tracks[0].clips[0].mute).toBeUndefined();
});

test('AI actions are greyed out with the reason when no generator is available', async ({ page, pageErrors }) => {
  const gen = await setup(page, { available: false });
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await openSubmenu(page, 'ai');
  const item = page.locator('#context-menu .ctx-item[data-kind="clip"][data-action="ai-extend"]');
  await expect(item).toHaveClass(/disabled/);
  await expect(item).toHaveAttribute('title', /not running/);
  await item.click({ force: true }); // aria-disabled: Playwright would wait for it to be enabled
  expect(gen.posts).toHaveLength(0);

  // Empty timeline area: the timeline menu offers Full song draft (also greyed out).
  await page.keyboard.press('Escape'); // closes the AI submenu (focus is inside it)
  await page.keyboard.press('Escape'); // closes the menu
  await expect(page.locator('#context-menu')).not.toHaveClass(/visible/);
  await page.mouse.click(...(await canvasPoint(page, 1.0, 3)), { button: 'right' });
  await expect(page.locator('#context-menu .ctx-item[data-kind="timeline"][data-action="ai-song"]')).toBeVisible();
});

async function canvasPoint(page, t, trackIndex) {
  const box = await page.locator('#timeline-canvas').boundingBox();
  return [box.x + timeX(t), box.y + trackY(trackIndex)];
}

test('a result that finishes after New Project is not placed into the new project', async ({ page, pageErrors }) => {
  const gen = await setup(page);
  gen.done = false;
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await openSubmenu(page, 'ai');
  await page.click('#context-menu .ctx-item[data-kind="clip"][data-action="ai-repaint"]');
  await page.fill('.dialog-input', 'brighter');
  await page.keyboard.press('Enter');
  await expect.poll(() => gen.posts.length).toBe(1);

  // Start a new project while the job runs, then let the job finish.
  await newProject(page);
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(0);
  gen.done = true;

  await expect(page.locator('.toast', { hasText: 'project changed' })).toBeVisible({ timeout: 10000 });
  expect((await getState(page)).tracks).toHaveLength(0);
});

test('a generator that went away during the dialog is reported, not a crash', async ({ page, pageErrors }) => {
  const gen = await setup(page);
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await openSubmenu(page, 'ai');
  await page.click('#context-menu .ctx-item[data-kind="clip"][data-action="ai-repaint"]');
  gen.available = false;                       // ACE-Step stopped while the prompt dialog is open
  await page.fill('.dialog-input', 'brighter');
  await page.keyboard.press('Enter');
  await expect(page.locator('.toast', { hasText: 'not running' })).toBeVisible({ timeout: 5000 });
  expect(gen.posts).toHaveLength(0);
});

test('Mute Clip toggles one clip, undoably', async ({ page, pageErrors }) => {
  await setup(page);
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="clip-mute"]');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips[0]?.mute).toBe(true);
  expect((await getHistory(page)).undoLabel).toBe('Mute clip');
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await expect(page.locator('#context-menu .ctx-item[data-action="clip-mute"]')).toHaveText('Unmute Clip');
  await page.click('#context-menu .ctx-item[data-action="clip-mute"]');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips[0]?.mute).toBeUndefined();
});

test('a muted clip\'s waveform is dimmed with the clip', async ({ page, pageErrors }) => {
  await setup(page);
  // Brightness in the middle of the clip, where the (full-scale sine) waveform is drawn.
  const contrast = () => page.evaluate(({ x, y }) => {
    const c = document.getElementById('timeline-canvas');
    const k = c.width / c.getBoundingClientRect().width;
    const data = c.getContext('2d').getImageData(Math.round(x * k), Math.round(y * k), 5, 5).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
    return sum / (data.length / 4);
  }, { x: timeX(1.0), y: trackY(0) });
  await expect.poll(contrast).toBeGreaterThan(150); // peaks drawn
  const before = await contrast();
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="clip-mute"]');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips[0]?.mute).toBe(true);
  await expect.poll(contrast).toBeLessThan(before * 0.75); // ~0.6 dimmed; 1.0 when the waveform ignored it
  expect(pageErrors).toEqual([]);
});

test('rewrite a Flash song from the playhead: retake job, new take on its own track, original muted', async ({ page, pageErrors }) => {
  const session = 'a'.repeat(32);
  const flashProject = {
    ...project, loopRegion: null,
    tracks: [
      { ...project.tracks[0], clips: [{ id: 'c1', filename: 'ACE-Music/Songs/s.wav', startTime: 0, offset: 0, duration: 10, loopCount: 1,
        meta: { prompt: 'funk', aceMusicSession: session } }] },
      { ...project.tracks[0], id: 't2', name: 'Loop', clips: [{ id: 'c2', filename: 'Loops/beat.wav', startTime: 0, offset: 0, duration: 2, loopCount: 1 }] },
    ],
  };
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, flashProject);
  const api = await mockApi(page, { clips: ['ACE-Music/Songs/s.wav', 'Loops/beat.wav'] });
  const long = makeWav(10);
  await page.route(/\/api\/clips\/ACE-Music\/Songs\/(s|r)\.wav$/, (route) => route.fulfill({ body: long, contentType: 'audio/wav' }));
  const FLASH = { id: 'ace_music', name: 'ACE Music Flash', capabilities: ['retake', 'song', 'variations'], available: true,
    reason: '', state: 'ready', controls: ['stop'], params_schema: { type: 'object', properties: {} } };
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [FLASH] }));
  const posts = [];
  await page.route('**/api/generate', (route) => {
    posts.push(JSON.parse(route.request().postData()));
    api.clips.push('ACE-Music/Songs/r.wav');
    return route.fulfill({ status: 202, json: { id: 'job1', job_id: 'job1', kind: 'generate', state: 'queued', progress: 0 } });
  });
  await page.route('**/api/jobs/job1', (route) => route.fulfill({ json: {
    id: 'job1', kind: 'generate', state: 'done', progress: 1, message: 'Done',
    result: { files: ['ACE-Music/Songs/r.wav'], items: [{ filename: 'ACE-Music/Songs/r.wav', midi: null,
      meta: { generator: 'ace_music', mode: 'retake', retakeOf: session, keptSeconds: 4, aceMusicSession: 'b'.repeat(32) } }], meta: {} },
  } }));
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);

  // A clip that ACE Music didn't make: greyed out with the reason.
  await page.mouse.click(...(await canvasPoint(page, 1.0, 1)), { button: 'right' });
  await openSubmenu(page, 'ai');
  const item = page.locator('#context-menu .ctx-item[data-kind="clip"][data-action="ai-retake"]');
  await expect(item).toHaveClass(/disabled/);
  await expect(item).toHaveAttribute('title', /Only songs ACE Music Flash made/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // The Flash song: the playhead at 4 s (a click in Cursor mode), then the menu.
  await page.mouse.click(...(await canvasPoint(page, 4.0, 0)));
  await expect.poll(async () => (await getTransport(page)).playhead).toBeCloseTo(4, 1);
  await page.mouse.click(...(await canvasPoint(page, 4.0, 0)), { button: 'right' });
  await openSubmenu(page, 'ai');
  await expect(item).not.toHaveClass(/disabled/);
  await expect(item).toHaveAttribute('title', /up to 4\.\d s/);
  await item.click();

  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ generator: 'ace_music', mode: 'retake', params: { source_session: session, prompt: 'funk' } });
  expect(posts[0].params.keep_seconds).toBeCloseTo(4, 1);
  await expect.poll(async () => (await getState(page)).tracks.length, { timeout: 10000 }).toBe(3);
  const state = await getState(page);
  expect(state.tracks[0].clips[0]).toMatchObject({ id: 'c1', mute: true });
  const rewrite = state.tracks.find((t) => t.name === 'Keys (rewrite)');
  expect(rewrite.clips[0]).toMatchObject({ filename: 'ACE-Music/Songs/r.wav', startTime: 0, offset: 0, duration: 10 });
  expect((await getHistory(page)).undoLabel).toBe('AI: Rewrite from playhead');
});

test('edit a part of a Flash song: rewrite with new words, cut out; needs a new ACE Music', async ({ page, pageErrors }) => {
  const session = 'a'.repeat(32);
  const doc = structuredClone(project);
  doc.loopRegion = { start: 4, end: 6 };
  doc.tracks[0].clips[0] = { ...doc.tracks[0].clips[0], filename: 'ACE-Music/Songs/s.wav', duration: 10, meta: { prompt: 'funk', aceMusicSession: session } };
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, doc);
  const api = await mockApi(page, { clips: ['ACE-Music/Songs/s.wav'] });
  const long = makeWav(10);
  await page.route(/\/api\/clips\/ACE-Music\/Songs\/(s|e)\.wav$/, (route) => route.fulfill({ body: long, contentType: 'audio/wav' }));
  const FLASH = { id: 'ace_music', name: 'ACE Music Flash', capabilities: ['edit_part', 'song'], available: true,
    reason: '', state: 'ready', controls: ['stop'], features: { editPart: false }, params_schema: { type: 'object', properties: {} } };
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [FLASH] }));
  await page.route(`**/api/generators/ace_music/song/${session}`, (route) => route.fulfill({ json: {
    session, status: 'complete', prompt: 'funk', lyrics: '[Verse]\nold <b>line</b>\nnext line' } }));
  const posts = [];
  await page.route('**/api/generate', (route) => {
    posts.push(JSON.parse(route.request().postData()));
    api.clips.push('ACE-Music/Songs/e.wav');
    return route.fulfill({ status: 202, json: { id: 'job1', job_id: 'job1', kind: 'generate', state: 'queued', progress: 0 } });
  });
  await page.route('**/api/jobs/job1', (route) => route.fulfill({ json: {
    id: 'job1', kind: 'generate', state: 'done', progress: 1, message: 'Done',
    result: { files: ['ACE-Music/Songs/e.wav'], items: [{ filename: 'ACE-Music/Songs/e.wav', midi: null,
      meta: { generator: 'ace_music', mode: 'edit_part', editOf: session, aceMusicSession: 'b'.repeat(32) } }], meta: {} },
  } }));
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  const item = page.locator('#context-menu .ctx-item[data-kind="clip"][data-action="ai-edit-part"]');
  const openMenu = async () => {
    await page.mouse.click(...(await canvasPoint(page, 2.0, 0)), { button: 'right' });
    await openSubmenu(page, 'ai');
  };

  await openMenu();   // an ACE Music that can't: greyed out with the reason
  await expect(item).toHaveClass(/disabled/);
  await expect(item).toHaveAttribute('title', /0\.4\.1 or later/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  FLASH.features = { editPart: true };
  await openMenu();
  await expect(item).not.toHaveClass(/disabled/);
  await item.click();

  const op = page.locator('#ai-edit-op');
  await expect(op).toHaveValue('rewrite');
  await expect(op.locator('option').first()).toHaveText('Write 0:04.0 – 0:06.0 again');
  await expect(page.locator('#ai-edit-length')).toHaveValue('2');
  await expect(page.locator('#ai-edit-lyrics')).toHaveValue('[Verse]\nold <b>line</b>\nnext line');
  await op.selectOption('cut');
  await expect(page.locator('#ai-edit-lyrics')).toBeHidden();
  await op.selectOption('rewrite');
  await page.fill('#ai-edit-lyrics', '');   // the rest of the song needs its words: the dialog stays open
  await page.click('.dialog-ok');
  await expect(op).toBeVisible();
  expect(posts).toHaveLength(0);
  await page.fill('#ai-edit-lyrics', '[Verse]\nnew line\nnext line');
  await page.click('.dialog-ok');

  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ generator: 'ace_music', mode: 'edit_part', params: {
    source_session: session, part_start: 4, part_end: 6, prompt: 'funk', lyrics: '[Verse]\nnew line\nnext line' } });
  expect(posts[0].params.part_length).toBeUndefined();
  await expect.poll(async () => (await getState(page)).tracks.length, { timeout: 10000 }).toBe(2);
  let state = await getState(page);
  expect(state.tracks[0].clips[0]).toMatchObject({ id: 'c1', mute: true });
  expect(state.tracks.find((t) => t.name === 'Keys (edit)').clips[0]).toMatchObject({ filename: 'ACE-Music/Songs/e.wav', startTime: 0, offset: 0, duration: 10 });
  expect((await getHistory(page)).undoLabel).toBe('AI: Edit part of song');

  await openMenu();   // cut the same part out of the original: no words, 2 s shorter
  await item.click();
  await op.selectOption('cut');
  await page.click('.dialog-ok');
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1].params).toMatchObject({ part_start: 4, part_end: 6, part_length: 0 });
  expect(posts[1].params.lyrics).toBeUndefined();
  await expect.poll(async () => (await getState(page)).tracks.length, { timeout: 10000 }).toBe(3);
  state = await getState(page);
  expect(state.tracks[2].clips[0].duration).toBeCloseTo(8, 3);
  expect(pageErrors).toEqual([]);
});

test('cover any clip when ACE Music reports SheetSage2: greyed out without it, transcribed cover with it', async ({ page, pageErrors }) => {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, { ...project, loopRegion: null });
  const api = await mockApi(page, { clips: ['Loops/beat.wav'] });
  const FLASH = { id: 'ace_music', name: 'ACE Music Flash', capabilities: ['cover', 'song'], available: true,
    reason: '', state: 'ready', controls: ['stop'], features: { coverAny: false }, params_schema: { type: 'object', properties: {} } };
  await page.route('**/api/generators*', (route) => route.fulfill({ json: [FLASH] }));
  const posts = [];
  await page.route('**/api/generate', (route) => {
    posts.push(JSON.parse(route.request().postData()));
    api.clips.push('ACE-Music/Songs/cover.wav');
    return route.fulfill({ status: 202, json: { id: 'job1', job_id: 'job1', kind: 'generate', state: 'queued', progress: 0 } });
  });
  await page.route('**/api/jobs/job1', (route) => route.fulfill({ json: {
    id: 'job1', kind: 'generate', state: 'done', progress: 1, message: 'Done',
    result: { files: ['ACE-Music/Songs/cover.wav'], items: [{ filename: 'ACE-Music/Songs/cover.wav', midi: null,
      meta: { generator: 'ace_music', mode: 'cover', coverOf: 'Loops/beat.wav', coverScore: 'sheetsage2' } }], meta: {} },
  } }));
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  const item = page.locator('#context-menu .ctx-item[data-kind="clip"][data-action="ai-cover"]');

  // Without SheetSage2 a loop has no score: greyed out, and the reason says how to get it.
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await openSubmenu(page, 'ai');
  await expect(item).toHaveClass(/disabled/);
  await expect(item).toHaveAttribute('title', /SheetSage2/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  FLASH.features = { coverAny: true };
  await page.mouse.click(...(await canvasPoint(page, 1.0, 0)), { button: 'right' });
  await openSubmenu(page, 'ai');
  await expect(item).not.toHaveClass(/disabled/);
  await expect(item).toHaveAttribute('title', /SheetSage2 writes the score first/);
  await item.click();
  await page.fill('.dialog-input', 'bossa nova trio');
  await page.keyboard.press('Enter');

  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ generator: 'ace_music', mode: 'cover', params: { prompt: 'bossa nova trio', source_clip: 'Loops/beat.wav' } });
  expect(posts[0].params.source_session).toBeUndefined();
  await expect.poll(async () => (await getState(page)).tracks.length, { timeout: 10000 }).toBe(2);
  const state = await getState(page);
  expect(state.tracks[0].clips[0]).toMatchObject({ id: 'c1', mute: true });
  expect(state.tracks.find((t) => t.name === 'Keys (cover)').clips[0]).toMatchObject({ filename: 'ACE-Music/Songs/cover.wav', startTime: 0, offset: 0 });
  expect((await getHistory(page)).undoLabel).toBe('AI: Cover');
  expect(pageErrors).toEqual([]);
});
