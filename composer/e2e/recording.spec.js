/**
 * Recording: ● Rec records the (fake) microphone while the project plays, imports the take
 * as a WAV and places it; into a take lane when clips already play there.
 */
import { test, expect, mockApi, getState, getHistory, getTransport } from './fixtures.js';

test('record a take onto a new track, then into a take lane of a busy track', async ({ page, context, pageErrors }) => {
  await context.grantPermissions(['microphone']);
  const api = await mockApi(page);
  const imports = [];
  await page.route('**/api/clips/import**', async (route) => {
    const name = new URL(route.request().url()).searchParams.get('name');
    const body = route.request().postDataBuffer();
    imports.push({ name, bytes: body.length, riff: body.subarray(0, 4).toString() });
    const filename = `Imported/rec${imports.length}.wav`;
    api.clips.push(filename);
    return route.fulfill({ json: { filename, duration: 1, sampleRate: 48000 } });
  });
  await page.goto('/');

  await page.click('#btn-rec');
  await expect(page.locator('#btn-rec')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await getTransport(page)).playing).toBe(true);
  await page.waitForTimeout(1200);
  // An empty project keeps playing while recording (no auto-stop at the end of the content).
  const tr = await getTransport(page);
  expect(tr.playing).toBe(true);
  expect(tr.playhead).toBeGreaterThan(0.5);
  await page.keyboard.press('Alt+r');
  await expect(page.locator('#btn-rec')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  expect(imports[0].name).toMatch(/^Recording \d{14}\.wav$/);
  expect(imports[0].riff).toBe('RIFF');
  expect(imports[0].bytes).toBeGreaterThan(44 + 48000 * 4 * 0.5);
  let t = (await getState(page)).tracks[0];
  expect(t.name).toBe('Recording');
  expect(t.clips[0]).toMatchObject({ filename: 'Imported/rec1.wav', startTime: 0 });
  expect((await getHistory(page)).undoLabel).toBe('Record');

  // The track is selected now and busy at 0 s: the next take goes into a take lane.
  await page.keyboard.press('Home');
  await page.click('#btn-rec');
  await page.waitForTimeout(800);
  await page.click('#btn-rec');
  await expect.poll(async () => (await getState(page)).tracks[0]?.takes?.length || 0).toBe(1);
  t = (await getState(page)).tracks[0];
  expect(t.takes[0].clips[0].filename).toBe('Imported/rec2.wav');
  expect((await getHistory(page)).undoLabel).toBe('Record a take');
  expect(pageErrors).toEqual([]);
});
