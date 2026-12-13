/**
 * Integration: the built page against the real backend (integration_server.py), no mocks.
 * The tests share one server and run in order; each uses its own names so the order
 * doesn't matter for the assertions.
 */
import { test, expect, dragClipToTimeline, trackY, timeX } from '../fixtures.js';

const PAD = 'Loops/integration_pad_120bpm.wav';
const PULSE = 'Loops/integration_pulse_120bpm.wav';
const BELL = 'One_Shots/integration_bell.wav';
const row = (page, f) => page.locator(`#clip-list li.clip-row[data-filename="${f}"]`);

test('health, version and the real clip list (names, folders, durations)', async ({ page, request, pageErrors }) => {
  const health = await (await request.get('/api/health')).json();
  expect(health.status).toBe('ok');
  await page.goto('/');
  await expect(page.locator('#clip-list li.clip-row')).toHaveCount(3);
  await expect(row(page, PAD)).toHaveAttribute('title', /integration_pad_120bpm\.wav\nFolder: Loops\n2\.00s/);
  await expect(row(page, BELL)).toHaveAttribute('title', /Folder: One_Shots\n1\.00s/);
  await expect(page.locator('.toast', { hasText: 'Reload the page' })).toHaveCount(0);
  await page.keyboard.press('h');
  await expect(page.locator('.help-version')).toContainText(health.version);
  expect(pageErrors).toEqual([]);
});

test('drop a clip, save with a name, list with the date, load it back', async ({ page, request, pageErrors }) => {
  await page.goto('/');
  await expect(page.locator('#clip-list li.clip-row')).toHaveCount(3);
  await dragClipToTimeline(page, PAD, timeX(0.5), trackY(0));
  await expect(page.locator('#project-dirty')).toBeVisible();

  await page.keyboard.press('Control+s');
  await page.fill('.dialog-input', 'Integration Song');
  await page.keyboard.press('Enter');
  await expect(page.locator('#project-dirty')).toBeHidden();
  const saved = await (await request.get('/api/project/Integration%20Song')).json();
  expect(saved.version).toBe(2);
  expect(saved.tracks[0].clips[0]).toMatchObject({ filename: PAD, duration: 2 });

  // The list the Load dialog shows comes with dates (GET /api/project?details=true).
  const details = await (await request.get('/api/project?details=true')).json();
  expect(details.find((p) => p.name === 'Integration Song')).toMatchObject({ modified: expect.any(Number), size: expect.any(Number) });

  await page.click('#btn-new');
  await expect(page.locator('#project-name')).toHaveText('Untitled');
  await page.click('#btn-load');
  const item = page.locator('.dialog-list-item', { hasText: 'Integration Song ·' });
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.locator('#project-name')).toHaveText('Integration Song');
  await expect(page.locator('#project-dirty')).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test('export the mix: a real WAV with loudness figures', async ({ page, pageErrors }) => {
  await page.goto('/');
  await expect(page.locator('#clip-list li.clip-row')).toHaveCount(3);
  await dragClipToTimeline(page, PULSE, timeX(0.5), trackY(0));
  await expect(page.locator('#project-dirty')).toBeVisible();
  await page.click('#btn-export');
  await page.check('#export-fmt-wav');
  await page.fill('#export-name', 'integration mix');
  const download = page.waitForEvent('download');
  await page.locator('#export-name').press('Enter');
  const file = await download;
  expect(file.suggestedFilename()).toBe('integration mix.wav');
  const bytes = await (await import('node:fs')).promises.readFile(await file.path());
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  expect(bytes.length).toBeGreaterThan(44100 * 2 * 3 * 2); // 2.5 s of 24-bit stereo (the dialog's default depth)
  await expect(page.locator('.export-dialog .export-status')).toHaveText(/Exported integration mix\.wav: -?\d+\.\d LUFS · peak -?\d+\.\d dBTP/);
  expect(pageErrors).toEqual([]);
});

test('star a take, delete it into the real trash, Undo brings it back starred', async ({ page, request, pageErrors }) => {
  await page.goto('/');
  const bell = row(page, BELL);
  await expect(bell).toBeVisible();
  await bell.locator('.clip-star').click();
  await expect(bell).toHaveClass(/starred/);
  await page.reload();
  await expect(row(page, BELL)).toHaveClass(/starred/); // stored on the server

  await row(page, BELL).hover();
  await row(page, BELL).locator('.clip-delete').click();
  await page.click('.dialog-box .dialog-ok');
  await expect(row(page, BELL)).toHaveCount(0);
  let listed = (await (await request.get('/api/clips')).json()).map((c) => c.filename);
  expect(listed).not.toContain(BELL);

  await page.click('.toast .toast-action:has-text("Undo")');
  await expect(row(page, BELL)).toHaveCount(1);
  await expect(row(page, BELL)).toHaveClass(/starred/); // the star came back with it
  listed = (await (await request.get('/api/clips')).json()).map((c) => c.filename);
  expect(listed).toContain(BELL);
  expect(pageErrors).toEqual([]);
});

test('import an audio file from the computer: stored under Imported/ and listed', async ({ page, request, pageErrors }) => {
  await page.goto('/');
  await expect(row(page, PAD)).toBeVisible();
  const wav = await (await request.get(`/api/clips/${PAD}`)).body();
  await page.keyboard.press('Control+k');
  await page.fill('.palette-input', 'import audio files');
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (await chooser).setFiles({ name: 'my take.wav', mimeType: 'audio/wav', buffer: wav });
  await expect(row(page, 'Imported/my take.wav')).toBeVisible();
  const listed = (await (await request.get('/api/clips')).json()).map((c) => c.filename);
  expect(listed).toContain('Imported/my take.wav');
  expect(pageErrors).toEqual([]);
});

test('bounce a track: a real float WAV under Bounced/, listed in the library', async ({ page, request, pageErrors }) => {
  await page.goto('/');
  await expect(row(page, PAD)).toBeVisible();
  await dragClipToTimeline(page, PAD, timeX(0.5), trackY(0));
  await expect(page.locator('#project-dirty')).toBeVisible();
  const box = await page.locator('#timeline-canvas').boundingBox();
  await page.mouse.click(box.x + 60, box.y + trackY(0) - 30, { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="track-bounce"]');
  await expect(page.locator('.toast', { hasText: /Bounce track: Bounced\// })).toBeVisible();
  const listed = (await (await request.get('/api/clips')).json()).filter((c) => c.folder === 'Bounced');
  expect(listed).toHaveLength(1);
  expect(listed[0].duration).toBeCloseTo(2, 2);
  await expect(row(page, listed[0].filename)).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('record from the (fake) microphone: the built page imports a real WAV and places it', async ({ page, context, request, pageErrors }) => {
  await context.grantPermissions(['microphone']);
  await page.goto('/');
  await expect(row(page, PAD)).toBeVisible();
  await page.click('#btn-rec');
  await expect(page.locator('#btn-rec')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(1500);
  await page.click('#btn-rec');
  await expect(page.locator('.toast', { hasText: /Recorded \d+\.\d s/ })).toBeVisible();
  const recs = (await (await request.get('/api/clips')).json()).filter((c) => /^Imported\/Recording \d{14}\.wav$/.test(c.filename));
  expect(recs).toHaveLength(1);
  expect(recs[0].duration).toBeGreaterThan(1);
  expect(pageErrors).toEqual([]);
});
