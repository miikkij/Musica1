/**
 * Clip library and sidebar: search + filter chips, previews, resizable/collapsible sidebar.
 * The backend is mocked (fixtures.js); clip meta comes from a /api/clips override.
 */
import {
  test, expect, mockApi, dragClipToTimeline, getState, getTransport, trackY, timeX,
} from './fixtures.js';

const META = {
  'Loops/20261009_181953_rhodes_piano_warm_a343ff7d.wav': { bpm: 128, key: 'F minor', keyConfidence: 0.8 },
  'Loops/pluck_bright_C_major_8_bars_120BPM_-1.wav': { bpm: 120, key: 'C major', keyConfidence: 0.7 },
  'One_Shots/20261009_182000_bell_bright_f5c91908.wav': { key: 'G# major', keyConfidence: 0.6 },
  'ACE/Songs/20261009_184946_synthwave_driving_bass_warm_pads.wav': { bpm: 64, key: 'A minor', keyConfidence: 0.9 },
  'Stems/Loops__beat/4stem/drums.wav': {},
};

/** mockApi with the clips above (+ meta); registered later = matched first. */
export async function mockLibrary(page, clips = Object.keys(META)) {
  const api = await mockApi(page, { clips });
  await page.route('**/api/clips', (route) => route.fulfill({
    json: api.clips.map((f, i) => ({
      filename: f, name: f.split('/').pop(), folder: f.split('/').slice(0, -1).join('/'),
      duration: 2, sampleRate: 44100, modified: 1000 + i, meta: META[f] || {},
    })),
  }));
  return api;
}

const rows = (page) => page.locator('#clip-list li.clip-row');
const chip = (page, name) => page.locator('#clip-chips .lib-chip', { hasText: name });

test('search and filter chips narrow the library, and persist across reloads', async ({ page, pageErrors }) => {
  await mockLibrary(page);
  await page.goto('/');
  await expect(rows(page)).toHaveCount(5);
  await expect(page.locator('#clip-count')).toHaveText('5 clips');
  // Short display names in the rows; the full file name is in the tooltip.
  const rhodes = page.locator('#clip-list li[data-filename="Loops/20261009_181953_rhodes_piano_warm_a343ff7d.wav"]');
  await expect(rhodes.locator('.clip-name')).toHaveText('Rhodes Piano Warm');
  await expect(rhodes).toHaveAttribute('title', /20261009_181953_rhodes_piano_warm_a343ff7d\.wav\nFolder: Loops\n2\.00s · 128 BPM · Fm/);

  // Multi-word AND search over name, filename and folder; case-insensitive.
  await page.fill('#clip-search', 'BRIGHT');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('#clip-count')).toHaveText('2 / 5');
  await page.fill('#clip-search', 'bright one_shots');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).locator('.clip-name')).toHaveText('Bell Bright');
  await page.fill('#clip-search', 'nothing matches this');
  await expect(page.locator('#clip-list .clip-list-msg')).toContainText('No clips match');
  // Esc clears the search.
  await page.press('#clip-search', 'Escape');
  await expect(page.locator('#clip-search')).toHaveValue('');
  await expect(rows(page)).toHaveCount(5);

  // Folder chips are exclusive.
  await chip(page, 'Loops').click();
  await expect(chip(page, 'Loops')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page)).toHaveCount(2);
  await chip(page, 'ACE').click();
  await expect(rows(page)).toHaveCount(1);
  await chip(page, 'Stems').click();
  await expect(rows(page).locator('.clip-name')).toHaveText('Drums');
  await chip(page, 'All').click();
  await expect(rows(page)).toHaveCount(5);

  // Fits tempo: 128 BPM project -> 128 and the half-time 64.
  await page.fill('#input-bpm', '128');
  await chip(page, 'Fits tempo').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('#clip-count')).toHaveText('2 / 5');

  // Fits key: disabled until the project has a key; F minor fits Fm and its relative Ab (G#).
  await expect(chip(page, 'Fits key')).toBeDisabled();
  await chip(page, 'Fits tempo').click();
  await page.selectOption('#select-key-note', 'F');
  await expect(chip(page, 'Fits key')).toBeEnabled();
  await chip(page, 'Fits key').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).locator('.clip-name')).toHaveText(['Bell Bright', 'Rhodes Piano Warm']);

  // Search + chips survive a reload.
  await chip(page, 'Loops').click();
  await page.fill('#clip-search', 'warm');
  await expect(rows(page)).toHaveCount(1);
  await page.waitForTimeout(200);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('composer_library_filter')));
  expect(stored).toEqual({ query: 'warm', folder: 'loops', fitsTempo: false, fitsKey: true });
  await page.reload();
  await expect(page.locator('#clip-search')).toHaveValue('warm');
  await expect(chip(page, 'Loops')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page)).toHaveCount(1);
  await expect(page.locator('#clip-count')).toHaveText('1 / 5');
});

