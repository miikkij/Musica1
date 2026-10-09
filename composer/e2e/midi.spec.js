import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX, makeWav,
} from './fixtures.js';

const MID = readFileSync(fileURLToPath(new URL('../test/fixtures/chord-progression.mid', import.meta.url)));

test('Show MIDI opens a piano roll for a clip with MIDI, with a download link; clips without MIDI grey it out', async ({ page, pageErrors }) => {
  await mockApi(page);
  const wav = makeWav();
  await page.route('**/api/clips**', (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path === '/api/clips') {
      return route.fulfill({ json: [
        { filename: 'Loops/chords.wav', name: 'chords.wav', folder: 'Loops', duration: 2, sampleRate: 44100, modified: 1,
          midi: 'Loops/chords_basic_pitch.mid', meta: { bpm: 128 } },
        { filename: 'pad.wav', name: 'pad.wav', folder: '', duration: 2, sampleRate: 44100, modified: 0, midi: null },
      ] });
    }
    if (path === '/api/clips/Loops/chords_basic_pitch.mid') return route.fulfill({ body: MID, contentType: 'audio/midi' });
    return route.fulfill({ body: wav, contentType: 'audio/wav' });
  });
  await page.goto('/');
  await expect(page.locator('#clip-list li')).toHaveCount(2);
  await dragClipToTimeline(page, 'Loops/chords.wav', timeX(0.2), trackY(0));
  await dragClipToTimeline(page, 'pad.wav', timeX(0.2), trackY(1));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);
  expect((await getState(page)).tracks[0].clips[0].meta.midi).toBe('Loops/chords_basic_pitch.mid');
  const box = await page.locator('#timeline-canvas').boundingBox();

  // pad.wav has no MIDI: the item is greyed out with the reason.
  await page.mouse.click(box.x + timeX(1), box.y + trackY(1), { button: 'right' });
  const item = page.locator('#context-menu .ctx-item[data-action="show-midi"]');
  await expect(item).toHaveClass(/disabled/);
  await expect(item).toHaveAttribute('title', /no MIDI/);
  await page.keyboard.press('Escape');

  await page.mouse.click(box.x + timeX(1), box.y + trackY(0), { button: 'right' });
  await expect(item).not.toHaveClass(/disabled/);
  await item.click();
  const viewer = page.locator('.midi-viewer');
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.dialog-title')).toHaveText('MIDI: chords_basic_pitch.mid');
  await expect(viewer.locator('.midi-info')).toHaveText(/^\d+ notes · [A-G]#?\d–[A-G]#?\d · \d+ bars at 128 BPM$/);
  await expect(viewer.locator('canvas.midi-roll')).toBeVisible();
  const dl = viewer.locator('a.midi-download');
  await expect(dl).toHaveAttribute('href', '/api/clips/Loops/chords_basic_pitch.mid');
  await expect(dl).toHaveAttribute('download', 'chords_basic_pitch.mid');
  // Focus stays in the dialog; Escape closes it.
  await expect(viewer.locator('.dialog-ok')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement.closest('.midi-viewer'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
});
