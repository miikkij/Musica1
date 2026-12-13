import {
  test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX,
} from './fixtures.js';

async function setup(page) {
  await mockApi(page);
  const exports = [];
  await page.route('**/api/export**', (route) => {
    const req = route.request();
    exports.push({ url: new URL(req.url()), body: JSON.parse(req.postData()) });
    return route.fulfill({
      body: Buffer.from('ID3'), contentType: 'audio/mpeg',
      headers: { 'X-Musica1-LUFS': '-16.0', 'X-Musica1-True-Peak': '-1.0', 'Access-Control-Expose-Headers': 'X-Musica1-LUFS, X-Musica1-True-Peak' },
    });
  });
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await dragClipToTimeline(page, 'pad.wav', timeX(2) + 4, trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  return exports;
}

test('one export dialog: format, loudness, section range and file name in a single request', async ({ page, pageErrors }) => {
  const exports = await setup(page);
  const box = await page.locator('#timeline-canvas').boundingBox();
  // A marker at 2 s: its section runs to the end of the clip (4 s).
  await page.mouse.click(box.x + timeX(2) + 2, box.y + 30, { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="marker-add"]');
  await page.click('.dialog-chip:has-text("Chorus")');
  await page.keyboard.press('Enter');

  await page.click('#btn-export');
  const dlg = page.locator('.export-dialog');
  await expect(dlg).toBeVisible();
  await expect(page.locator('#export-range option')).toHaveText(['Whole song', 'Section: Chorus (0:02–0:04)']);
  await expect(page.locator('#export-name')).toHaveValue('mix'); // Untitled project
  await page.check('#export-fmt-mp3');
  await page.selectOption('#export-loudness', '2'); // -16 LUFS
  await page.selectOption('#export-range', { label: 'Section: Chorus (0:02–0:04)' });
  await page.fill('#export-name', 'final cut');
  const download = page.waitForEvent('download');
  await page.locator('#export-name').press('Enter'); // Enter exports

  expect((await download).suggestedFilename()).toBe('final cut.mp3');
  await expect(dlg.locator('.export-status')).toHaveText('Exported final cut.mp3: -16.0 LUFS · peak -1.0 dBTP');
  expect(exports).toHaveLength(1);
  const q = exports[0].url.searchParams;
  expect(Object.fromEntries(q)).toEqual({ format: 'mp3', target_lufs: '-16', true_peak_limit_db: '-1', start: '2', end: '4' });
  expect(exports[0].body.version).toBe(2);
  expect(exports[0].body.tracks[0].clips[0].filename).toBe('pad.wav');
  expect(exports[0].body.markers.map((m) => m.name)).toEqual(['Chorus']);

  // Escape closes; the choices are remembered for next time.
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await page.click('#btn-export');
  await expect(page.locator('#export-fmt-mp3')).toBeChecked();
  await expect(page.locator('#export-loudness')).toHaveValue('2');
  await page.click('.export-dialog .dialog-cancel');
  await expect(dlg).toHaveCount(0);
});

test('the export dialog offers the loop region and defaults the file name to the project name', async ({ page, pageErrors }) => {
  const exports = await setup(page);
  await page.keyboard.press('3'); // Select mode: draw a loop region 2..4 s
  const box = await page.locator('#timeline-canvas').boundingBox();
  await page.mouse.move(box.x + timeX(2), box.y + trackY(0));
  await page.mouse.down();
  await page.mouse.move(box.x + timeX(4), box.y + trackY(0), { steps: 5 });
  await page.mouse.up();
  await page.click('#project-name');
  await page.fill('.dialog-input', 'demo');
  await page.keyboard.press('Enter');

  await page.click('#btn-export');
  await expect(page.locator('#export-name')).toHaveValue('demo');
  await page.selectOption('#export-range', 'loop');
  await page.check('#export-fmt-wav');
  await page.selectOption('#export-loudness', '0');
  await page.click('.export-dialog .dialog-ok');
  await expect.poll(() => exports.length).toBe(1);
  expect(Object.fromEntries(exports[0].url.searchParams)).toEqual({ format: 'wav', subtype: 'PCM_24', start: '2', end: '4' });
});

test('one file per track: a request per heard track, named after it, no loudness target', async ({ page, pageErrors }) => {
  const exports = await setup(page);
  await dragClipToTimeline(page, 'Loops/beat.wav', timeX(0) + 4, trackY(1));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);

  await page.click('#btn-export');
  await page.selectOption('#export-loudness', '2');
  await page.selectOption('#export-files', 'tracks');
  await expect(page.locator('#export-loudness')).toBeDisabled();
  await page.fill('#export-name', 'song');
  const downloads = [];
  page.on('download', (d) => downloads.push(d.suggestedFilename()));
  await page.click('.export-dialog .dialog-ok');
  await expect(page.locator('.export-status')).toHaveText(/Exported 2 track file/);
  expect(exports).toHaveLength(2);
  for (const e of exports) {
    expect(e.body.tracks).toHaveLength(1);
    expect(e.url.searchParams.get('target_lufs')).toBeNull();
    expect(e.url.searchParams.get('limit')).toBe('false');       // stems add up to the mix
  }
  const names = (await getState(page)).tracks.map((t) => t.name);
  await expect.poll(() => downloads.length).toBe(2);
  expect(downloads).toEqual(names.map((n) => `song - ${n}.wav`));
});
