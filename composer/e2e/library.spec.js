/**
 * Clip library and sidebar: search + filter chips, previews, resizable/collapsible sidebar.
 * The backend is mocked (fixtures.js); clip meta comes from a /api/clips override.
 */
import { test, expect, mockApi } from './fixtures.js';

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
