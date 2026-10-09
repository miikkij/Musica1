import { test, expect, mockApi, getState, getTransport, trackY, timeX } from './fixtures.js';

const project = {
  version: 2, name: 'input', bpm: 120, timeSignature: [4, 4], masterVolume: 1, loopRegion: null, generationOpts: {},
  tracks: [{
    id: 't1', name: 'Keys', color: '#e94560', volume: 1, pan: 0, mute: false, solo: false, automation: [],
    clips: [{ id: 'c1', filename: 'Loops/beat.wav', startTime: 0, offset: 0, duration: 2, loopCount: 2, meta: {} }],
  }],
};

async function setup(page) {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  await mockApi(page);
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks[0]?.clips.length).toBe(1);
  return page.locator('#timeline-canvas').boundingBox();
}

test('right and middle buttons neither seek nor drag', async ({ page, pageErrors }) => {
  const box = await setup(page);
  const at = (t, y) => [box.x + timeX(t), box.y + y];

  // Cursor mode: a right-click on a clip selects it (for the menu) but doesn't move the playhead.
  await page.mouse.click(...at(3, trackY(0)), { button: 'right' });
  await page.keyboard.press('Escape');
  expect((await getTransport(page)).playhead).toBe(0);
  // Ruler: middle click doesn't seek.
  await page.mouse.click(...at(2.5, 10), { button: 'middle' });
  expect((await getTransport(page)).playhead).toBe(0);

  // Move mode: a right-button drag must not move the clip.
  await page.keyboard.press('2');
  await page.mouse.move(...at(1, trackY(0)));
  await page.mouse.down({ button: 'right' });
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + timeX(1) + i * 25, box.y + trackY(0));
  await page.mouse.up({ button: 'right' });
  await page.keyboard.press('Escape');
  expect((await getState(page)).tracks[0].clips[0].startTime).toBe(0);

  // Left still works.
  await page.keyboard.press('1');
  await page.mouse.click(...at(2.5, 10));
  await expect.poll(async () => (await getTransport(page)).playhead).toBeCloseTo(2.5, 1);
});