test('preview: one clip at a time, progress, loop toggle, stops on drag and on timeline Play', async ({ page, pageErrors }) => {
  const files = ['Loops/20261009_181953_rhodes_piano_warm_a343ff7d.wav', 'Loops/pluck_bright_C_major_8_bars_120BPM_-1.wav', 'Loops/missing.wav'];
  await mockLibrary(page, files);
  await page.route('**/api/clips/Loops/missing.wav', (route) => route.fulfill({ status: 404, json: { detail: 'Clip not found' } }));
  await page.goto('/');
  const rhodes = page.locator(`#clip-list li[data-filename="${files[0]}"]`);
  const pluck = page.locator(`#clip-list li[data-filename="${files[1]}"]`);
  await expect(rhodes).toBeVisible();

  // The button appears on hover and toggles the preview.
  await rhodes.hover();
  await expect(rhodes.locator('.clip-play')).toHaveAttribute('aria-label', 'Preview Rhodes Piano Warm');
  await rhodes.locator('.clip-play').click();
  await expect(rhodes).toHaveClass(/previewing/);
  await expect(rhodes.locator('.clip-play')).toHaveText('■');
  await expect(rhodes.locator('.clip-play')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => parseFloat(await rhodes.locator('.clip-progress-fill').evaluate((e) => e.style.width) || '0'))
    .toBeGreaterThan(0);

  // Starting another stops the first.
  await pluck.hover();
  await pluck.locator('.clip-play').click();
  await expect(pluck).toHaveClass(/previewing/);
  await expect(rhodes).not.toHaveClass(/previewing/);
  await pluck.locator('.clip-play').click();
  await expect(pluck).not.toHaveClass(/previewing/);
  await expect(page.locator('#clip-list li.previewing')).toHaveCount(0);

  // Keyboard: Enter on the focused row toggles.
  await rhodes.focus();
  await page.keyboard.press('Enter');
  await expect(rhodes).toHaveClass(/previewing/);
  await page.keyboard.press('Enter');
  await expect(rhodes).not.toHaveClass(/previewing/);

  // With Loop on, a 2 s clip keeps playing past its end.
  await page.check('#chk-preview-loop');
  expect(await page.evaluate(() => localStorage.getItem('composer_preview_loop'))).toBe('1');
  await rhodes.focus();
  await page.keyboard.press('Enter');
  await expect(rhodes).toHaveClass(/previewing/);
  await page.waitForTimeout(2600);
  await expect(rhodes).toHaveClass(/previewing/);

  // Dragging a clip to the timeline stops the preview.
  await dragClipToTimeline(page, files[1], timeX(0.1), trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  await expect(rhodes).not.toHaveClass(/previewing/);

  // Timeline Play (Space) stops a preview.
  await rhodes.focus();
  await page.keyboard.press('Enter');
  await expect(rhodes).toHaveClass(/previewing/);
  await page.keyboard.press(' ');
  await expect(rhodes).not.toHaveClass(/previewing/);
  await expect.poll(async () => (await getTransport(page)).playing).toBe(true);
  await page.click('#btn-stop');

  // A missing file: toast, nothing left playing.
  const missing = page.locator('#clip-list li[data-filename="Loops/missing.wav"]');
  await missing.hover();
  await missing.locator('.clip-play').click();
  await expect(page.locator('.toast-error')).toContainText(/Can't preview "Missing": the file is missing/);
  await expect(missing).not.toHaveClass(/previewing/);
});

test('sidebar: drag to resize, double-click resets, Ctrl+B collapses; persisted; timeline re-lays out', async ({ page, pageErrors }) => {
  await mockLibrary(page);
  await page.goto('/');
  const sidebar = page.locator('#sidebar');
  const handle = page.locator('#sidebar-resizer');
  const width = async (loc) => (await loc.boundingBox())?.width ?? 0;
  const canvasWidth = () => page.evaluate(() => document.getElementById('timeline-canvas').clientWidth);
  await expect(rows(page)).toHaveCount(5);
  expect(await width(sidebar)).toBe(280);
  const canvas0 = await canvasWidth();

  // Drag the handle 100 px right.
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 50, box.y + 200);
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + 200);
  await page.mouse.up();
  expect(await width(sidebar)).toBe(380);
  await expect.poll(canvasWidth).toBe(canvas0 - 100);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('composer_sidebar')))).toEqual({ width: 380, collapsed: false });

  // Clamped to 440; keyboard resizing on the focused handle.
  const box2 = await handle.boundingBox();
  await page.mouse.move(box2.x + 2, box2.y + 200);
  await page.mouse.down();
  await page.mouse.move(box2.x + 400, box2.y + 200);
  await page.mouse.up();
  expect(await width(sidebar)).toBe(440);
  await handle.focus();
  await page.keyboard.press('ArrowLeft');
  expect(await width(sidebar)).toBe(430);
  await expect(handle).toHaveAttribute('aria-valuenow', '430');

  // Width survives a reload; double-click resets to 280.
  await page.reload();
  await expect(rows(page)).toHaveCount(5);
  expect(await width(sidebar)).toBe(430);
  await handle.dblclick();
  expect(await width(sidebar)).toBe(280);
  await expect.poll(canvasWidth).toBe(canvas0);

  // Ctrl+B collapses (the timeline takes the space), the slim tab re-opens.
  await page.locator('body').click({ position: { x: 700, y: 10 } });
  await page.keyboard.press('Control+b');
  await expect(sidebar).toBeHidden();
  await expect(page.locator('#btn-sidebar-open')).toBeVisible();
  await expect.poll(canvasWidth).toBeGreaterThan(canvas0 + 250);
  await page.reload();
  await expect(sidebar).toBeHidden();
  await page.click('#btn-sidebar-open');
  await expect(sidebar).toBeVisible();
  expect(await width(sidebar)).toBe(280);
  await expect.poll(canvasWidth).toBe(canvas0);
  // The « button collapses too; Ctrl+B also works while typing in the prompt.
  await page.click('#btn-sidebar-collapse');
  await expect(sidebar).toBeHidden();
  await page.keyboard.press('Control+b');
  await expect(sidebar).toBeVisible();
  await page.focus('#gen-prompt');
  await page.keyboard.press('Control+b');
  await expect(sidebar).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('composer_sidebar')))).toEqual({ width: 280, collapsed: true });
});
